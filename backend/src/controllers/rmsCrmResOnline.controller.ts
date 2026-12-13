import { Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { AppError } from '../utils/AppError';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { resolveRmsRestaurant } from '../utils/rmsContext';
import { emitOrderStatusUpdate, getSocketServer } from '../services/socket.service';
import { urbanPiperService } from '../integrations/providers/urbanpiper/service';

// ── CRM & LOYALTY ─────────────────────────────────────────────

export async function listCustomers(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { search, tier } = req.query;
    const where: any = { restaurantId: restaurant.id };
    if (tier && tier !== 'ALL') where.tier = String(tier);
    if (search) {
      const q = String(search).trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
      ];
    }

    const customers = await prisma.customerProfile.findMany({
      where,
      include: { complaints: { orderBy: { createdAt: 'desc' }, take: 5 } },
      orderBy: { totalSpent: 'desc' },
      take: 200,
    });
    res.json({ success: true, data: { customers } });
  } catch (err) {
    next(err);
  }
}

export async function upsertCustomer(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { name, phone, email, address, birthday, preferences, marketingConsent, tags } = req.body;
    if (!name || !phone) throw new AppError('Customer name and phone are required.', 400, 'INVALID_CUSTOMER');

    const customer = await prisma.customerProfile.upsert({
      where: { restaurantId_phone: { restaurantId: restaurant.id, phone: String(phone).trim() } },
      update: {
        name,
        email: email || null,
        address: address || null,
        birthday: birthday ? new Date(birthday) : null,
        preferences: preferences || null,
        marketingConsent: Boolean(marketingConsent),
        tags: Array.isArray(tags) ? tags : undefined,
      },
      create: {
        restaurantId: restaurant.id,
        name,
        phone: String(phone).trim(),
        email: email || null,
        address: address || null,
        birthday: birthday ? new Date(birthday) : null,
        preferences: preferences || null,
        marketingConsent: Boolean(marketingConsent),
        tags: Array.isArray(tags) ? tags : [],
      },
    });
    res.status(201).json({ success: true, data: { customer } });
  } catch (err) {
    next(err);
  }
}

export async function adjustCustomerPoints(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { points } = req.body; // positive to earn, negative to redeem
    const delta = Math.trunc(Number(points) || 0);
    if (delta === 0) throw new AppError('Non-zero points required.', 400, 'INVALID_POINTS');

    const customer = await prisma.customerProfile.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!customer) throw new AppError('Customer not found.', 404, 'CUSTOMER_NOT_FOUND');

    const nextPoints = Math.max(0, customer.loyaltyPoints + delta);
    const tier = nextPoints >= 5000 ? 'PLATINUM' : nextPoints >= 2000 ? 'GOLD' : nextPoints >= 500 ? 'SILVER' : 'BRONZE';

    const updated = await prisma.customerProfile.update({
      where: { id },
      data: { loyaltyPoints: nextPoints, tier },
    });
    res.json({ success: true, data: { customer: updated } });
  } catch (err) {
    next(err);
  }
}

export async function createComplaint(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { customerId, orderId, subject, description } = req.body;
    if (!customerId || !subject || !description) {
      throw new AppError('Customer, subject, and description are required.', 400, 'INVALID_COMPLAINT');
    }
    const complaint = await prisma.customerComplaint.create({
      data: { restaurantId: restaurant.id, customerId, orderId: orderId || null, subject, description },
    });
    res.status(201).json({ success: true, data: { complaint } });
  } catch (err) {
    next(err);
  }
}

export async function updateComplaint(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { status, resolution } = req.body;
    const existing = await prisma.customerComplaint.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!existing) throw new AppError('Complaint not found.', 404, 'COMPLAINT_NOT_FOUND');

    const complaint = await prisma.customerComplaint.update({
      where: { id },
      data: { status: status || existing.status, resolution: resolution !== undefined ? resolution : existing.resolution },
    });
    res.json({ success: true, data: { complaint } });
  } catch (err) {
    next(err);
  }
}

// ── DISCOUNT CAMPAIGNS ────────────────────────────────────────

