import { Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import { prisma } from '../lib/prisma';
import { AppError } from '../utils/AppError';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { resolveRmsRestaurant } from '../utils/rmsContext';
import { getSocketServer, emitOrderStatusUpdate } from '../services/socket.service';

// ── FLOORS & SECTIONS ─────────────────────────────────────────

export async function listFloors(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    let floors = await prisma.floor.findMany({
      where: { restaurantId: restaurant.id },
      include: {
        sections: { orderBy: { sortOrder: 'asc' } },
        tables: { orderBy: { tableNumber: 'asc' } },
      },
      orderBy: { sortOrder: 'asc' },
    });

    if (floors.length === 0) {
      const mainFloor = await prisma.floor.create({
        data: {
          restaurantId: restaurant.id,
          name: 'Ground Floor',
          sortOrder: 0,
          sections: {
            create: [{ restaurantId: restaurant.id, name: 'Main Dining', sortOrder: 0 }],
          },
        },
        include: { sections: true, tables: true },
      });
      floors = [mainFloor];
    }

    res.json({ success: true, data: { floors } });
  } catch (err) {
    next(err);
  }
}

export async function createFloor(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { name, outletId, sortOrder } = req.body;
    if (!name) throw new AppError('Floor name is required.', 400, 'INVALID_FLOOR');

    const floor = await prisma.floor.create({
      data: {
        restaurantId: restaurant.id,
        outletId: outletId || null,
        name,
        sortOrder: Number(sortOrder) || 0,
      },
      include: { sections: true, tables: true },
    });
    res.status(201).json({ success: true, data: { floor } });
  } catch (err) {
    next(err);
  }
}

export async function createSection(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const floorId = String(req.params.floorId);
    const { name, sortOrder } = req.body;
    if (!name) throw new AppError('Section name is required.', 400, 'INVALID_SECTION');

    const floor = await prisma.floor.findFirst({ where: { id: floorId, restaurantId: restaurant.id } });
    if (!floor) throw new AppError('Floor not found.', 404, 'FLOOR_NOT_FOUND');

    const section = await prisma.floorSection.create({
      data: { floorId, restaurantId: restaurant.id, name, sortOrder: Number(sortOrder) || 0 },
    });
    res.status(201).json({ success: true, data: { section } });
  } catch (err) {
    next(err);
  }
}

// ── TABLES ────────────────────────────────────────────────────

export async function listTables(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const tables = await prisma.restaurantTable.findMany({
      where: { restaurantId: restaurant.id, isActive: true },
      include: { floor: true, section: true },
      orderBy: { tableNumber: 'asc' },
    });
    res.json({ success: true, data: { tables } });
  } catch (err) {
    next(err);
  }
}

export async function createTable(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { tableNumber, name, capacity = 4, floorId, sectionId, posX = 0, posY = 0, shape = 'SQUARE', outletId } = req.body;
    if (!tableNumber) throw new AppError('Table number is required.', 400, 'INVALID_TABLE');

    const dup = await prisma.restaurantTable.findFirst({
      where: { restaurantId: restaurant.id, tableNumber: String(tableNumber).trim() },
    });
    if (dup) throw new AppError(`Table ${tableNumber} already exists.`, 409, 'DUPLICATE_TABLE');

    const table = await prisma.restaurantTable.create({
      data: {
        restaurantId: restaurant.id,
        outletId: outletId || null,
        floorId: floorId || null,
        sectionId: sectionId || null,
        tableNumber: String(tableNumber).trim(),
        name: name || `Table ${tableNumber}`,
        capacity: Number(capacity) || 4,
        posX: Number(posX) || 0,
        posY: Number(posY) || 0,
        shape,
      },
    });
    res.status(201).json({ success: true, data: { table } });
  } catch (err) {
    next(err);
  }
}

