import { Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import { prisma } from '../lib/prisma';
import { AppError } from '../utils/AppError';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { resolveRmsRestaurant } from '../utils/rmsContext';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

// ── RAW MATERIALS & STOCK ─────────────────────────────────────

export async function listRawMaterials(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const materials = await prisma.rawMaterial.findMany({
      where: { restaurantId: restaurant.id, isActive: true },
      orderBy: { name: 'asc' },
    });

    const totalInventoryValue = round2(materials.reduce((s, m) => s + m.currentStock * m.costPerUnit, 0));
    const lowStock = materials.filter((m) => m.currentStock > 0 && m.currentStock <= m.reorderLevel);
    const outOfStock = materials.filter((m) => m.currentStock <= 0);

    res.json({
      success: true,
      data: { materials, totalInventoryValue, lowStockCount: lowStock.length, outOfStockCount: outOfStock.length },
    });
  } catch (err) {
    next(err);
  }
}

export async function createRawMaterial(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { name, sku, category = 'GENERAL', unit = 'kg', currentStock = 0, minStock = 0, reorderLevel = 0, costPerUnit = 0, storageLocation, outletId } = req.body;
    if (!name) throw new AppError('Material name is required.', 400, 'INVALID_MATERIAL');

    const material = await prisma.rawMaterial.create({
      data: {
        restaurantId: restaurant.id,
        outletId: outletId || null,
        name,
        sku: sku || null,
        category,
        unit,
        currentStock: Number(currentStock) || 0,
        minStock: Number(minStock) || 0,
        reorderLevel: Number(reorderLevel) || 0,
        costPerUnit: Number(costPerUnit) || 0,
        storageLocation: storageLocation || null,
      },
    });
    res.status(201).json({ success: true, data: { material } });
  } catch (err) {
    next(err);
  }
}

export async function adjustStock(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { rawMaterialId, type, quantity, reason } = req.body;
    // type: WASTAGE, DAMAGED, ADJUSTMENT, TRANSFER_OUT, TRANSFER_IN, RETURN
    const qty = Number(quantity);
    if (!rawMaterialId || !qty || qty === 0) {
      throw new AppError('Material and non-zero quantity are required.', 400, 'INVALID_ADJUSTMENT');
    }

    const material = await prisma.rawMaterial.findFirst({
      where: { id: rawMaterialId, restaurantId: restaurant.id },
    });
    if (!material) throw new AppError('Raw material not found.', 404, 'MATERIAL_NOT_FOUND');

    const isOut = ['WASTAGE', 'DAMAGED', 'TRANSFER_OUT', 'ORDER_DEDUCTION'].includes(type);
    const signedDelta = isOut ? -Math.abs(qty) : qty;
    const newStock = round2(Math.max(0, material.currentStock + signedDelta));

    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.rawMaterial.update({
        where: { id: rawMaterialId },
        data: { currentStock: newStock },
      });

      const movement = await tx.stockMovement.create({
        data: {
          rawMaterialId,
          restaurantId: restaurant.id,
          outletId: material.outletId,
          type: type || 'ADJUSTMENT',
          quantity: signedDelta,
          previousStock: material.currentStock,
          newStock,
          unitCost: material.costPerUnit,
          referenceType: 'MANUAL',
          reason: reason || null,
          recordedBy: req.user!.id,
        },
      });

      return { material: updated, movement };
    });

    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

export async function listStockMovements(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const movements = await prisma.stockMovement.findMany({
      where: { restaurantId: restaurant.id },
      include: { rawMaterial: { select: { id: true, name: true, unit: true } } },
      orderBy: { createdAt: 'desc' },
      take: 150,
    });
    res.json({ success: true, data: { movements } });
  } catch (err) {
    next(err);
  }
}

// ── RECIPES & FOOD COSTING ────────────────────────────────────

