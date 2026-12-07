import { Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import { prisma } from '../lib/prisma';
import { AppError } from '../utils/AppError';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { resolveRmsRestaurant } from '../utils/rmsContext';
import { emitOrderStatusUpdate, emitTableSessionUpdate, getSocketServer } from '../services/socket.service';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function generateCode(prefix: string): string {
  const d = new Date();
  const datePart = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}-${datePart}-${rand}`;
}

export async function createPosOrder(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const {
      orderType = 'DINE_IN',
      outletId,
      tableId,
      tableNumber,
      guestName,
      guestPhone,
      items = [],
      discountAmount = 0,
      discountPercent = 0,
      couponCode,
      serviceChargePercent = 0,
      deliveryFee = 0,
      packagingFee = 0,
      specialInstructions,
      isHeld = false,
      heldLabel,
      channel = 'POS',
    } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      throw new AppError('Order must contain at least one item.', 400, 'EMPTY_ORDER');
    }

    const menuItemIds = items.map((i: any) => i.menuItemId);
    const dbMenuItems = await prisma.menuItem.findMany({
      where: { id: { in: menuItemIds }, restaurantId: restaurant.id, deletedAt: null },
      include: { variants: true, addOns: true },
    });
    const menuMap = new Map(dbMenuItems.map((m) => [m.id, m]));

    let subtotal = 0;
    let gstAmount = 0;
    const preparedItems: any[] = [];

    for (const reqItem of items) {
      const dbItem = menuMap.get(reqItem.menuItemId);
      if (!dbItem) {
        throw new AppError(`Menu item ${reqItem.menuItemId} not found.`, 404, 'MENU_ITEM_NOT_FOUND');
      }
      const qty = Math.max(1, Number(reqItem.quantity) || 1);

      let unitPrice = dbItem.price;
      if (orderType === 'DINE_IN' && dbItem.dineInPrice != null) unitPrice = dbItem.dineInPrice;
      else if (orderType === 'TAKEAWAY' && dbItem.takeawayPrice != null) unitPrice = dbItem.takeawayPrice;
      else if (orderType === 'DELIVERY' && dbItem.deliveryPrice != null) unitPrice = dbItem.deliveryPrice;

      let variantName: string | undefined;
      if (reqItem.variantId) {
        const v = dbItem.variants.find((vr) => vr.id === reqItem.variantId);
        if (v) {
          unitPrice = v.price;
          variantName = v.name;
        }
      }

      const addOnsList = Array.isArray(reqItem.addOns) ? reqItem.addOns : [];
      const addOnTotal = addOnsList.reduce((acc: number, ao: any) => acc + (Number(ao.price) || 0), 0);
      const itemDiscount = Number(reqItem.discount) || 0;
      const lineSubtotal = round2(Math.max(0, (unitPrice + addOnTotal) * qty - itemDiscount));
      const itemGstRate = dbItem.gstRate ?? 5;
      const lineGst = round2((lineSubtotal * itemGstRate) / 100);

      subtotal = round2(subtotal + lineSubtotal);
      gstAmount = round2(gstAmount + lineGst);

      preparedItems.push({
        menuItemId: dbItem.id,
        variantId: reqItem.variantId || null,
        quantity: qty,
        unitPrice: round2(unitPrice + addOnTotal),
        addOns: addOnsList,
        subtotal: lineSubtotal,
        stationCode: dbItem.stationCode || 'MAIN_KITCHEN',
        itemName: dbItem.name,
        variantName,
        specialInstructions: reqItem.specialInstructions || null,
      });
    }

    let orderDiscount = round2(Number(discountAmount) || 0);
    if (discountPercent > 0) {
      orderDiscount = round2(orderDiscount + (subtotal * Number(discountPercent)) / 100);
    }

    let couponId: string | undefined;
    if (couponCode) {
      const coupon = await prisma.coupon.findFirst({
        where: {
          code: String(couponCode).toUpperCase().trim(),
          isActive: true,
          OR: [{ restaurantId: restaurant.id }, { restaurantId: null }],
        },
      });
      if (coupon && subtotal >= coupon.minOrderAmount && (!coupon.expiresAt || coupon.expiresAt > new Date())) {
        couponId = coupon.id;
        const cDisc = coupon.type === 'PERCENT' ? (subtotal * coupon.value) / 100 : coupon.value;
        orderDiscount = round2(orderDiscount + (coupon.maxDiscount ? Math.min(cDisc, coupon.maxDiscount) : cDisc));
      }
    }

    orderDiscount = Math.min(orderDiscount, subtotal);
    const taxableAfterDiscount = Math.max(0, subtotal - orderDiscount);
    const effectiveGst = subtotal > 0 ? round2((gstAmount * taxableAfterDiscount) / subtotal) : 0;
    const serviceCharge = round2((taxableAfterDiscount * (Number(serviceChargePercent) || 0)) / 100);
    const total = round2(taxableAfterDiscount + effectiveGst + serviceCharge + (Number(deliveryFee) || 0) + (Number(packagingFee) || 0));

    const orderNumber = generateCode('ORD');
    const invoiceNumber = generateCode('INV');

    const created = await prisma.$transaction(async (tx) => {
      // Sync TableSession for Walk-in / Dine-In orders
      let linkedTableSessionId: string | null = null;
      const isUnknownTable = String(tableNumber || '').trim().toUpperCase() === 'UNKNOWN';
      if (!isHeld && orderType === 'DINE_IN' && tableNumber) {
        if (isUnknownTable) {
          // Each UNKNOWN order gets its own independent TableSession (never merged)
          const code4 = String(Math.floor(1000 + Math.random() * 9000));
          const newSession = await tx.tableSession.create({
            data: {
              restaurantId: restaurant.id,
              tableNumber: 'UNKNOWN',
              sessionCode: code4,
              tableAccessCode: code4,
              guestCount: 1,
              status: 'ACTIVE',
              paymentStatus: 'PENDING',
              totalAmount: total,
              notes: `Walk-in Guest (${guestName || 'POS'})`,
            },
          });
          linkedTableSessionId = newSession.id;
        } else {
          const cleanTbl = String(tableNumber).replace(/^table\s*/i, '').trim();
          const existingSession = await tx.tableSession.findFirst({
            where: {
              restaurantId: restaurant.id,
              status: 'ACTIVE',
              tableNumber: { in: [cleanTbl, `Table ${cleanTbl}`, String(tableNumber).trim()] },
            },
          });
          if (existingSession) {
            linkedTableSessionId = existingSession.id;
            await tx.tableSession.update({
              where: { id: existingSession.id },
              data: { totalAmount: { increment: total } },
            });
          } else {
            const code4 = String(Math.floor(1000 + Math.random() * 9000));
            const newSession = await tx.tableSession.create({
              data: {
                restaurantId: restaurant.id,
                tableNumber: cleanTbl,
                sessionCode: code4,
                tableAccessCode: code4,
                guestCount: 1,
                status: 'ACTIVE',
                paymentStatus: 'PENDING',
                totalAmount: total,
                notes: `Walk-in Guest (${guestName || 'POS'})`,
              },
            });
            linkedTableSessionId = newSession.id;
          }
        }
      }

      const order = await tx.order.create({
        data: {
          restaurantId: restaurant.id,
          outletId: outletId || null,
          tableId: tableId || null,
          tableNumber: tableNumber ? String(tableNumber) : null,
          tableSessionId: linkedTableSessionId,
          orderNumber,
          invoiceNumber,
          orderType,
          channel,
          guestName: guestName || 'Walk-in Guest',
          guestPhone: guestPhone || null,
          status: isHeld ? 'PENDING' : 'CONFIRMED',
          confirmedAt: isHeld ? null : new Date(),
          paymentMethod: 'PAY_AT_COUNTER',
          paymentStatus: 'PENDING',
          subtotal,
          gstAmount: effectiveGst,
          serviceCharge,
          deliveryFee: Number(deliveryFee) || 0,
          packagingFee: Number(packagingFee) || 0,
          discount: orderDiscount,
          total,
          couponId: couponId || null,
          specialInstructions: specialInstructions || null,
          isHeld: Boolean(isHeld),
          heldLabel: heldLabel || null,
          cashierId: req.user!.id,
          items: {
            create: preparedItems.map((pi) => ({
              menuItemId: pi.menuItemId,
              variantId: pi.variantId,
              quantity: pi.quantity,
              unitPrice: pi.unitPrice,
              addOns: pi.addOns,
              subtotal: pi.subtotal,
            })),
          },
        },
        include: {
          items: { include: { menuItem: true, variant: true } },
        },
      });

      // Immutable Audit Log
      await tx.orderAuditLog.create({
        data: {
          orderId: order.id,
          restaurantId: restaurant.id,
          action: isHeld ? 'HELD_CREATED' : 'CREATED',
          actorId: req.user!.id,
          actorName: req.user!.name,
          actorRole: req.user!.role,
          newValue: { orderNumber, orderType, total, itemCount: preparedItems.length },
        },
      });

      // Create station-routed KOTs if not held
      const kots: any[] = [];
      if (!isHeld) {
        const byStation = new Map<string, any[]>();
        preparedItems.forEach((pi, idx) => {
          const st = pi.stationCode || 'MAIN_KITCHEN';
          if (!byStation.has(st)) byStation.set(st, []);
          byStation.get(st)!.push({ ...pi, orderItemId: order.items[idx]?.id });
        });

        for (const [stationCode, stationItems] of byStation.entries()) {
          const kot = await tx.kOT.create({
            data: {
              kotNumber: generateCode('KOT'),
              orderId: order.id,
              restaurantId: restaurant.id,
              outletId: outletId || null,
              stationCode,
              tableNumber: tableNumber ? String(tableNumber) : null,
              orderType,
              type: 'REGULAR',
              status: 'PENDING',
              notes: specialInstructions || null,
              items: {
                create: stationItems.map((si) => ({
                  orderItemId: si.orderItemId,
                  menuItemId: si.menuItemId,
                  itemName: si.itemName,
                  quantity: si.quantity,
                  variantName: si.variantName || null,
                  modifiers: si.addOns,
                  specialInstructions: si.specialInstructions,
                  stationCode,
                })),
              },
            },
            include: { items: true },
          });
          kots.push(kot);
        }

        // Update linked table status
        if (tableId) {
          await tx.restaurantTable.updateMany({
            where: { id: tableId, restaurantId: restaurant.id },
            data: { status: 'ORDER_PLACED', activeOrderId: order.id },
          });
        }
      }

      // Create Invoice record
      await tx.invoice.create({
        data: {
          invoiceNumber,
          orderId: order.id,
          restaurantId: restaurant.id,
          outletId: outletId || null,
          subtotal,
          gstAmount: effectiveGst,
          cgst: round2(effectiveGst / 2),
          sgst: round2(effectiveGst / 2),
          igst: 0,
          serviceCharge,
          deliveryFee: Number(deliveryFee) || 0,
          discount: orderDiscount,
          total,
          customerName: guestName || 'Walk-in Guest',
          customerPhone: guestPhone || null,
        },
      });

      return { order, kots };
    });

    const io = getSocketServer();
    if (io && !isHeld) {
      io.to(`restaurant:${restaurant.id}`).emit('new_order', created.order);
      io.to(`restaurant:${restaurant.id}`).emit('kot:created', { orderId: created.order.id, kots: created.kots });
      if ((tableId || tableNumber) && String(tableNumber || '').trim().toUpperCase() !== 'UNKNOWN') {
        io.to(`restaurant:${restaurant.id}`).emit('table:updated', { tableId, tableNumber, status: 'ORDER_PLACED' });
      }
      if (created.order.tableSessionId) {
        emitTableSessionUpdate(restaurant.id, String(tableNumber || created.order.tableNumber || ''), { sessionId: created.order.tableSessionId, tableNumber });
      }
    }

    res.status(201).json({ success: true, data: created });
  } catch (err) {
    next(err);
  }
}

export async function listPosOrders(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { status, orderType, outletId, isHeld, search, startDate, endDate } = req.query;

    const where: any = { restaurantId: restaurant.id, deletedAt: null };
    if (status && status !== 'ALL') where.status = String(status);
    if (orderType && orderType !== 'ALL') where.orderType = String(orderType);
    if (outletId) where.outletId = String(outletId);
    if (isHeld !== undefined) where.isHeld = isHeld === 'true';
    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(String(startDate));
      if (endDate) where.createdAt.lte = new Date(String(endDate));
    }
    if (search) {
      const q = String(search).trim();
      where.OR = [
        { orderNumber: { contains: q, mode: 'insensitive' } },
        { invoiceNumber: { contains: q, mode: 'insensitive' } },
        { guestName: { contains: q, mode: 'insensitive' } },
        { guestPhone: { contains: q, mode: 'insensitive' } },
        { tableNumber: { contains: q, mode: 'insensitive' } },
      ];
    }

    const orders = await prisma.order.findMany({
      where,
      include: {
        items: { include: { menuItem: { select: { id: true, name: true, price: true, gstRate: true, stationCode: true } }, variant: true } },
        paymentSplits: true,
        kots: { include: { items: true } },
        invoice: true,
        tableSession: { select: { id: true, tableNumber: true, sessionCode: true, status: true } },
        auditLogs: { orderBy: { createdAt: 'desc' }, take: 20 },
      },
      orderBy: { createdAt: 'desc' },
      take: 150,
    });

    res.json({ success: true, data: { orders } });
  } catch (err) {
    next(err);
  }
}

export async function getFreePosTables(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const qrSettings = (restaurant.qrSettings as any) || {};
    const customLocations: string[] = Array.isArray(qrSettings.customLocations) ? qrSettings.customLocations : [];
    const disabledSet = new Set(
      (Array.isArray(qrSettings.disabledLocations) ? qrSettings.disabledLocations : []).map((d: string) =>
        String(d).trim().toLowerCase()
      )
    );
    const deletedSet = new Set(
      (Array.isArray(qrSettings.deletedLocations) ? qrSettings.deletedLocations : []).map((d: string) =>
        String(d).trim().toLowerCase()
      )
    );

    const [rmsTables, activeSessions, activeOrders] = await Promise.all([
      prisma.restaurantTable.findMany({
        where: { restaurantId: restaurant.id, isActive: true },
        orderBy: { tableNumber: 'asc' },
      }),
      prisma.tableSession.findMany({
        where: { restaurantId: restaurant.id, status: 'ACTIVE' },
        select: { tableNumber: true },
      }),
      prisma.order.findMany({
        where: {
          restaurantId: restaurant.id,
          deletedAt: null,
          status: { notIn: ['DELIVERED', 'CANCELLED'] },
          paymentStatus: { notIn: ['PAID', 'REFUNDED'] },
          tableNumber: { not: null },
        },
        select: { tableNumber: true },
      }),
    ]);

    const occupiedSet = new Set<string>();
    const norm = (s: string) => String(s).replace(/^table\s*/i, '').trim().toLowerCase();

    for (const s of activeSessions) {
      if (s.tableNumber && String(s.tableNumber).trim().toUpperCase() !== 'UNKNOWN') {
        occupiedSet.add(norm(s.tableNumber));
      }
    }
    for (const o of activeOrders) {
      if (o.tableNumber && String(o.tableNumber).trim().toUpperCase() !== 'UNKNOWN') {
        occupiedSet.add(norm(o.tableNumber));
      }
    }
    for (const t of rmsTables) {
      if (t.status !== 'AVAILABLE') occupiedSet.add(norm(t.tableNumber));
    }

    const freeTablesMap = new Map<string, { id?: string; tableNumber: string; label: string }>();

    // 1. Add RMS tables that are AVAILABLE and not occupied
    for (const t of rmsTables) {
      const key = norm(t.tableNumber);
      if (!occupiedSet.has(key) && !deletedSet.has(key) && !disabledSet.has(key)) {
        freeTablesMap.set(key, { id: t.id, tableNumber: t.tableNumber, label: t.name || `Table ${t.tableNumber}` });
      }
    }

    // 2. Add all default tables (matching table-sessions: max(16, customLocations.length) or hotel rooms) + customLocations
    const defaultTables = restaurant.platformType === 'HOTEL'
      ? ['Room 101', 'Room 102', 'Room 103', 'Room 104', 'Room 201', 'Room 202']
      : Array.from({ length: Math.max(16, customLocations.length) }, (_, i) => String(i + 1));
    for (const raw of [...defaultTables, ...customLocations]) {
      const key = norm(raw);
      if (!key || occupiedSet.has(key) || deletedSet.has(key) || disabledSet.has(key)) continue;
      if (!freeTablesMap.has(key)) {
        const cleanNum = String(raw).replace(/^table\s*/i, '').trim();
        const isRoom = /^room\s+/i.test(cleanNum);
        freeTablesMap.set(key, {
          tableNumber: cleanNum,
          label: isRoom ? cleanNum : `Table ${cleanNum}`,
        });
      }
    }

    const freeTables = Array.from(freeTablesMap.values()).sort((a, b) =>
      a.tableNumber.localeCompare(b.tableNumber, undefined, { numeric: true })
    );

    res.json({ success: true, data: { freeTables } });
  } catch (err) {
    next(err);
  }
}

export async function resumeHeldOrder(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);

    const order = await prisma.order.findFirst({
      where: { id, restaurantId: restaurant.id, isHeld: true, deletedAt: null },
      include: { items: { include: { menuItem: true, variant: true } } },
    });
    if (!order) throw new AppError('Held order not found.', 404, 'ORDER_NOT_FOUND');

    const updated = await prisma.$transaction(async (tx) => {
      const ord = await tx.order.update({
        where: { id },
        data: { isHeld: false, status: 'CONFIRMED', confirmedAt: new Date() },
      });

      const byStation = new Map<string, any[]>();
      for (const item of order.items) {
        const st = item.menuItem.stationCode || 'MAIN_KITCHEN';
        if (!byStation.has(st)) byStation.set(st, []);
        byStation.get(st)!.push(item);
      }

      for (const [stationCode, stItems] of byStation.entries()) {
        await tx.kOT.create({
          data: {
            kotNumber: generateCode('KOT'),
            orderId: order.id,
            restaurantId: restaurant.id,
            outletId: order.outletId,
            stationCode,
            tableNumber: order.tableNumber,
            orderType: order.orderType,
            type: 'REGULAR',
            status: 'PENDING',
            items: {
              create: stItems.map((si) => ({
                orderItemId: si.id,
                menuItemId: si.menuItemId,
                itemName: si.menuItem.name,
                quantity: si.quantity,
                variantName: si.variant?.name || null,
                modifiers: si.addOns || [],
                stationCode,
              })),
            },
          },
        });
      }

      await tx.orderAuditLog.create({
        data: {
          orderId: order.id,
          restaurantId: restaurant.id,
          action: 'HELD_RESUMED',
          actorId: req.user!.id,
          actorName: req.user!.name,
          actorRole: req.user!.role,
        },
      });

      return ord;
    });

    emitOrderStatusUpdate(updated.id, restaurant.id, { orderId: updated.id, status: 'CONFIRMED', updatedAt: updated.updatedAt.toISOString() });
    res.json({ success: true, data: { order: updated } });
  } catch (err) {
    next(err);
  }
}

export async function recordPosPayment(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { splits } = req.body; // [{ method: 'CASH'|'UPI'|'CREDIT_CARD'|'DEBIT_CARD'|'GATEWAY', amount: number, reference?: string }]

    if (!Array.isArray(splits) || splits.length === 0) {
      throw new AppError('At least one payment split is required.', 400, 'INVALID_PAYMENT');
    }

    const order = await prisma.order.findFirst({
      where: { id, restaurantId: restaurant.id, deletedAt: null },
      include: { paymentSplits: true },
    });
    if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
    if (order.paymentStatus === 'PAID') {
      throw new AppError('Order is already fully paid.', 409, 'DUPLICATE_PAYMENT');
    }

    const alreadyPaid = order.paymentSplits
      .filter((s) => s.status === 'PAID')
      .reduce((sum, s) => sum + s.amount, 0);
    const incomingAmount = round2(splits.reduce((sum: number, s: any) => sum + (Number(s.amount) || 0), 0));
    if (incomingAmount <= 0) {
      throw new AppError('Payment amount must be greater than zero.', 400, 'INVALID_AMOUNT');
    }
    if (round2(alreadyPaid + incomingAmount) > round2(order.total + 0.01)) {
      throw new AppError('Payment exceeds remaining order balance.', 400, 'OVERPAYMENT');
    }

    const newTotalPaid = round2(alreadyPaid + incomingAmount);
    const isFullyPaid = newTotalPaid >= round2(order.total - 0.01);

    const result = await prisma.$transaction(async (tx) => {
      for (const s of splits) {
        await tx.orderPaymentSplit.create({
          data: {
            orderId: order.id,
            restaurantId: restaurant.id,
            method: String(s.method || 'CASH').toUpperCase(),
            amount: round2(Number(s.amount)),
            reference: s.reference || null,
            status: 'PAID',
            recordedBy: req.user!.id,
          },
        });
      }

      const splitSummary = Array.from(
        new Set(splits.map((s: any) => String(s.method || 'CASH').toUpperCase()))
      ).join(' + ');

      const updatedOrder = await tx.order.update({
        where: { id: order.id },
        data: {
          paymentStatus: isFullyPaid ? 'PAID' : 'PARTIALLY_PAID',
          paymentConfirmedBy: req.user!.id,
          paymentConfirmedAt: new Date(),
          counterPaymentMethod: splitSummary || 'CASH',
          status: isFullyPaid && order.orderType !== 'DELIVERY' ? 'DELIVERED' : order.status,
          completedAt: isFullyPaid ? new Date() : order.completedAt,
        },
        include: { paymentSplits: true, invoice: true, items: { include: { menuItem: true, variant: true } } },
      });

      if (isFullyPaid) {
        if (order.tableId) {
          await tx.restaurantTable.updateMany({
            where: { id: order.tableId, restaurantId: restaurant.id },
            data: { status: 'AVAILABLE', activeOrderId: null },
          });
        } else if (order.tableNumber) {
          const cleanTbl = String(order.tableNumber).replace(/^table\s*/i, '').trim();
          await tx.restaurantTable.updateMany({
            where: { restaurantId: restaurant.id, tableNumber: { in: [cleanTbl, String(order.tableNumber).trim()] } },
            data: { status: 'AVAILABLE', activeOrderId: null },
          });
        }

        if (order.tableSessionId) {
          await tx.tableSession.updateMany({
            where: { id: order.tableSessionId, restaurantId: restaurant.id, status: 'ACTIVE' },
            data: {
              paymentStatus: 'PAID',
              paidAmount: order.total,
              status: 'COMPLETED',
              completedAt: new Date(),
              closedAt: new Date(),
              closureReason: 'Settled via POS',
            },
          });
        } else if (order.tableNumber) {
          const cleanTbl = String(order.tableNumber).replace(/^table\s*/i, '').trim();
          await tx.tableSession.updateMany({
            where: {
              restaurantId: restaurant.id,
              status: 'ACTIVE',
              tableNumber: { in: [cleanTbl, `Table ${cleanTbl}`, String(order.tableNumber).trim()] },
            },
            data: {
              paymentStatus: 'PAID',
              paidAmount: order.total,
              status: 'COMPLETED',
              completedAt: new Date(),
              closedAt: new Date(),
              closureReason: 'Settled via POS',
            },
          });
        }
      }

      // Update open cash register shift if any
      const openShift = await tx.cashRegisterShift.findFirst({
        where: { restaurantId: restaurant.id, status: 'OPEN' },
        orderBy: { openedAt: 'desc' },
      });
      if (openShift) {
        let cashAdd = 0;
        let cardAdd = 0;
        let upiAdd = 0;
        for (const s of splits) {
          const amt = round2(Number(s.amount));
          const m = String(s.method || 'CASH').toUpperCase();
          if (m === 'CASH') cashAdd += amt;
          else if (m.includes('CARD')) cardAdd += amt;
          else if (m === 'UPI') upiAdd += amt;
        }
        await tx.cashRegisterShift.update({
          where: { id: openShift.id },
          data: {
            cashSales: { increment: cashAdd },
            cardSales: { increment: cardAdd },
            upiSales: { increment: upiAdd },
          },
        });
      }

      await tx.orderAuditLog.create({
        data: {
          orderId: order.id,
          restaurantId: restaurant.id,
          action: 'PAYMENT_RECORDED',
          actorId: req.user!.id,
          actorName: req.user!.name,
          actorRole: req.user!.role,
          newValue: { splits, newTotalPaid, isFullyPaid },
        },
      });

      return updatedOrder;
    });

    emitOrderStatusUpdate(order.id, restaurant.id, {
      orderId: order.id,
      status: result.status,
      paymentStatus: result.paymentStatus,
      updatedAt: result.updatedAt.toISOString(),
    });
    if (isFullyPaid && (order.tableSessionId || order.tableNumber)) {
      emitTableSessionUpdate(restaurant.id, String(order.tableNumber || ''), { sessionId: order.tableSessionId, tableNumber: order.tableNumber, status: 'COMPLETED' });
      const io = getSocketServer();
      if (io) io.to(`restaurant:${restaurant.id}`).emit('table:updated', { tableId: order.tableId, tableNumber: order.tableNumber, status: 'AVAILABLE' });
    }

    res.json({ success: true, data: { order: result } });
  } catch (err) {
    next(err);
  }
}

export async function transferOrderTable(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { targetTableId, targetTableNumber } = req.body;

    const order = await prisma.order.findFirst({
      where: { id, restaurantId: restaurant.id, deletedAt: null },
    });
    if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');

    const updated = await prisma.$transaction(async (tx) => {
      if (order.tableId) {
        await tx.restaurantTable.updateMany({
          where: { id: order.tableId, restaurantId: restaurant.id },
          data: { status: 'AVAILABLE', activeOrderId: null },
        });
      }
      if (targetTableId) {
        await tx.restaurantTable.updateMany({
          where: { id: targetTableId, restaurantId: restaurant.id },
          data: { status: 'ORDER_PLACED', activeOrderId: order.id },
        });
      }

      const ord = await tx.order.update({
        where: { id },
        data: {
          tableId: targetTableId || null,
          tableNumber: targetTableNumber ? String(targetTableNumber) : order.tableNumber,
        },
      });

      await tx.kOT.updateMany({
        where: { orderId: id },
        data: { tableNumber: targetTableNumber ? String(targetTableNumber) : order.tableNumber },
      });

      await tx.orderAuditLog.create({
        data: {
          orderId: id,
          restaurantId: restaurant.id,
          action: 'TABLE_TRANSFERRED',
          actorId: req.user!.id,
          actorName: req.user!.name,
          actorRole: req.user!.role,
          previousValue: { tableNumber: order.tableNumber },
          newValue: { tableNumber: targetTableNumber },
        },
      });

      return ord;
    });

    const io = getSocketServer();
    if (io) io.to(`restaurant:${restaurant.id}`).emit('table:updated', { orderId: id });

    res.json({ success: true, data: { order: updated } });
  } catch (err) {
    next(err);
  }
}

export async function mergePosOrders(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { sourceOrderIds = [], targetOrderId } = req.body;

    if (!targetOrderId || !Array.isArray(sourceOrderIds) || sourceOrderIds.length === 0) {
      throw new AppError('Target order and source orders are required.', 400, 'INVALID_MERGE');
    }

    const target = await prisma.order.findFirst({
      where: { id: targetOrderId, restaurantId: restaurant.id, deletedAt: null },
    });
    if (!target) throw new AppError('Target order not found.', 404, 'ORDER_NOT_FOUND');

    const sources = await prisma.order.findMany({
      where: { id: { in: sourceOrderIds }, restaurantId: restaurant.id, deletedAt: null },
      include: { items: true },
    });

    const merged = await prisma.$transaction(async (tx) => {
      let addSubtotal = 0;
      let addGst = 0;
      let addTotal = 0;

      for (const src of sources) {
        if (src.id === target.id) continue;
        await tx.orderItem.updateMany({
          where: { orderId: src.id },
          data: { orderId: target.id },
        });
        await tx.kOT.updateMany({
          where: { orderId: src.id },
          data: { orderId: target.id },
        });
        if (src.tableId) {
          await tx.restaurantTable.updateMany({
            where: { id: src.tableId },
            data: { status: 'AVAILABLE', activeOrderId: null },
          });
        }
        addSubtotal += src.subtotal;
        addGst += src.gstAmount;
        addTotal += src.total;

        await tx.order.update({
          where: { id: src.id },
          data: { status: 'CANCELLED', cancelledAt: new Date(), deletedAt: new Date() },
        });
      }

      const updatedTarget = await tx.order.update({
        where: { id: target.id },
        data: {
          subtotal: round2(target.subtotal + addSubtotal),
          gstAmount: round2(target.gstAmount + addGst),
          total: round2(target.total + addTotal),
        },
        include: { items: { include: { menuItem: true } } },
      });

      await tx.orderAuditLog.create({
        data: {
          orderId: target.id,
          restaurantId: restaurant.id,
          action: 'BILL_MERGED',
          actorId: req.user!.id,
          actorName: req.user!.name,
          actorRole: req.user!.role,
          newValue: { mergedFrom: sourceOrderIds },
        },
      });

      return updatedTarget;
    });

    res.json({ success: true, data: { order: merged } });
  } catch (err) {
    next(err);
  }
}

export async function refundPosOrder(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { amount, reason } = req.body;

    const order = await prisma.order.findFirst({
      where: { id, restaurantId: restaurant.id, deletedAt: null },
      include: { payment: true },
    });
    if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');

    const refundAmount = round2(Number(amount) || order.total);
    if (refundAmount <= 0 || refundAmount > order.total) {
      throw new AppError('Invalid refund amount.', 400, 'INVALID_REFUND');
    }

    const updated = await prisma.$transaction(async (tx) => {
      const ord = await tx.order.update({
        where: { id },
        data: { paymentStatus: 'REFUNDED', status: 'CANCELLED', cancelledAt: new Date() },
      });

      await tx.invoice.updateMany({
        where: { orderId: id },
        data: { status: 'REFUNDED' },
      });

      await tx.orderAuditLog.create({
        data: {
          orderId: id,
          restaurantId: restaurant.id,
          action: 'REFUNDED',
          actorId: req.user!.id,
          actorName: req.user!.name,
          actorRole: req.user!.role,
          newValue: { refundAmount, reason: reason || 'Customer refund' },
        },
      });

      return ord;
    });

    emitOrderStatusUpdate(id, restaurant.id, { orderId: id, status: 'CANCELLED', paymentStatus: 'REFUNDED', updatedAt: updated.updatedAt.toISOString() });
    res.json({ success: true, data: { order: updated } });
  } catch (err) {
    next(err);
  }
}

export async function cancelPosOrder(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { reason } = req.body || {};

    const order = await prisma.order.findFirst({
      where: { id, restaurantId: restaurant.id, deletedAt: null },
    });
    if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
    if (order.paymentStatus === 'PAID') {
      throw new AppError('Cannot cancel an already paid order. Use Refund instead.', 400, 'ALREADY_PAID');
    }
    if (order.status === 'CANCELLED') {
      return res.json({ success: true, data: { order } });
    }

    const updated = await prisma.$transaction(async (tx) => {
      const ord = await tx.order.update({
        where: { id },
        data: { status: 'CANCELLED', cancelledAt: new Date() },
      });

      await tx.kOT.updateMany({
        where: { orderId: id, status: { in: ['PENDING', 'PREPARING'] } },
        data: { status: 'CANCELLED', completedAt: new Date() },
      });

      await tx.invoice.updateMany({
        where: { orderId: id },
        data: { status: 'VOID' },
      });

      // Release table if no other active unpaid orders exist on that table/session
      if (order.tableId) {
        await tx.restaurantTable.updateMany({
          where: { id: order.tableId, restaurantId: restaurant.id },
          data: { status: 'AVAILABLE', activeOrderId: null },
        });
      } else if (order.tableNumber) {
        const cleanTbl = String(order.tableNumber).replace(/^table\s*/i, '').trim();
        await tx.restaurantTable.updateMany({
          where: { restaurantId: restaurant.id, tableNumber: { in: [cleanTbl, String(order.tableNumber).trim()] } },
          data: { status: 'AVAILABLE', activeOrderId: null },
        });
      }

      if (order.tableSessionId) {
        const otherActive = await tx.order.count({
          where: {
            tableSessionId: order.tableSessionId,
            id: { not: id },
            deletedAt: null,
            status: { not: 'CANCELLED' },
          },
        });
        if (otherActive === 0) {
          await tx.tableSession.updateMany({
            where: { id: order.tableSessionId, restaurantId: restaurant.id, status: 'ACTIVE' },
            data: {
              status: 'CANCELLED',
              closedAt: new Date(),
              closureReason: reason || 'Order cancelled via POS',
            },
          });
        }
      }

      await tx.orderAuditLog.create({
        data: {
          orderId: id,
          restaurantId: restaurant.id,
          action: 'CANCELLED',
          actorId: req.user!.id,
          actorName: req.user!.name,
          actorRole: req.user!.role,
          newValue: { reason: reason || 'Cancelled via POS' },
        },
      });

      return ord;
    });

    emitOrderStatusUpdate(id, restaurant.id, { orderId: id, status: 'CANCELLED', updatedAt: updated.updatedAt.toISOString() });
    if (order.tableSessionId || order.tableNumber) {
      emitTableSessionUpdate(restaurant.id, String(order.tableNumber || ''), { sessionId: order.tableSessionId, tableNumber: order.tableNumber });
      const io = getSocketServer();
      if (io) io.to(`restaurant:${restaurant.id}`).emit('table:updated', { tableId: order.tableId, tableNumber: order.tableNumber, status: 'AVAILABLE' });
    }

    res.json({ success: true, data: { order: updated } });
  } catch (err) {
    next(err);
  }
}

export async function addItemsToPosOrder(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { items = [] } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      throw new AppError('At least one add-on item is required.', 400, 'EMPTY_ADDON');
    }

    const order = await prisma.order.findFirst({
      where: { id, restaurantId: restaurant.id, deletedAt: null },
    });
    if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
    if (order.paymentStatus === 'PAID' || order.status === 'CANCELLED') {
      throw new AppError('Cannot add items to a paid or cancelled order.', 400, 'ORDER_CLOSED');
    }

    const menuItemIds = items.map((i: any) => i.menuItemId);
    const dbMenuItems = await prisma.menuItem.findMany({
      where: { id: { in: menuItemIds }, restaurantId: restaurant.id, deletedAt: null },
      include: { variants: true },
    });
    const menuMap = new Map(dbMenuItems.map((m) => [m.id, m]));

    let addSubtotal = 0;
    let addGst = 0;
    const preparedItems: any[] = [];

    for (const reqItem of items) {
      const dbItem = menuMap.get(reqItem.menuItemId);
      if (!dbItem) throw new AppError(`Menu item ${reqItem.menuItemId} not found.`, 404, 'MENU_ITEM_NOT_FOUND');

      const qty = Math.max(1, Number(reqItem.quantity) || 1);
      let unitPrice = dbItem.price;
      if (order.orderType === 'DINE_IN' && dbItem.dineInPrice != null) unitPrice = dbItem.dineInPrice;
      else if (order.orderType === 'TAKEAWAY' && dbItem.takeawayPrice != null) unitPrice = dbItem.takeawayPrice;
      else if (order.orderType === 'DELIVERY' && dbItem.deliveryPrice != null) unitPrice = dbItem.deliveryPrice;

      let variantName: string | undefined;
      if (reqItem.variantId) {
        const v = dbItem.variants.find((vr) => vr.id === reqItem.variantId);
        if (v) {
          unitPrice = v.price;
          variantName = v.name;
        }
      }

      const addOnsList = Array.isArray(reqItem.addOns) ? reqItem.addOns : [];
      const addOnTotal = addOnsList.reduce((acc: number, ao: any) => acc + (Number(ao.price) || 0), 0);
      const itemDiscount = Number(reqItem.discount) || 0;
      const lineSubtotal = round2(Math.max(0, (unitPrice + addOnTotal) * qty - itemDiscount));
      const lineGst = round2((lineSubtotal * (dbItem.gstRate ?? 5)) / 100);

      addSubtotal = round2(addSubtotal + lineSubtotal);
      addGst = round2(addGst + lineGst);

      preparedItems.push({
        menuItemId: dbItem.id,
        variantId: reqItem.variantId || null,
        quantity: qty,
        unitPrice: round2(unitPrice + addOnTotal),
        addOns: addOnsList,
        subtotal: lineSubtotal,
        stationCode: dbItem.stationCode || 'MAIN_KITCHEN',
        itemName: dbItem.name,
        variantName,
        specialInstructions: reqItem.specialInstructions || null,
      });
    }

    const addTotal = round2(addSubtotal + addGst);

    const result = await prisma.$transaction(async (tx) => {
      const createdOrderItems: any[] = [];
      for (const pi of preparedItems) {
        const oi = await tx.orderItem.create({
          data: {
            orderId: order.id,
            menuItemId: pi.menuItemId,
            variantId: pi.variantId,
            quantity: pi.quantity,
            unitPrice: pi.unitPrice,
            addOns: pi.addOns,
            subtotal: pi.subtotal,
            isAddon: true,
          },
        });
        createdOrderItems.push({ ...pi, orderItemId: oi.id });
      }

      const updatedOrder = await tx.order.update({
        where: { id: order.id },
        data: {
          subtotal: round2(order.subtotal + addSubtotal),
          gstAmount: round2(order.gstAmount + addGst),
          total: round2(order.total + addTotal),
          addOnStatus: 'CONFIRMED',
          lastAddOnAt: new Date(),
        },
        include: { items: { include: { menuItem: true, variant: true } } },
      });

      await tx.invoice.updateMany({
        where: { orderId: order.id },
        data: {
          subtotal: updatedOrder.subtotal,
          gstAmount: updatedOrder.gstAmount,
          cgst: round2(updatedOrder.gstAmount / 2),
          sgst: round2(updatedOrder.gstAmount / 2),
          total: updatedOrder.total,
        },
      });

      if (order.tableSessionId) {
        await tx.tableSession.update({
          where: { id: order.tableSessionId },
          data: { totalAmount: { increment: addTotal } },
        });
      }

      const byStation = new Map<string, any[]>();
      for (const ci of createdOrderItems) {
        const st = ci.stationCode || 'MAIN_KITCHEN';
        if (!byStation.has(st)) byStation.set(st, []);
        byStation.get(st)!.push(ci);
      }

      const kots: any[] = [];
      for (const [stationCode, stationItems] of byStation.entries()) {
        const kot = await tx.kOT.create({
          data: {
            kotNumber: generateCode('KOT'),
            orderId: order.id,
            restaurantId: restaurant.id,
            outletId: order.outletId,
            stationCode,
            tableNumber: order.tableNumber,
            orderType: order.orderType,
            type: 'ADDON',
            status: 'PENDING',
            items: {
              create: stationItems.map((si) => ({
                orderItemId: si.orderItemId,
                menuItemId: si.menuItemId,
                itemName: si.itemName,
                quantity: si.quantity,
                variantName: si.variantName || null,
                modifiers: si.addOns,
                specialInstructions: si.specialInstructions,
                stationCode,
              })),
            },
          },
          include: { items: true },
        });
        kots.push(kot);
      }

      await tx.orderAuditLog.create({
        data: {
          orderId: order.id,
          restaurantId: restaurant.id,
          action: 'ITEM_ADDED',
          actorId: req.user!.id,
          actorName: req.user!.name,
          actorRole: req.user!.role,
          newValue: { addedItems: preparedItems.length, addTotal },
        },
      });

      return { order: updatedOrder, kots };
    });

    const io = getSocketServer();
    if (io) {
      io.to(`restaurant:${restaurant.id}`).emit('kot:created', { orderId: order.id, kots: result.kots, isAddon: true });
      io.to(`restaurant:${restaurant.id}`).emit('order:updated', result.order);
    }

    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

export async function updateMenuRmsFields(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { costPrice, gstRate, hsnCode, stationCode, dineInPrice, takeawayPrice, deliveryPrice, isCombo, availableFrom, availableTo } = req.body;

    const existing = await prisma.menuItem.findFirst({
      where: { id, restaurantId: restaurant.id, deletedAt: null },
    });
    if (!existing) throw new AppError('Menu item not found.', 404, 'MENU_ITEM_NOT_FOUND');

    const updated = await prisma.menuItem.update({
      where: { id },
      data: {
        costPrice: costPrice !== undefined ? (costPrice === null ? null : Number(costPrice)) : existing.costPrice,
        gstRate: gstRate !== undefined ? Number(gstRate) : existing.gstRate,
        hsnCode: hsnCode !== undefined ? hsnCode : existing.hsnCode,
        stationCode: stationCode !== undefined ? stationCode : existing.stationCode,
        dineInPrice: dineInPrice !== undefined ? (dineInPrice === null ? null : Number(dineInPrice)) : existing.dineInPrice,
        takeawayPrice: takeawayPrice !== undefined ? (takeawayPrice === null ? null : Number(takeawayPrice)) : existing.takeawayPrice,
        deliveryPrice: deliveryPrice !== undefined ? (deliveryPrice === null ? null : Number(deliveryPrice)) : existing.deliveryPrice,
        isCombo: isCombo !== undefined ? Boolean(isCombo) : existing.isCombo,
        availableFrom: availableFrom !== undefined ? availableFrom : existing.availableFrom,
        availableTo: availableTo !== undefined ? availableTo : existing.availableTo,
      },
    });

    res.json({ success: true, data: { menuItem: updated } });
  } catch (err) {
    next(err);
  }
}