export async function updateTable(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const existing = await prisma.restaurantTable.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!existing) throw new AppError('Table not found.', 404, 'TABLE_NOT_FOUND');

    const { name, capacity, posX, posY, shape, status, assignedWaiterId, floorId, sectionId } = req.body;
    const table = await prisma.restaurantTable.update({
      where: { id },
      data: {
        name: name ?? existing.name,
        capacity: capacity !== undefined ? Number(capacity) : existing.capacity,
        posX: posX !== undefined ? Number(posX) : existing.posX,
        posY: posY !== undefined ? Number(posY) : existing.posY,
        shape: shape ?? existing.shape,
        status: status ?? existing.status,
        assignedWaiterId: assignedWaiterId !== undefined ? assignedWaiterId : existing.assignedWaiterId,
        floorId: floorId !== undefined ? floorId : existing.floorId,
        sectionId: sectionId !== undefined ? sectionId : existing.sectionId,
      },
    });

    const io = getSocketServer();
    if (io) io.to(`restaurant:${restaurant.id}`).emit('table:updated', { table });

    res.json({ success: true, data: { table } });
  } catch (err) {
    next(err);
  }
}

export async function mergeTables(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { primaryTableId, secondaryTableIds = [] } = req.body;
    if (!primaryTableId || !Array.isArray(secondaryTableIds) || secondaryTableIds.length === 0) {
      throw new AppError('Primary and secondary tables are required.', 400, 'INVALID_MERGE');
    }

    await prisma.restaurantTable.updateMany({
      where: { id: { in: secondaryTableIds }, restaurantId: restaurant.id },
      data: { mergedWithTableId: primaryTableId, status: 'OCCUPIED' },
    });

    const io = getSocketServer();
    if (io) io.to(`restaurant:${restaurant.id}`).emit('table:updated', { primaryTableId });

    res.json({ success: true, message: 'Tables merged.' });
  } catch (err) {
    next(err);
  }
}

export async function splitTable(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);

    await prisma.restaurantTable.updateMany({
      where: {
        restaurantId: restaurant.id,
        OR: [{ id }, { mergedWithTableId: id }],
      },
      data: { mergedWithTableId: null },
    });

    const io = getSocketServer();
    if (io) io.to(`restaurant:${restaurant.id}`).emit('table:updated', { tableId: id });

    res.json({ success: true, message: 'Table unmerged / split.' });
  } catch (err) {
    next(err);
  }
}