export async function listRecipes(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const recipes = await prisma.recipe.findMany({
      where: { restaurantId: restaurant.id },
      include: {
        menuItem: { select: { id: true, name: true, price: true, costPrice: true } },
        ingredients: { include: { rawMaterial: true } },
      },
    });
    res.json({ success: true, data: { recipes } });
  } catch (err) {
    next(err);
  }
}

export async function upsertRecipe(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { menuItemId, variantId, yieldQty = 1, notes, ingredients = [] } = req.body;
    if (!menuItemId || !Array.isArray(ingredients) || ingredients.length === 0) {
      throw new AppError('Menu item and at least one ingredient are required.', 400, 'INVALID_RECIPE');
    }

    const materialIds = ingredients.map((i: any) => i.rawMaterialId);
    const materials = await prisma.rawMaterial.findMany({
      where: { id: { in: materialIds }, restaurantId: restaurant.id },
    });
    const matMap = new Map(materials.map((m) => [m.id, m]));

    let totalCost = 0;
    for (const ing of ingredients) {
      const mat = matMap.get(ing.rawMaterialId);
      if (!mat) throw new AppError(`Raw material ${ing.rawMaterialId} not found.`, 404, 'MATERIAL_NOT_FOUND');
      totalCost += (Number(ing.quantity) || 0) * mat.costPerUnit;
    }
    totalCost = round2(totalCost / Math.max(1, Number(yieldQty)));

    const recipe = await prisma.$transaction(async (tx) => {
      const existing = await tx.recipe.findFirst({
        where: { menuItemId, variantId: variantId || null },
      });

      let rec;
      if (existing) {
        await tx.recipeIngredient.deleteMany({ where: { recipeId: existing.id } });
        rec = await tx.recipe.update({
          where: { id: existing.id },
          data: {
            yieldQty: Number(yieldQty) || 1,
            totalCost,
            notes: notes || null,
            ingredients: {
              create: ingredients.map((i: any) => ({
                rawMaterialId: i.rawMaterialId,
                quantity: Number(i.quantity),
                unit: i.unit || matMap.get(i.rawMaterialId)?.unit || 'g',
              })),
            },
          },
          include: { menuItem: true, ingredients: { include: { rawMaterial: true } } },
        });
      } else {
        rec = await tx.recipe.create({
          data: {
            restaurantId: restaurant.id,
            menuItemId,
            variantId: variantId || null,
            yieldQty: Number(yieldQty) || 1,
            totalCost,
            notes: notes || null,
            ingredients: {
              create: ingredients.map((i: any) => ({
                rawMaterialId: i.rawMaterialId,
                quantity: Number(i.quantity),
                unit: i.unit || matMap.get(i.rawMaterialId)?.unit || 'g',
              })),
            },
          },
          include: { menuItem: true, ingredients: { include: { rawMaterial: true } } },
        });
      }

      await tx.menuItem.update({
        where: { id: menuItemId },
        data: { costPrice: totalCost },
      });

      return rec;
    });

    res.json({ success: true, data: { recipe } });
  } catch (err) {
    next(err);
  }
}

export async function deductStockForOrder(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const orderId = String(req.params.orderId);

    const order = await prisma.order.findFirst({
      where: { id: orderId, restaurantId: restaurant.id, deletedAt: null },
      include: { items: true },
    });
    if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
    if (order.stockDeducted) {
      return res.json({ success: true, message: 'Stock already deducted for this order.', alreadyDeducted: true });
    }

    const menuItemIds = order.items.map((i) => i.menuItemId);
    const recipes = await prisma.recipe.findMany({
      where: { restaurantId: restaurant.id, menuItemId: { in: menuItemIds } },
      include: { ingredients: { include: { rawMaterial: true } } },
    });
    const recipeMap = new Map(recipes.map((r) => [r.menuItemId, r]));

    await prisma.$transaction(async (tx) => {
      for (const item of order.items) {
        const recipe = recipeMap.get(item.menuItemId);
        if (!recipe) continue;

        for (const ing of recipe.ingredients) {
          const deductQty = round2(ing.quantity * item.quantity);
          const mat = await tx.rawMaterial.findUnique({ where: { id: ing.rawMaterialId } });
          if (!mat) continue;

          const newStock = round2(Math.max(0, mat.currentStock - deductQty));
          await tx.rawMaterial.update({
            where: { id: mat.id },
            data: { currentStock: newStock },
          });

          await tx.stockMovement.create({
            data: {
              rawMaterialId: mat.id,
              restaurantId: restaurant.id,
              type: 'ORDER_DEDUCTION',
              quantity: -deductQty,
              previousStock: mat.currentStock,
              newStock,
              unitCost: mat.costPerUnit,
              referenceType: 'ORDER',
              referenceId: order.id,
              reason: `Order ${order.orderNumber || order.id}`,
              recordedBy: req.user!.id,
            },
          });
        }
      }

      await tx.order.update({
        where: { id: order.id },
        data: { stockDeducted: true },
      });
    });

    res.json({ success: true, message: 'Recipe stock deducted for order.' });
  } catch (err) {
    next(err);
  }
}