export async function listCampaigns(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const campaigns = await prisma.discountCampaign.findMany({
      where: { restaurantId: restaurant.id },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: { campaigns } });
  } catch (err) {
    next(err);
  }
}

export async function createCampaign(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { name, type, value = 0, minOrder = 0, maxDiscount, startTime, endTime, validFrom, validTo, usageLimit, stackable = false } = req.body;
    if (!name || !type) throw new AppError('Campaign name and type are required.', 400, 'INVALID_CAMPAIGN');

    const campaign = await prisma.discountCampaign.create({
      data: {
        restaurantId: restaurant.id,
        name,
        type,
        value: Number(value) || 0,
        minOrder: Number(minOrder) || 0,
        maxDiscount: maxDiscount ? Number(maxDiscount) : null,
        startTime: startTime || null,
        endTime: endTime || null,
        validFrom: validFrom ? new Date(validFrom) : null,
        validTo: validTo ? new Date(validTo) : null,
        usageLimit: usageLimit ? Number(usageLimit) : null,
        stackable: Boolean(stackable),
      },
    });
    res.status(201).json({ success: true, data: { campaign } });
  } catch (err) {
    next(err);
  }
}

export async function toggleCampaign(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const existing = await prisma.discountCampaign.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!existing) throw new AppError('Campaign not found.', 404, 'CAMPAIGN_NOT_FOUND');

    const campaign = await prisma.discountCampaign.update({
      where: { id },
      data: { isActive: !existing.isActive },
    });
    res.json({ success: true, data: { campaign } });
  } catch (err) {
    next(err);
  }
}

// ── RESERVATIONS ──────────────────────────────────────────────

export async function listReservations(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const reservations = await prisma.reservation.findMany({
      where: { restaurantId: restaurant.id },
      include: { table: { select: { id: true, name: true, tableNumber: true, capacity: true } } },
      orderBy: [{ reservationDate: 'desc' }, { reservationTime: 'asc' }],
      take: 150,
    });
    res.json({ success: true, data: { reservations } });
  } catch (err) {
    next(err);
  }
}

export async function createReservation(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { tableId, customerName, customerPhone, customerEmail, guestCount = 2, reservationDate, reservationTime, durationMins = 90, notes, outletId } = req.body;
    if (!customerName || !customerPhone || !reservationDate || !reservationTime) {
      throw new AppError('Customer name, phone, date, and time are required.', 400, 'INVALID_RESERVATION');
    }

    const resDate = new Date(reservationDate);
    resDate.setHours(0, 0, 0, 0);
    const nextDay = new Date(resDate);
    nextDay.setDate(nextDay.getDate() + 1);

    // Prevent conflicting reservation on the same table and time
    if (tableId) {
      const conflicts = await prisma.reservation.findMany({
        where: {
          restaurantId: restaurant.id,
          tableId,
          reservationDate: { gte: resDate, lt: nextDay },
          status: { in: ['PENDING', 'CONFIRMED', 'SEATED'] },
        },
      });

      const [reqH, reqM] = String(reservationTime).split(':').map(Number);
      const reqStart = reqH * 60 + (reqM || 0);
      const reqEnd = reqStart + (Number(durationMins) || 90);

      for (const c of conflicts) {
        const [cH, cM] = c.reservationTime.split(':').map(Number);
        const cStart = cH * 60 + (cM || 0);
        const cEnd = cStart + c.durationMins;
        if (reqStart < cEnd && reqEnd > cStart) {
          throw new AppError(`Table is already reserved around ${c.reservationTime}.`, 409, 'RESERVATION_CONFLICT');
        }
      }
    }

    const reservation = await prisma.reservation.create({
      data: {
        restaurantId: restaurant.id,
        outletId: outletId || null,
        tableId: tableId || null,
        customerName,
        customerPhone,
        customerEmail: customerEmail || null,
        guestCount: Number(guestCount) || 2,
        reservationDate: resDate,
        reservationTime,
        durationMins: Number(durationMins) || 90,
        status: 'CONFIRMED',
        notes: notes || null,
      },
      include: { table: true },
    });

    res.status(201).json({ success: true, data: { reservation } });
  } catch (err) {
    next(err);
  }
}