export async function getTableHistory(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const table = await prisma.restaurantTable.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!table) throw new AppError('Table not found.', 404, 'TABLE_NOT_FOUND');

    const orders = await prisma.order.findMany({
      where: {
        restaurantId: restaurant.id,
        deletedAt: null,
        OR: [{ tableId: id }, { tableNumber: table.tableNumber }],
      },
      include: { items: { include: { menuItem: { select: { name: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });

    res.json({ success: true, data: { table, orders } });
  } catch (err) {
    next(err);
  }
}

// ── KITCHEN STATIONS & KOT / KDS ──────────────────────────────

export async function listKitchenStations(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    let stations = await prisma.kitchenStation.findMany({
      where: { restaurantId: restaurant.id },
      orderBy: { createdAt: 'asc' },
    });

    if (stations.length === 0) {
      const defaults = [
        { code: 'MAIN_KITCHEN', name: 'Main Kitchen' },
        { code: 'BAKERY', name: 'Bakery' },
        { code: 'BEVERAGE', name: 'Beverage Counter' },
        { code: 'DESSERT', name: 'Dessert Counter' },
        { code: 'PIZZA', name: 'Pizza Station' },
      ];
      await prisma.kitchenStation.createMany({
        data: defaults.map((d) => ({ ...d, restaurantId: restaurant.id })),
      });
      stations = await prisma.kitchenStation.findMany({ where: { restaurantId: restaurant.id } });
    }

    res.json({ success: true, data: { stations } });
  } catch (err) {
    next(err);
  }
}

export async function listKots(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const disabledTabs = Array.isArray(restaurant.disabledTabs) ? (restaurant.disabledTabs as string[]) : [];
    if (disabledTabs.includes('kds')) {
      throw new AppError('Kitchen Display System (KDS) is disabled for this restaurant.', 403, 'KDS_DISABLED');
    }
    const { stationCode, status } = req.query;

    const where: any = { restaurantId: restaurant.id };
    if (stationCode && stationCode !== 'ALL') where.stationCode = String(stationCode);
    if (status && status !== 'ALL') where.status = String(status);

    const kots = await prisma.kOT.findMany({
      where,
      include: {
        items: true,
        order: { select: { id: true, orderNumber: true, guestName: true, orderType: true, tableNumber: true, status: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    res.json({ success: true, data: { kots } });
  } catch (err) {
    next(err);
  }
}

export async function updateKotStatus(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const disabledTabs = Array.isArray(restaurant.disabledTabs) ? (restaurant.disabledTabs as string[]) : [];
    if (disabledTabs.includes('kds')) {
      throw new AppError('Kitchen Display System (KDS) is disabled for this restaurant.', 403, 'KDS_DISABLED');
    }
    const id = String(req.params.id);
    const { status } = req.body; // PENDING, PREPARING, READY, SERVED, CANCELLED

    const kot = await prisma.kOT.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!kot) throw new AppError('KOT not found.', 404, 'KOT_NOT_FOUND');

    const now = new Date();
    const updated = await prisma.kOT.update({
      where: { id },
      data: {
        status,
        startedAt: status === 'PREPARING' && !kot.startedAt ? now : kot.startedAt,
        readyAt: status === 'READY' && !kot.readyAt ? now : kot.readyAt,
        completedAt: (status === 'SERVED' || status === 'CANCELLED') ? now : kot.completedAt,
      },
      include: { items: true },
    });

    // Sync parent Order status
    if (status === 'PREPARING') {
      await prisma.order.updateMany({
        where: { id: kot.orderId, status: { in: ['PENDING', 'CONFIRMED'] } },
        data: { status: 'PREPARING', preparingAt: now },
      });
      emitOrderStatusUpdate(kot.orderId, restaurant.id, { orderId: kot.orderId, status: 'PREPARING', updatedAt: now.toISOString() });
    } else if (status === 'READY') {
      const siblingKots = await prisma.kOT.findMany({ where: { orderId: kot.orderId, status: { not: 'CANCELLED' } } });
      if (siblingKots.every((k) => k.status === 'READY' || k.status === 'SERVED')) {
        await prisma.order.update({
          where: { id: kot.orderId },
          data: { status: 'READY', readyAt: now },
        });
        emitOrderStatusUpdate(kot.orderId, restaurant.id, { orderId: kot.orderId, status: 'READY', updatedAt: now.toISOString() });
      }
    }

    const io = getSocketServer();
    if (io) io.to(`restaurant:${restaurant.id}`).emit('kot:updated', updated);

    res.json({ success: true, data: { kot: updated } });
  } catch (err) {
    next(err);
  }
}

export async function updateKotItemStatus(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const itemId = String(req.params.itemId);
    const { status } = req.body;

    const item = await prisma.kOTItem.findFirst({
      where: { id: itemId, kot: { restaurantId: restaurant.id } },
    });
    if (!item) throw new AppError('KOT item not found.', 404, 'KOT_ITEM_NOT_FOUND');

    const now = new Date();
    const updated = await prisma.kOTItem.update({
      where: { id: itemId },
      data: {
        status,
        startedAt: status === 'PREPARING' && !item.startedAt ? now : item.startedAt,
        readyAt: status === 'READY' && !item.readyAt ? now : item.readyAt,
      },
    });

    const io = getSocketServer();
    if (io) io.to(`restaurant:${restaurant.id}`).emit('kot:updated', { kotId: item.kotId });

    res.json({ success: true, data: { item: updated } });
  } catch (err) {
    next(err);
  }
}

export async function getKotPerformance(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const kots = await prisma.kOT.findMany({
      where: { restaurantId: restaurant.id, createdAt: { gte: today } },
    });

    const completed = kots.filter((k) => k.readyAt && k.createdAt);
    const avgPrepMins = completed.length
      ? Math.round(
          completed.reduce((sum, k) => sum + (k.readyAt!.getTime() - k.createdAt.getTime()) / 60000, 0) / completed.length
        )
      : 0;
    const overdueCount = kots.filter(
      (k) => (k.status === 'PENDING' || k.status === 'PREPARING') && Date.now() - k.createdAt.getTime() > 20 * 60000
    ).length;

    res.json({
      success: true,
      data: {
        totalToday: kots.length,
        completedCount: completed.length,
        pendingCount: kots.filter((k) => k.status === 'PENDING').length,
        preparingCount: kots.filter((k) => k.status === 'PREPARING').length,
        avgPrepMins,
        overdueCount,
      },
    });
  } catch (err) {
    next(err);
  }
}