// ── SUPPLIERS & PURCHASE ORDERS ───────────────────────────────

export async function listSuppliers(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const suppliers = await prisma.supplier.findMany({
      where: { restaurantId: restaurant.id, isActive: true },
      include: { purchaseOrders: { orderBy: { createdAt: 'desc' }, take: 5 } },
      orderBy: { name: 'asc' },
    });
    res.json({ success: true, data: { suppliers } });
  } catch (err) {
    next(err);
  }
}

export async function createSupplier(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { name, contactPerson, phone, email, address, gstin, paymentTerms } = req.body;
    if (!name) throw new AppError('Supplier name is required.', 400, 'INVALID_SUPPLIER');

    const supplier = await prisma.supplier.create({
      data: {
        restaurantId: restaurant.id,
        name,
        contactPerson: contactPerson || null,
        phone: phone || null,
        email: email || null,
        address: address || null,
        gstin: gstin || null,
        paymentTerms: paymentTerms || null,
      },
    });
    res.status(201).json({ success: true, data: { supplier } });
  } catch (err) {
    next(err);
  }
}

export async function paySupplier(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { amount, method = 'BANK_TRANSFER', reference, notes, purchaseOrderId } = req.body;
    const amt = round2(Number(amount));
    if (!amt || amt <= 0) throw new AppError('Valid payment amount required.', 400, 'INVALID_AMOUNT');

    const supplier = await prisma.supplier.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!supplier) throw new AppError('Supplier not found.', 404, 'SUPPLIER_NOT_FOUND');

    const payment = await prisma.$transaction(async (tx) => {
      const p = await tx.supplierPayment.create({
        data: {
          restaurantId: restaurant.id,
          supplierId: id,
          purchaseOrderId: purchaseOrderId || null,
          amount: amt,
          method,
          reference: reference || null,
          notes: notes || null,
        },
      });
      await tx.supplier.update({
        where: { id },
        data: { outstandingBalance: round2(Math.max(0, supplier.outstandingBalance - amt)) },
      });
      if (purchaseOrderId) {
        await tx.purchaseOrder.update({
          where: { id: purchaseOrderId },
          data: { paidAmount: { increment: amt } },
        });
      }
      return p;
    });

    res.status(201).json({ success: true, data: { payment } });
  } catch (err) {
    next(err);
  }
}

