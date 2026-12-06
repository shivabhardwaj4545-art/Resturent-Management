import { Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { AppError } from '../utils/AppError';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { resolveRmsRestaurant } from '../utils/rmsContext';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

// ── EXPENSES ──────────────────────────────────────────────────

export async function listExpenses(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { category, startDate, endDate, outletId } = req.query;
    const where: any = { restaurantId: restaurant.id };
    if (category && category !== 'ALL') where.category = String(category);
    if (outletId) where.outletId = String(outletId);
    if (startDate || endDate) {
      where.expenseDate = {};
      if (startDate) where.expenseDate.gte = new Date(String(startDate));
      if (endDate) where.expenseDate.lte = new Date(String(endDate));
    }

    const expenses = await prisma.expense.findMany({
      where,
      orderBy: { expenseDate: 'desc' },
      take: 200,
    });
    const totalExpenses = round2(expenses.reduce((s, e) => s + e.amount, 0));
    res.json({ success: true, data: { expenses, totalExpenses } });
  } catch (err) {
    next(err);
  }
}

export async function createExpense(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { category, amount, paymentMethod = 'CASH', description, receiptUrl, expenseDate, outletId } = req.body;
    const amt = round2(Number(amount));
    if (!category || !amt || amt <= 0) {
      throw new AppError('Expense category and positive amount are required.', 400, 'INVALID_EXPENSE');
    }

    const expense = await prisma.expense.create({
      data: {
        restaurantId: restaurant.id,
        outletId: outletId || null,
        category: String(category).toUpperCase(),
        amount: amt,
        paymentMethod,
        description: description || null,
        receiptUrl: receiptUrl || null,
        expenseDate: expenseDate ? new Date(expenseDate) : new Date(),
        recordedBy: req.user!.id,
      },
    });

    // If paid in cash during an open shift, increment expensesPaid
    if (paymentMethod === 'CASH') {
      const openShift = await prisma.cashRegisterShift.findFirst({
        where: { restaurantId: restaurant.id, status: 'OPEN' },
        orderBy: { openedAt: 'desc' },
      });
      if (openShift) {
        await prisma.cashRegisterShift.update({
          where: { id: openShift.id },
          data: { expensesPaid: { increment: amt } },
        });
      }
    }

    res.status(201).json({ success: true, data: { expense } });
  } catch (err) {
    next(err);
  }
}

// ── CASH REGISTER SHIFTS ──────────────────────────────────────

export async function listCashShifts(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const shifts = await prisma.cashRegisterShift.findMany({
      where: { restaurantId: restaurant.id },
      orderBy: { openedAt: 'desc' },
      take: 50,
    });
    res.json({ success: true, data: { shifts } });
  } catch (err) {
    next(err);
  }
}

export async function openCashShift(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { openingBalance = 0, outletId, notes } = req.body;

    const existingOpen = await prisma.cashRegisterShift.findFirst({
      where: { restaurantId: restaurant.id, status: 'OPEN' },
    });
    if (existingOpen) {
      throw new AppError('A cash register shift is already open. Close it first.', 409, 'SHIFT_ALREADY_OPEN');
    }

    const shift = await prisma.cashRegisterShift.create({
      data: {
        restaurantId: restaurant.id,
        outletId: outletId || null,
        cashierId: req.user!.id,
        cashierName: req.user!.name,
        openingBalance: round2(Number(openingBalance) || 0),
        status: 'OPEN',
        notes: notes || null,
      },
    });
    res.status(201).json({ success: true, data: { shift } });
  } catch (err) {
    next(err);
  }
}