export async function updateReservationStatus(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { status } = req.body; // CONFIRMED, SEATED, COMPLETED, CANCELLED, NO_SHOW

    const existing = await prisma.reservation.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!existing) throw new AppError('Reservation not found.', 404, 'RESERVATION_NOT_FOUND');

    const reservation = await prisma.reservation.update({
      where: { id },
      data: { status },
      include: { table: true },
    });

    if (existing.tableId) {
      const tableStatus = status === 'SEATED' ? 'OCCUPIED' : (status === 'CANCELLED' || status === 'NO_SHOW' || status === 'COMPLETED') ? 'AVAILABLE' : undefined;
      if (tableStatus) {
        await prisma.restaurantTable.updateMany({
          where: { id: existing.tableId, restaurantId: restaurant.id },
          data: { status: tableStatus },
        });
        const io = getSocketServer();
        if (io) io.to(`restaurant:${restaurant.id}`).emit('table:updated', { tableId: existing.tableId, status: tableStatus });
      }
    }

    res.json({ success: true, data: { reservation } });
  } catch (err) {
    next(err);
  }
}

// ── ONLINE ORDERS & DELIVERY MANAGEMENT ───────────────────────

export async function listOnlineOrders(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const orders = await prisma.order.findMany({
      where: {
        restaurantId: restaurant.id,
        deletedAt: null,
        OR: [
          { orderType: { in: ['ONLINE', 'DELIVERY', 'PICKUP'] } },
          { channel: { in: ['ONLINE', 'ZOMATO', 'SWIGGY'] } },
        ],
      },
      include: {
        items: { include: { menuItem: { select: { name: true } } } },
        address: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.json({ success: true, data: { orders } });
  } catch (err) {
    next(err);
  }
}

export async function handleOnlineOrderAction(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { action, deliveryPartnerId, deliveryStatus } = req.body; // ACCEPT, REJECT, ASSIGN_DELIVERY, DISPATCH, DELIVERED

    const order = await prisma.order.findFirst({ where: { id, restaurantId: restaurant.id, deletedAt: null } });
    if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');

    const updateData: any = {};
    if (action === 'ACCEPT') {
      updateData.status = 'CONFIRMED';
      updateData.acceptedAt = new Date();
      updateData.confirmedAt = new Date();
    } else if (action === 'REJECT') {
      updateData.status = 'CANCELLED';
      updateData.cancelledAt = new Date();
    } else if (action === 'ASSIGN_DELIVERY') {
      updateData.deliveryPartnerId = deliveryPartnerId;
      updateData.deliveryStatus = 'ASSIGNED';
    } else if (action === 'DISPATCH') {
      updateData.status = 'ON_THE_WAY';
      updateData.onTheWayAt = new Date();
      updateData.deliveryStatus = deliveryStatus || 'OUT_FOR_DELIVERY';
    } else if (action === 'DELIVERED') {
      updateData.status = 'DELIVERED';
      updateData.deliveredAt = new Date();
      updateData.completedAt = new Date();
      updateData.deliveryStatus = 'DELIVERED';
    }

    const updated = await prisma.order.update({ where: { id }, data: updateData });
    emitOrderStatusUpdate(id, restaurant.id, { orderId: id, status: updated.status, updatedAt: updated.updatedAt.toISOString() });

    if (order.upOrderId) {
      const actionToUpStatus: Record<string, 'Acknowledged' | 'Dispatched' | 'Completed' | 'Cancelled'> = {
        ACCEPT: 'Acknowledged',
        DISPATCH: 'Dispatched',
        DELIVERED: 'Completed',
        REJECT: 'Cancelled',
      };
      const upStatus = actionToUpStatus[String(action)];
      if (upStatus) {
        await urbanPiperService.syncOrderStatus({
          restaurantId: restaurant.id,
          orderId: id,
          newStatus: upStatus,
          reasonCode: req.body?.reasonCode,
          prepTimeMins: req.body?.prepTimeMins ? Number(req.body.prepTimeMins) : undefined,
        }).catch(() => {});
      }
    }

    res.json({ success: true, data: { order: updated } });
  } catch (err) {
    next(err);
  }
}