export async function listPurchaseOrders(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const purchaseOrders = await prisma.purchaseOrder.findMany({
      where: { restaurantId: restaurant.id },
      include: {
        supplier: { select: { id: true, name: true } },
        items: { include: { rawMaterial: { select: { id: true, name: true, unit: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: { purchaseOrders } });
  } catch (err) {
    next(err);
  }
}

export async function createPurchaseOrder(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { supplierId, items = [], taxAmount = 0, invoiceNumber, notes, outletId } = req.body;
    if (!supplierId || !Array.isArray(items) || items.length === 0) {
      throw new AppError('Supplier and at least one item are required.', 400, 'INVALID_PO');
    }

    let subtotal = 0;
    const poItems = items.map((i: any) => {
      const qty = Number(i.orderedQty) || 0;
      const price = Number(i.unitPrice) || 0;
      const total = round2(qty * price);
      subtotal = round2(subtotal + total);
      return {
        rawMaterialId: i.rawMaterialId,
        orderedQty: qty,
        unitPrice: price,
        totalPrice: total,
      };
    });

    const poNumber = `PO-${Date.now().toString().slice(-6)}-${crypto.randomBytes(1).toString('hex').toUpperCase()}`;
    const totalAmount = round2(subtotal + (Number(taxAmount) || 0));

    const po = await prisma.purchaseOrder.create({
      data: {
        poNumber,
        restaurantId: restaurant.id,
        outletId: outletId || null,
        supplierId,
        status: 'ORDERED',
        subtotal,
        taxAmount: Number(taxAmount) || 0,
        totalAmount,
        invoiceNumber: invoiceNumber || null,
        notes: notes || null,
        createdBy: req.user!.id,
        items: { create: poItems },
      },
      include: { supplier: true, items: { include: { rawMaterial: true } } },
    });

    res.status(201).json({ success: true, data: { purchaseOrder: po } });
  } catch (err) {
    next(err);
  }
}

export async function receivePurchaseOrder(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { receivedItems = [], invoiceNumber } = req.body; // [{ itemId, receivedQty }]

    const po = await prisma.purchaseOrder.findFirst({
      where: { id, restaurantId: restaurant.id },
      include: { items: true },
    });
    if (!po) throw new AppError('Purchase order not found.', 404, 'PO_NOT_FOUND');

    const recMap = new Map<string, number>(
      receivedItems.map((ri: any) => [ri.itemId, Number(ri.receivedQty) || 0])
    );

    const updated = await prisma.$transaction(async (tx) => {
      let receivedValue = 0;

      for (const item of po.items) {
        const addQty = recMap.has(item.id)
          ? recMap.get(item.id)!
          : Math.max(0, item.orderedQty - item.receivedQty);
        if (addQty <= 0) continue;

        await tx.purchaseOrderItem.update({
          where: { id: item.id },
          data: { receivedQty: { increment: addQty } },
        });

        const mat = await tx.rawMaterial.findUnique({ where: { id: item.rawMaterialId } });
        if (mat) {
          const newStock = round2(mat.currentStock + addQty);
          await tx.rawMaterial.update({
            where: { id: mat.id },
            data: { currentStock: newStock, costPerUnit: item.unitPrice },
          });
          await tx.stockMovement.create({
            data: {
              rawMaterialId: mat.id,
              restaurantId: restaurant.id,
              type: 'PURCHASE_IN',
              quantity: addQty,
              previousStock: mat.currentStock,
              newStock,
              unitCost: item.unitPrice,
              referenceType: 'PURCHASE_ORDER',
              referenceId: po.id,
              reason: `PO ${po.poNumber}`,
              recordedBy: req.user!.id,
            },
          });
        }

        receivedValue = round2(receivedValue + addQty * item.unitPrice);
      }

      const refreshedItems = await tx.purchaseOrderItem.findMany({ where: { purchaseOrderId: po.id } });
      const allReceived = refreshedItems.every((i) => i.receivedQty >= i.orderedQty);

      if (receivedValue > 0) {
        await tx.supplier.update({
          where: { id: po.supplierId },
          data: { outstandingBalance: { increment: receivedValue } },
        });
      }

      return tx.purchaseOrder.update({
        where: { id: po.id },
        data: {
          status: allReceived ? 'RECEIVED' : 'PARTIAL',
          receivedAt: allReceived ? new Date() : po.receivedAt,
          invoiceNumber: invoiceNumber || po.invoiceNumber,
        },
        include: { supplier: true, items: { include: { rawMaterial: true } } },
      });
    });

    res.json({ success: true, data: { purchaseOrder: updated } });
  } catch (err) {
    next(err);
  }
}