export async function closeCashShift(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const { closingBalance, notes } = req.body;

    const shift = await prisma.cashRegisterShift.findFirst({
      where: { id, restaurantId: restaurant.id, status: 'OPEN' },
    });
    if (!shift) throw new AppError('Open cash register shift not found.', 404, 'SHIFT_NOT_FOUND');

    const expectedBalance = round2(shift.openingBalance + shift.cashSales - shift.expensesPaid);
    const actualClosing = round2(Number(closingBalance) ?? expectedBalance);
    const discrepancy = round2(actualClosing - expectedBalance);

    const closed = await prisma.cashRegisterShift.update({
      where: { id },
      data: {
        closingBalance: actualClosing,
        expectedBalance,
        discrepancy,
        status: 'CLOSED',
        closedAt: new Date(),
        notes: notes ?? shift.notes,
      },
    });

    res.json({ success: true, data: { shift: closed } });
  } catch (err) {
    next(err);
  }
}

// ── REAL-TIME RMS DASHBOARD & 25 REPORTS ENGINE ───────────────

export async function getRmsDashboardMetrics(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { startDate, endDate, outletId } = req.query;

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const rangeStart = startDate ? new Date(String(startDate)) : today;
    const rangeEnd = endDate ? new Date(String(endDate)) : new Date();

    const orderWhere: any = {
      restaurantId: restaurant.id,
      deletedAt: null,
      createdAt: { gte: rangeStart, lte: rangeEnd },
    };
    if (outletId) orderWhere.outletId = String(outletId);

    const [orders, expenses, tables, materials, customers, outlets] = await Promise.all([
      prisma.order.findMany({
        where: orderWhere,
        include: {
          items: { include: { menuItem: { select: { id: true, name: true, categoryId: true, costPrice: true, category: { select: { name: true } } } } } },
          paymentSplits: true,
        },
      }),
      prisma.expense.findMany({
        where: { restaurantId: restaurant.id, expenseDate: { gte: rangeStart, lte: rangeEnd } },
      }),
      prisma.restaurantTable.findMany({ where: { restaurantId: restaurant.id, isActive: true } }),
      prisma.rawMaterial.findMany({ where: { restaurantId: restaurant.id, isActive: true } }),
      prisma.customerProfile.count({ where: { restaurantId: restaurant.id } }),
      prisma.outlet.findMany({ where: { restaurantId: restaurant.id } }),
    ]);

    const activeOrders = orders.filter((o) => o.status !== 'CANCELLED');
    const completedOrders = orders.filter((o) => o.status === 'DELIVERED');
    const pendingOrders = orders.filter((o) => ['PENDING', 'CONFIRMED', 'PREPARING', 'BAKING', 'READY'].includes(o.status));
    const cancelledOrders = orders.filter((o) => o.status === 'CANCELLED');
    const refundedOrders = orders.filter((o) => o.paymentStatus === 'REFUNDED');

    const grossSales = round2(activeOrders.reduce((s, o) => s + o.subtotal, 0));
    const totalDiscounts = round2(activeOrders.reduce((s, o) => s + o.discount, 0));
    const totalGst = round2(activeOrders.reduce((s, o) => s + o.gstAmount, 0));
    const totalRefunds = round2(refundedOrders.reduce((s, o) => s + o.total, 0));
    const netSales = round2(activeOrders.reduce((s, o) => s + o.total, 0) - totalRefunds);
    const totalExpenses = round2(expenses.reduce((s, e) => s + e.amount, 0));
    const avgOrderValue = activeOrders.length ? round2(netSales / activeOrders.length) : 0;

    // Payment breakdown
    const paymentBreakdown: Record<string, number> = {};
    for (const o of activeOrders) {
      if (o.paymentSplits.length > 0) {
        for (const sp of o.paymentSplits) {
          paymentBreakdown[sp.method] = round2((paymentBreakdown[sp.method] || 0) + sp.amount);
        }
      } else {
        const m = o.counterPaymentMethod || o.paymentMethod;
        paymentBreakdown[m] = round2((paymentBreakdown[m] || 0) + o.total);
      }
    }

    // Best-selling items & categories
    const itemStats = new Map<string, { name: string; qty: number; revenue: number; cost: number }>();
    const catStats = new Map<string, { name: string; qty: number; revenue: number }>();
    for (const o of activeOrders) {
      for (const it of o.items) {
        const iKey = it.menuItemId;
        const prev = itemStats.get(iKey) || { name: it.menuItem.name, qty: 0, revenue: 0, cost: 0 };
        prev.qty += it.quantity;
        prev.revenue = round2(prev.revenue + it.subtotal);
        prev.cost = round2(prev.cost + (it.menuItem.costPrice || 0) * it.quantity);
        itemStats.set(iKey, prev);

        const cName = it.menuItem.category?.name || 'Uncategorized';
        const cPrev = catStats.get(cName) || { name: cName, qty: 0, revenue: 0 };
        cPrev.qty += it.quantity;
        cPrev.revenue = round2(cPrev.revenue + it.subtotal);
        catStats.set(cName, cPrev);
      }
    }

    const totalInventoryValue = round2(materials.reduce((s, m) => s + m.currentStock * m.costPerUnit, 0));
    const lowStockIngredients = materials.filter((m) => m.currentStock <= m.reorderLevel).length;
    const activeTables = tables.filter((t) => t.status !== 'AVAILABLE').length;
    const availableTables = tables.filter((t) => t.status === 'AVAILABLE').length;

    res.json({
      success: true,
      data: {
        summary: {
          grossSales,
          netSales,
          totalGst,
          totalDiscounts,
          totalRefunds,
          totalExpenses,
          estimatedProfit: round2(netSales - totalExpenses),
          totalOrders: orders.length,
          completedOrders: completedOrders.length,
          pendingOrders: pendingOrders.length,
          cancelledOrders: cancelledOrders.length,
          avgOrderValue,
          totalCustomers: customers,
          activeTables,
          availableTables,
          totalInventoryValue,
          lowStockIngredients,
        },
        paymentBreakdown: Object.entries(paymentBreakdown).map(([method, amount]) => ({ method, amount })),
        bestSellingItems: Array.from(itemStats.values()).sort((a, b) => b.revenue - a.revenue).slice(0, 10),
        topCategories: Array.from(catStats.values()).sort((a, b) => b.revenue - a.revenue).slice(0, 10),
        outletsCount: outlets.length,
        recentTransactions: activeOrders.slice(0, 15).map((o) => ({
          id: o.id,
          orderNumber: o.orderNumber,
          total: o.total,
          paymentStatus: o.paymentStatus,
          paymentMethod: o.counterPaymentMethod || o.paymentMethod,
          createdAt: o.createdAt,
        })),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function generateRmsReport(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { type = 'DAILY_SALES', startDate, endDate } = req.query;

    const start = startDate ? new Date(String(startDate)) : new Date(Date.now() - 30 * 86400000);
    const end = endDate ? new Date(String(endDate)) : new Date();

    const reportType = String(type).toUpperCase();
    let rows: any[] = [];

    if (['DAILY_SALES', 'WEEKLY_SALES', 'MONTHLY_SALES', 'YEARLY_SALES', 'GST_REPORT', 'DISCOUNT_REPORT', 'CANCELLED_ORDERS', 'REFUND_REPORT', 'ONLINE_ORDERS'].includes(reportType)) {
      const where: any = { restaurantId: restaurant.id, deletedAt: null, createdAt: { gte: start, lte: end } };
      if (reportType === 'CANCELLED_ORDERS') where.status = 'CANCELLED';
      if (reportType === 'REFUND_REPORT') where.paymentStatus = 'REFUNDED';
      if (reportType === 'ONLINE_ORDERS') where.orderType = { in: ['ONLINE', 'DELIVERY', 'PICKUP'] };

      const orders = await prisma.order.findMany({ where, orderBy: { createdAt: 'desc' } });
      rows = orders.map((o) => ({
        OrderNumber: o.orderNumber || o.id,
        Date: o.createdAt.toISOString(),
        Type: o.orderType,
        Channel: o.channel,
        Status: o.status,
        PaymentStatus: o.paymentStatus,
        GrossAmount: o.subtotal,
        Discount: o.discount,
        GST: o.gstAmount,
        NetTotal: o.total,
      }));
    } else if (reportType === 'EXPENSE_REPORT') {
      const expenses = await prisma.expense.findMany({
        where: { restaurantId: restaurant.id, expenseDate: { gte: start, lte: end } },
        orderBy: { expenseDate: 'desc' },
      });
      rows = expenses.map((e) => ({
        Date: e.expenseDate.toISOString().slice(0, 10),
        Category: e.category,
        Method: e.paymentMethod,
        Amount: e.amount,
        Description: e.description || '',
      }));
    } else if (['INVENTORY_REPORT', 'WASTAGE_REPORT', 'STOCK_MOVEMENT'].includes(reportType)) {
      const movements = await prisma.stockMovement.findMany({
        where: {
          restaurantId: restaurant.id,
          createdAt: { gte: start, lte: end },
          ...(reportType === 'WASTAGE_REPORT' ? { type: { in: ['WASTAGE', 'DAMAGED'] } } : {}),
        },
        include: { rawMaterial: { select: { name: true, unit: true } } },
        orderBy: { createdAt: 'desc' },
      });
      rows = movements.map((m) => ({
        Date: m.createdAt.toISOString(),
        Material: m.rawMaterial.name,
        Type: m.type,
        Quantity: m.quantity,
        Unit: m.rawMaterial.unit,
        NewStock: m.newStock,
        Reason: m.reason || '',
      }));
    } else if (reportType === 'FOOD_COST_REPORT') {
      const recipes = await prisma.recipe.findMany({
        where: { restaurantId: restaurant.id },
        include: { menuItem: { select: { name: true, price: true } } },
      });
      rows = recipes.map((r) => {
        const selling = r.menuItem.price;
        const cost = r.totalCost;
        return {
          MenuItem: r.menuItem.name,
          SellingPrice: selling,
          IngredientCost: cost,
          GrossProfit: round2(selling - cost),
          FoodCostPct: selling > 0 ? round2((cost / selling) * 100) : 0,
        };
      });
    } else if (['PURCHASE_REPORT', 'SUPPLIER_REPORT'].includes(reportType)) {
      const pos = await prisma.purchaseOrder.findMany({
        where: { restaurantId: restaurant.id, createdAt: { gte: start, lte: end } },
        include: { supplier: { select: { name: true } } },
      });
      rows = pos.map((p) => ({
        PONumber: p.poNumber,
        Supplier: p.supplier.name,
        Status: p.status,
        TotalAmount: p.totalAmount,
        PaidAmount: p.paidAmount,
        Date: p.createdAt.toISOString().slice(0, 10),
      }));
    } else if (reportType === 'CUSTOMER_REPORT') {
      const customers = await prisma.customerProfile.findMany({
        where: { restaurantId: restaurant.id },
        orderBy: { totalSpent: 'desc' },
      });
      rows = customers.map((c) => ({
        Name: c.name,
        Phone: c.phone,
        Tier: c.tier,
        TotalOrders: c.totalOrders,
        TotalSpent: c.totalSpent,
        LoyaltyPoints: c.loyaltyPoints,
      }));
    } else {
      // Fallback: Item-wise / Category-wise / Profitability summary
      const orders = await prisma.order.findMany({
        where: { restaurantId: restaurant.id, deletedAt: null, status: { not: 'CANCELLED' }, createdAt: { gte: start, lte: end } },
        include: { items: { include: { menuItem: { select: { name: true, costPrice: true } } } } },
      });
      const map = new Map<string, any>();
      for (const o of orders) {
        for (const it of o.items) {
          const prev = map.get(it.menuItemId) || { Item: it.menuItem.name, QuantitySold: 0, Revenue: 0, Cost: 0 };
          prev.QuantitySold += it.quantity;
          prev.Revenue = round2(prev.Revenue + it.subtotal);
          prev.Cost = round2(prev.Cost + (it.menuItem.costPrice || 0) * it.quantity);
          map.set(it.menuItemId, prev);
        }
      }
      rows = Array.from(map.values()).map((r) => ({ ...r, Profit: round2(r.Revenue - r.Cost) }));
    }

    res.json({ success: true, data: { reportType, rows } });
  } catch (err) {
    next(err);
  }
}
