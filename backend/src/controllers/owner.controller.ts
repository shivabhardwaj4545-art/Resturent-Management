import crypto from 'node:crypto';
import { Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { AppError } from '../utils/AppError';
import { uploadMenuItemImage, uploadRestaurantLogo, uploadRestaurantBanner, uploadRestaurantPaymentQr } from '../services/cloudinary.service';
import { emitOrderStatusUpdate, emitNotification, emitUserLoyaltyUpdate, emitPaymentNotReceived, emitOrderDeleted, emitTableSessionUpdate, emitCouponsUpdated, getSocketServer } from '../services/socket.service';
import { cacheDelPattern, cacheSet } from '../services/redis.service';
import type { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { generateTableSignature } from '../utils/tableSignature';
import { parseMenuDocumentAI } from '../services/ai.gemini.service';
import { sortOperatingHours } from '../utils/operatingHours';
import { logger } from '../utils/logger';
import { sendKitchenStaffWelcomeEmail } from '../services/email.service';
import { checkRestaurantSubscriptionExpiry } from '../jobs/subscription.job';
import { UpiProviderRegistry } from '../services/payment/UpiProviderRegistry';
import { isValidUpiId } from '../services/payment.upi.service';
import { MerchantAccountService } from '../services/merchant.account.service';
import { normalizeTableNumber } from './tableSession.controller';
import {
  cancelRazorpaySubscription,
  confirmRazorpaySubscription,
  createRazorpayPlan,
  createRazorpaySubscription,
  fetchRazorpaySubscription,
  getRazorpayBillingCycle,
  getRazorpayBillingCycleForDays,
  replacePendingRazorpaySubscription,
  verifyRazorpayCheckoutPayment,
  verifyRazorpaySubscriptionPayment,
} from '../services/payment.razorpay.service';

async function getOwnerRestaurant(
  ownerIdOrReq: string | AuthenticatedRequest,
  preferredRestaurantId?: string
) {
  let ownerId: string;
  let targetId = preferredRestaurantId;

  if (typeof ownerIdOrReq === 'object' && ownerIdOrReq !== null) {
    ownerId = ownerIdOrReq.user!.id;
    targetId =
      targetId ||
      (ownerIdOrReq.headers['x-restaurant-id'] as string) ||
      (ownerIdOrReq.body?.restaurantId as string) ||
      (ownerIdOrReq.query?.restaurantId as string) ||
      (ownerIdOrReq.user as any)?.restaurantId;
  } else {
    ownerId = ownerIdOrReq;
  }

  if (targetId) {
    const preferred = await prisma.restaurant.findFirst({
      where: { id: targetId, ownerId, deletedAt: null },
    });
    if (preferred) return preferred;
  }

  let restaurant = await prisma.restaurant.findFirst({
    where: { ownerId, deletedAt: null },
    orderBy: { createdAt: 'asc' },
  });

  if (!restaurant) {
    restaurant = await prisma.restaurant.findFirst({
      where: { ownerId },
      orderBy: { createdAt: 'asc' },
    });
  }

  if (!restaurant) throw new AppError('Restaurant not found.', 404, 'RESTAURANT_NOT_FOUND');
  return restaurant;
}

// ── Dashboard ─────────────────────────────────────────────────

export async function getDashboard(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    let restaurant = await getOwnerRestaurant(req);

    // Local start of today (00:00:00.000)
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Local start of month (1st of month 00:00:00.000)
    const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);

    // Last 7 days start date
    const sevenDaysAgo = new Date(today);
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);

    const [todayOrders, monthlyOrders, recentOrders, orderStatusBreakdown, pastSevenDaysOrders, reviewStats] = await Promise.all([
      // Today's non-cancelled, non-deleted orders
      prisma.order.findMany({
        where: {
          restaurantId: restaurant.id,
          createdAt: { gte: today },
          status: { not: 'CANCELLED' },
          deletedAt: null,
          NOT: { paymentMethod: 'UPI_INTENT', paymentStatus: 'PENDING' },
        },
        select: { id: true, total: true, createdAt: true, paymentStatus: true },
      }),
      // Monthly non-cancelled, non-deleted orders (aggregated by status for high performance)
      prisma.order.groupBy({
        by: ['paymentStatus'],
        where: {
          restaurantId: restaurant.id,
          createdAt: { gte: startOfMonth },
          status: { not: 'CANCELLED' },
          deletedAt: null,
          NOT: { paymentMethod: 'UPI_INTENT', paymentStatus: 'PENDING' },
        },
        _count: { _all: true },
        _sum: { total: true },
      }),
      // Recent orders list
      prisma.order.findMany({
        where: {
          restaurantId: restaurant.id,
          deletedAt: null,
          NOT: { paymentMethod: 'UPI_INTENT', paymentStatus: 'PENDING' },
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
        include: {
          user: { select: { name: true } },
          items: { include: { menuItem: { select: { name: true } } }, take: 3 },
        },
      }),
      // Order status breakdown for pending order count
      prisma.order.groupBy({
        by: ['status'],
        where: {
          restaurantId: restaurant.id,
          deletedAt: null,
          NOT: { paymentMethod: 'UPI_INTENT', paymentStatus: 'PENDING' },
        },
        _count: { status: true },
      }),
      // Last 7 days orders
      prisma.order.findMany({
        where: {
          restaurantId: restaurant.id,
          createdAt: { gte: sevenDaysAgo },
          status: { not: 'CANCELLED' },
          deletedAt: null,
          NOT: { paymentMethod: 'UPI_INTENT', paymentStatus: 'PENDING' },
        },
        select: { id: true, total: true, createdAt: true, paymentStatus: true },
      }),
      // Reviews stats
      prisma.review.aggregate({
        where: { restaurantId: restaurant.id },
        _avg: { rating: true },
        _count: { rating: true },
      }),
    ]);

    // Calculate today's revenue and count (ONLY PAID orders count toward revenue & average order value)
    const paidTodayOrders = todayOrders.filter((o) => o.paymentStatus === 'PAID');
    const todayRevenue = paidTodayOrders.reduce((sum, o) => sum + Number(o.total || 0), 0);
    const todayOrderCount = todayOrders.length;
    const avgOrderValue = paidTodayOrders.length > 0 ? todayRevenue / paidTodayOrders.length : (todayOrderCount > 0 ? todayRevenue / todayOrderCount : 0);

    // Calculate monthly revenue and count (ONLY PAID orders count toward revenue)
    let monthlyRevenue = 0;
    let monthlyOrderCount = 0;
    for (const group of monthlyOrders) {
      monthlyOrderCount += group._count._all;
      if (group.paymentStatus === 'PAID') {
        monthlyRevenue += Number(group._sum.total || 0);
      }
    }

    // Pending orders count
    const pendingOrders = orderStatusBreakdown.find((s) => s.status === 'PENDING')?._count.status ?? 0;

    // Hourly breakdown for Today (0..23) using local hour (ONLY PAID orders count toward revenue)
    const hourlyMap: Record<number, { revenue: number; orders: number }> = {};
    for (let h = 0; h < 24; h++) {
      hourlyMap[h] = { revenue: 0, orders: 0 };
    }
    for (const order of todayOrders) {
      const h = new Date(order.createdAt).getHours();
      if (order.paymentStatus === 'PAID') {
        hourlyMap[h].revenue += Number(order.total || 0);
      }
      hourlyMap[h].orders += 1;
    }
    const todayHourlyEarnings = Array.from({ length: 24 }, (_, h) => {
      const ampm = h >= 12 ? 'PM' : 'AM';
      const formattedHour = `${h % 12 === 0 ? 12 : h % 12} ${ampm}`;
      return {
        hour: formattedHour,
        rawHour: h,
        revenue: Math.round((hourlyMap[h].revenue + Number.EPSILON) * 100) / 100,
        orders: hourlyMap[h].orders,
      };
    });

    // Today's hourly average earning
    const currentHour = new Date().getHours();
    const activeHours = Math.max(1, currentHour + 1);
    const todayHourlyAverage = todayRevenue > 0 ? todayRevenue / activeHours : 0;

    // Last 7 Days revenue map using local dates (ONLY PAID orders count toward revenue)
    const daysMap = new Map<string, { revenue: number; orders: number }>();
    for (let i = 0; i < 7; i++) {
      const d = new Date(sevenDaysAgo);
      d.setDate(d.getDate() + i);
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const dateStr = `${year}-${month}-${day}`;
      daysMap.set(dateStr, { revenue: 0, orders: 0 });
    }

    for (const order of pastSevenDaysOrders) {
      const d = new Date(order.createdAt);
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const dateStr = `${year}-${month}-${day}`;

      const existing = daysMap.get(dateStr) || { revenue: 0, orders: 0 };
      if (order.paymentStatus === 'PAID') {
        existing.revenue += Number(order.total || 0);
      }
      existing.orders += 1;
      daysMap.set(dateStr, existing);
    }

    const last7DaysRevenue = Array.from(daysMap.entries())
      .map(([date, val]) => ({
        date,
        revenue: Math.round((val.revenue + Number.EPSILON) * 100) / 100,
        orders: val.orders,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    // Check expiry & fetch active subscription for dashboard status
    await checkRestaurantSubscriptionExpiry(restaurant.id).catch(() => { });
    restaurant = await syncRestaurantPlatformWithPlan(restaurant);
    const activeSubscription = await prisma.restaurantSubscription.findFirst({
      where: { restaurantId: restaurant.id, isActive: true },
      include: { plan: true },
      orderBy: { createdAt: 'desc' },
    });

    res.json({
      success: true,
      data: {
        restaurant: {
          id: restaurant.id,
          name: restaurant.name,
          isOpen: restaurant.isOpen,
          isSuspended: restaurant.isSuspended,
          themeColor: restaurant.themeColor,
          platformType: (restaurant as any).platformType || 'RESTAURANT',
          maxLogins: (restaurant as any).maxLogins || 1,
          qrSettings: (restaurant as any).qrSettings || null,
          featureFlags: restaurant.featureFlags || null,
        },
        subscription: activeSubscription
          ? {
            id: activeSubscription.id,
            planName: activeSubscription.plan.name,
            planPrice: activeSubscription.plan.price,
            amount: activeSubscription.amount,
            paymentStatus: activeSubscription.paymentStatus,
            paymentMethod: activeSubscription.paymentMethod,
            startsAt: activeSubscription.startsAt,
            expiresAt: activeSubscription.expiresAt,
            isActive: activeSubscription.isActive,
            daysRemaining: Math.max(0, Math.ceil((new Date(activeSubscription.expiresAt).getTime() - Date.now()) / (1000 * 60 * 60 * 24))),
            planFeatures: activeSubscription.plan.features,
          }
          : null,
        stats: {
          todayRevenue: Math.round((todayRevenue + Number.EPSILON) * 100) / 100,
          todayOrders: todayOrderCount,
          monthlyRevenue: Math.round((monthlyRevenue + Number.EPSILON) * 100) / 100,
          monthlyOrders: monthlyOrderCount,
          todayHourlyAverage: Math.round((todayHourlyAverage + Number.EPSILON) * 100) / 100,
          pendingOrders,
          avgOrderValue: Math.round((avgOrderValue + Number.EPSILON) * 100) / 100,
          avgRating: reviewStats._avg.rating ?? 0,
          totalReviews: reviewStats._count.rating ?? 0,
        },
        recentOrders,
        orderStatusBreakdown,
        last7DaysRevenue,
        todayHourlyEarnings,
      },
    });
  } catch (error) { next(error); }
}

async function syncRestaurantPlatformWithPlan(restaurant: any) {
  try {
    const activeSub = await prisma.restaurantSubscription.findFirst({
      where: {
        restaurantId: restaurant.id,
        isActive: true,
        expiresAt: { gt: new Date() },
      },
      include: { plan: true },
      orderBy: { createdAt: 'desc' },
    });

    if (activeSub?.plan && (activeSub.plan as any).platformType) {
      const planPlatform = (activeSub.plan as any).platformType;
      const currentFlags = (restaurant.featureFlags as Record<string, boolean>) || {};
      let shouldUpdate = false;
      const updateData: any = {};

      if (restaurant.platformType !== planPlatform) {
        updateData.platformType = planPlatform;
        shouldUpdate = true;
      }

      const nextFlags = { ...currentFlags };
      if (planPlatform === 'DUAL') {
        if (nextFlags.roomServiceEnabled !== true || nextFlags.callWaiterEnabled !== true || nextFlags.tableQrEnabled !== true || nextFlags.roomQrEnabled !== true) {
          nextFlags.roomServiceEnabled = true;
          nextFlags.callWaiterEnabled = true;
          nextFlags.tableQrEnabled = true;
          nextFlags.roomQrEnabled = true;
          updateData.featureFlags = nextFlags;
          shouldUpdate = true;
        }
      } else if (planPlatform === 'HOTEL') {
        if (nextFlags.roomServiceEnabled !== true || nextFlags.callWaiterEnabled !== false || nextFlags.tableQrEnabled !== false || nextFlags.roomQrEnabled !== true) {
          nextFlags.roomServiceEnabled = true;
          nextFlags.callWaiterEnabled = false;
          nextFlags.tableQrEnabled = false;
          nextFlags.roomQrEnabled = true;
          updateData.featureFlags = nextFlags;
          shouldUpdate = true;
        }
      } else if (planPlatform === 'RESTAURANT') {
        if (nextFlags.roomServiceEnabled !== false || nextFlags.callWaiterEnabled !== true || nextFlags.tableQrEnabled !== true || nextFlags.roomQrEnabled !== false) {
          nextFlags.roomServiceEnabled = false;
          nextFlags.callWaiterEnabled = true;
          nextFlags.tableQrEnabled = true;
          nextFlags.roomQrEnabled = false;
          updateData.featureFlags = nextFlags;
          shouldUpdate = true;
        }
      }

      if (shouldUpdate) {
        const updated = await prisma.restaurant.update({
          where: { id: restaurant.id },
          data: updateData,
        });
        return updated;
      }
    }
  } catch (err) {
    logger.warn('Failed to sync restaurant platform with plan:', err);
  }
  return restaurant;
}

// ── Restaurant Profile ────────────────────────────────────────

export async function getRestaurant(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const targetRestaurantId = (req.headers['x-restaurant-id'] as string) || (req.query?.restaurantId as string) || (req.user as any)?.restaurantId;
    let restaurant = await getOwnerRestaurant(req);
    const wasSuspendedNow = await checkRestaurantSubscriptionExpiry(restaurant.id);
    if (wasSuspendedNow) {
      const refreshed = await prisma.restaurant.findUnique({ where: { id: restaurant.id } });
      if (refreshed) restaurant = refreshed;
    }
    restaurant = await syncRestaurantPlatformWithPlan(restaurant);
    if (restaurant && restaurant.operatingHours) {
      try {
        restaurant.operatingHours = sortOperatingHours(restaurant.operatingHours);
      } catch (err) {
        logger.warn('Failed to sort operating hours:', err);
      }
    }
    if (restaurant && !restaurant.paymentUpiId) {
      const upiAcc = await prisma.restaurantUpiAccount.findUnique({
        where: { restaurantId: restaurant.id },
      });
      if (upiAcc && isValidUpiId(upiAcc.upiId)) {
        const clean = upiAcc.upiId.toLowerCase().trim();
        await prisma.restaurant.update({
          where: { id: restaurant.id },
          data: { paymentUpiId: clean, upiEnabled: true, paymentEnabled: true },
        }).catch(() => null);
        restaurant.paymentUpiId = clean;
        restaurant.upiEnabled = true;
        restaurant.paymentEnabled = true;
      }
    }
    if (restaurant && restaurant.paymentUpiId && !restaurant.upiEnabled) {
      await prisma.restaurant.update({
        where: { id: restaurant.id },
        data: { upiEnabled: true, paymentEnabled: true },
      }).catch(() => null);
      restaurant.upiEnabled = true;
      restaurant.paymentEnabled = true;
    }
    if (restaurant) {
      const onboarding = await prisma.merchantOnboardingRecord.findFirst({
        where: { restaurantId: restaurant.id },
        select: { gstin: true, legalBusinessName: true },
        orderBy: { createdAt: 'desc' },
      });
      if (onboarding?.gstin) {
        (restaurant as any).gstin = onboarding.gstin;
      } else if ((restaurant.customFields as any)?.gstin) {
        (restaurant as any).gstin = (restaurant.customFields as any).gstin;
      }
      if (onboarding?.legalBusinessName) {
        (restaurant as any).legalBusinessName = onboarding.legalBusinessName;
      }
      (restaurant as any).fssaiNumber = (restaurant.customFields as any)?.fssaiNumber || (restaurant.customFields as any)?.fssai || null;
    }
    res.json({ success: true, data: { restaurant } });
  } catch (error) { next(error); }
}

export async function updateRestaurant(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const targetRestaurantId = (req.headers['x-restaurant-id'] as string) || req.body?.restaurantId || (req.query?.restaurantId as string) || (req.user as any)?.restaurantId;
    const restaurant = await getOwnerRestaurant(req);
    const rawBody = { ...req.body } as Record<string, any>;

    const allowedKeys = [
      'name', 'slug', 'description', 'cuisineType', 'logo', 'banner',
      'address', 'city', 'state', 'country', 'pincode', 'phone', 'operatingHours',
      'deliveryRadius', 'minOrderValue', 'isOpen', 'hasDelivery',
      'themeColor', 'menuTemplate', 'customFields', 'paymentEnabled',
      'upiEnabled', 'merchantName', 'paymentProvider', 'paymentQrCode',
      'paymentUpiId', 'paymentPhone', 'bankName', 'bankAccountNumber',
      'bankIfsc', 'bankAccountHolder', 'qrSettings', 'sessionManagementMode',
    ];

    const body: Record<string, any> = {};
    for (const key of allowedKeys) {
      if (key in rawBody && rawBody[key] !== undefined) {
        body[key] = rawBody[key];
      }
    }

    if (body.operatingHours) {
      body.operatingHours = sortOperatingHours(body.operatingHours);
    }

    if (body.slug && typeof body.slug === 'string') {
      const sanitizedSlug = body.slug
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9-]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');

      if (!sanitizedSlug) {
        throw new AppError('Invalid URL slug format. Use letters, numbers, and hyphens.', 400, 'INVALID_SLUG');
      }

      if (sanitizedSlug !== restaurant.slug) {
        const existing = await prisma.restaurant.findUnique({
          where: { slug: sanitizedSlug },
        });

        if (existing && existing.id !== restaurant.id) {
          throw new AppError('This URL slug is already taken by another restaurant. Please choose a unique URL slug.', 400, 'SLUG_TAKEN');
        }
        body.slug = sanitizedSlug;
      }
    }

    if (body.paymentUpiId && typeof body.paymentUpiId === 'string') {
      const cleanUpi = body.paymentUpiId.trim().toLowerCase();
      if (isValidUpiId(cleanUpi)) {
        body.paymentUpiId = cleanUpi;
        body.upiEnabled = true;
        body.paymentEnabled = true;
      }
    }

    const updated = await prisma.restaurant.update({
      where: { id: restaurant.id },
      data: body,
    });

    if (body.paymentUpiId && typeof body.paymentUpiId === 'string' && isValidUpiId(body.paymentUpiId)) {
      const cleanUpi = body.paymentUpiId.trim().toLowerCase();
      await prisma.restaurantUpiAccount.upsert({
        where: { restaurantId: restaurant.id },
        create: {
          restaurantId: restaurant.id,
          upiId: cleanUpi,
          accountType: 'MERCHANT',
          businessName: body.merchantName || updated.merchantName || updated.name,
          providerId: 'DIRECT_UPI',
          verificationStatus: 'VERIFIED',
          merchantEligibilityStatus: 'MERCHANT_APPROVED',
          verifiedAt: new Date(),
          approvedAt: new Date(),
        },
        update: {
          upiId: cleanUpi,
          businessName: body.merchantName || updated.merchantName || updated.name,
          verificationStatus: 'VERIFIED',
          merchantEligibilityStatus: 'MERCHANT_APPROVED',
        },
      }).catch((e) => logger.warn('[updateRestaurant] Failed to sync upiAccount:', e));

      await prisma.restaurantPaymentAccount.upsert({
        where: { restaurantId: restaurant.id },
        create: {
          restaurantId: restaurant.id,
          upiVpa: cleanUpi,
          payeeName: body.merchantName || updated.merchantName || updated.name,
          businessName: body.merchantName || updated.merchantName || updated.name,
          accountType: 'MERCHANT',
          vpaStatus: 'VALID',
          merchantStatus: 'ACTIVE',
          providerId: 'DIRECT_UPI',
          providerMerchantId: `DIRECT-${cleanUpi.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 16)}`,
          mcc: '5812',
          settlementStatus: 'APPROVED',
          verificationMode: 'DIRECT_VPA_WITHOUT_AUTOMATIC_PROVIDER_VERIFICATION',
          paymentEnabled: true,
          verifiedAt: new Date(),
          metadata: { mode: 'DIRECT_VPA_WITHOUT_AUTOMATIC_PROVIDER_VERIFICATION' },
        },
        update: {
          upiVpa: cleanUpi,
          payeeName: body.merchantName || updated.merchantName || updated.name,
          businessName: body.merchantName || updated.merchantName || updated.name,
          vpaStatus: 'VALID',
          merchantStatus: 'ACTIVE',
          settlementStatus: 'APPROVED',
          verificationMode: 'DIRECT_VPA_WITHOUT_AUTOMATIC_PROVIDER_VERIFICATION',
          paymentEnabled: true,
          verifiedAt: new Date(),
        },
      }).catch((e) => logger.warn('[updateRestaurant] Failed to sync paymentAccount:', e));
    }

    if (updated.operatingHours) {
      updated.operatingHours = sortOperatingHours(updated.operatingHours);
    }

    await cacheDelPattern(`menu:${restaurant.slug}*`);
    if (updated.slug !== restaurant.slug) {
      await cacheDelPattern(`menu:${updated.slug}*`);
    }

    res.json({ success: true, data: { restaurant: updated }, message: 'Restaurant settings updated' });
  } catch (error) { next(error); }
}

export async function toggleRestaurant(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const { isOpen } = req.body as { isOpen: boolean };
    const updated = await prisma.restaurant.update({
      where: { id: restaurant.id },
      data: { isOpen },
    });
    await cacheDelPattern(`menu:${restaurant.slug}*`);
    res.json({
      success: true,
      data: { isOpen: updated.isOpen },
      message: `Restaurant is now ${updated.isOpen ? 'OPEN' : 'CLOSED'}`,
    });
  } catch (error) { next(error); }
}

export async function toggleQrService(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const { enabled } = req.body as { enabled?: boolean };
    const currentSettings = ((restaurant as any).qrSettings as Record<string, any>) || {};
    const nextEnabled = typeof enabled === 'boolean' ? enabled : currentSettings.enabled === false ? true : false;

    const updatedSettings = {
      ...currentSettings,
      enabled: nextEnabled,
    };

    const updated = await prisma.restaurant.update({
      where: { id: restaurant.id },
      data: { qrSettings: updatedSettings },
    });

    await cacheDelPattern(`menu:${restaurant.slug}*`);
    await cacheDelPattern(`menu:${restaurant.slug.toLowerCase()}*`);

    // Emit real-time notification ONLY to clients connected to this specific restaurant room
    try {
      const io = getSocketServer();
      io?.to(`restaurant:${restaurant.id}`).emit('restaurant:qr_service_toggled', {
        enabled: nextEnabled,
        restaurantId: restaurant.id,
        restaurantSlug: restaurant.slug,
        message: 'Currently maintenance is going on kindly order normally!',
      });
    } catch (e) {
      logger.warn('Failed to emit qr_service_toggled socket:', e);
    }

    res.json({
      success: true,
      data: {
        qrEnabled: nextEnabled,
        qrSettings: updated.qrSettings,
      },
      message: `QR Ordering service is now ${nextEnabled ? 'ONLINE / ACTIVE' : 'SHUT / IN MAINTENANCE'}`,
    });
  } catch (error) { next(error); }
}

export async function toggleKotMode(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const { enabled } = req.body as { enabled?: boolean };
    const currentFlags = (restaurant.featureFlags as Record<string, any>) || {};
    const currentlyOn = currentFlags.kotEnabled !== false && currentFlags.kotMode !== 'DISABLED';
    const nextOn = typeof enabled === 'boolean' ? enabled : !currentlyOn;

    const nextFlags = {
      ...currentFlags,
      kotMode: nextOn ? 'PRINT_KOT' : 'DISABLED',
      kotEnabled: nextOn,
    };

    const updated = await prisma.restaurant.update({
      where: { id: restaurant.id },
      data: { featureFlags: nextFlags },
    });

    await cacheDelPattern(`menu:${restaurant.slug}*`);
    await cacheDelPattern(`menu:${restaurant.slug.toLowerCase()}*`);

    try {
      const io = getSocketServer();
      io?.to(`restaurant:${restaurant.id}`).emit('restaurant:kot_mode_toggled', {
        kotMode: nextFlags.kotMode,
        kotEnabled: nextOn,
        restaurantId: restaurant.id,
      });
    } catch (e) {
      logger.warn('Failed to emit kot_mode_toggled socket:', e);
    }

    res.json({
      success: true,
      data: {
        kotMode: nextFlags.kotMode,
        kotEnabled: nextOn,
        featureFlags: nextFlags,
      },
      message: `KOT is now ${nextOn ? 'ON' : 'OFF'}`,
    });
  } catch (error) { next(error); }
}

export async function uploadLogo(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    if (!req.file) throw new AppError('No image file provided.', 400, 'NO_FILE');
    const url = await uploadRestaurantLogo(req.file.buffer, restaurant.slug);
    await prisma.restaurant.update({ where: { id: restaurant.id }, data: { logo: url } });
    await cacheDelPattern(`menu:${restaurant.slug}*`);
    res.json({ success: true, data: { logo: url }, message: 'Logo uploaded' });
  } catch (error) { next(error); }
}

export async function uploadBanner(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    if (!req.file) throw new AppError('No image file provided.', 400, 'NO_FILE');
    const url = await uploadRestaurantBanner(req.file.buffer, restaurant.slug);
    await prisma.restaurant.update({ where: { id: restaurant.id }, data: { banner: url } });
    await cacheDelPattern(`menu:${restaurant.slug}*`);
    res.json({ success: true, data: { banner: url }, message: 'Banner uploaded' });
  } catch (error) { next(error); }
}

export async function uploadPaymentQr(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    if (!req.file) throw new AppError('No image file provided.', 400, 'NO_FILE');
    const url = await uploadRestaurantPaymentQr(req.file.buffer, restaurant.slug);
    await prisma.restaurant.update({ where: { id: restaurant.id }, data: { paymentQrCode: url } });
    await cacheDelPattern(`menu:${restaurant.slug}*`);
    res.json({ success: true, data: { paymentQrCode: url }, message: 'Payment QR uploaded' });
  } catch (error) { next(error); }
}

// ── Menu Categories ────────────────────────────────────────────

export async function getCategories(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const categories = await prisma.menuCategory.findMany({
      where: { restaurantId: restaurant.id },
      orderBy: { sortOrder: 'asc' },
      include: {
        parent: { select: { id: true, name: true } },
        subcategories: { orderBy: { sortOrder: 'asc' }, include: { _count: { select: { items: true } } } },
        _count: { select: { items: true } },
      },
    });
    res.json({ success: true, data: { categories } });
  } catch (error) { next(error); }
}

export async function createCategory(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const { name, parentId, sortOrder } = req.body as { name: string; parentId?: string | null; sortOrder?: number };
    const category = await prisma.menuCategory.create({
      data: { name, parentId: parentId || null, restaurantId: restaurant.id, sortOrder: sortOrder ?? 0 },
      include: { parent: true },
    });
    await cacheDelPattern(`menu:${restaurant.slug}*`);
    res.status(201).json({ success: true, data: { category }, message: 'Category created' });
  } catch (error) { next(error); }
}

export async function updateCategory(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;
    const existing = await prisma.menuCategory.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!existing) throw new AppError('Category not found.', 404, 'CATEGORY_NOT_FOUND');
    const { name, parentId, sortOrder } = req.body as { name?: string; parentId?: string | null; sortOrder?: number };
    const category = await prisma.menuCategory.update({
      where: { id },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(parentId !== undefined ? { parentId: parentId || null } : {}),
        ...(sortOrder !== undefined ? { sortOrder } : {}),
      },
      include: { parent: true },
    });
    await cacheDelPattern(`menu:${restaurant.slug}*`);
    res.json({ success: true, data: { category }, message: 'Category updated' });
  } catch (error) { next(error); }
}

export async function deleteCategory(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;
    const existing = await prisma.menuCategory.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!existing) throw new AppError('Category not found.', 404, 'CATEGORY_NOT_FOUND');
    await prisma.menuCategory.delete({ where: { id } });
    await cacheDelPattern(`menu:${restaurant.slug}*`);
    res.json({ success: true, data: null, message: 'Category deleted' });
  } catch (error) { next(error); }
}

export async function reorderCategories(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const { order } = req.body as { order: Array<{ id: string; sortOrder: number }> };
    if (!Array.isArray(order)) {
      throw new AppError('Order array is required', 400);
    }
    await Promise.all(
      order.map((item) =>
        prisma.menuCategory.updateMany({
          where: { id: item.id, restaurantId: restaurant.id },
          data: { sortOrder: Number(item.sortOrder) || 0 },
        })
      )
    );
    await cacheDelPattern(`menu:${restaurant.slug}*`);
    res.json({ success: true, data: null, message: 'Categories reordered' });
  } catch (error) { next(error); }
}

// ── Menu Items ─────────────────────────────────────────────────

export async function getMenuItems(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const items = await prisma.menuItem.findMany({
      where: { restaurantId: restaurant.id, deletedAt: null },
      include: { category: true, variants: true, addOns: true },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: { items } });
  } catch (error) { next(error); }
}

export async function createMenuItem(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const body = req.body as {
      name: string; description?: string; price: string; categoryId: string;
      isVeg?: string; isVegan?: string; isAvailable?: string; badges?: string;
      variants?: string; addOns?: string;
    };

    let imageUrl: string | undefined;
    if (req.file) {
      imageUrl = await uploadMenuItemImage(req.file.buffer, restaurant.slug, body.name);
    }

    const variants = body.variants ? (JSON.parse(body.variants) as Array<{ name: string; price: number }>) : [];
    const addOns = body.addOns ? (JSON.parse(body.addOns) as Array<{ name: string; price: number }>) : [];
    const badges = body.badges ? (JSON.parse(body.badges) as string[]) : [];

    const item = await prisma.menuItem.create({
      data: {
        name: body.name,
        description: body.description,
        price: parseFloat(body.price),
        categoryId: body.categoryId,
        restaurantId: restaurant.id,
        image: imageUrl,
        isVeg: body.isVeg !== 'false',
        isVegan: body.isVegan === 'true',
        isAvailable: body.isAvailable !== 'false',
        badges: badges as Array<'POPULAR' | 'TRENDING' | 'BEST_SELLER' | 'NEW'>,
        variants: {
          create: variants.map((v) => ({ name: v.name, price: Number(v.price) })),
        },
        addOns: {
          create: addOns.map((a) => ({ name: a.name, price: Number(a.price) })),
        },
      },
      include: { variants: true, addOns: true, category: true },
    });

    await cacheDelPattern(`menu:${restaurant.slug}*`);
    res.status(201).json({ success: true, data: { item }, message: 'Menu item created' });
  } catch (error) { next(error); }
}

export async function updateMenuItem(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;
    const existing = await prisma.menuItem.findFirst({ where: { id, restaurantId: restaurant.id, deletedAt: null } });
    if (!existing) throw new AppError('Menu item not found.', 404, 'ITEM_NOT_FOUND');

    const body = req.body as {
      name?: string; description?: string; price?: string; categoryId?: string;
      isVeg?: string; isVegan?: string; isAvailable?: string; badges?: string;
      variants?: string; addOns?: string;
    };

    let imageUrl: string | undefined;
    if (req.file) {
      imageUrl = await uploadMenuItemImage(req.file.buffer, restaurant.slug, body.name ?? existing.name);
    }

    const updateData: Record<string, unknown> = {};
    if (body.name) updateData.name = body.name;
    if (body.description !== undefined) updateData.description = body.description;
    if (body.price) updateData.price = parseFloat(body.price);
    if (body.categoryId) updateData.categoryId = body.categoryId;
    if (imageUrl) updateData.image = imageUrl;
    if (body.isVeg !== undefined) updateData.isVeg = body.isVeg !== 'false';
    if (body.isVegan !== undefined) updateData.isVegan = body.isVegan === 'true';
    if (body.isAvailable !== undefined) updateData.isAvailable = body.isAvailable !== 'false';
    if (body.badges) updateData.badges = JSON.parse(body.badges) as string[];

    // Handle variants update
    if (body.variants !== undefined) {
      const newVariants = JSON.parse(body.variants) as Array<{ name: string; price: number }>;
      await prisma.itemVariant.deleteMany({ where: { menuItemId: id } });
      if (newVariants.length > 0) {
        await prisma.itemVariant.createMany({
          data: newVariants.map((v) => ({ menuItemId: id, name: v.name, price: Number(v.price) })),
        });
      }
    }

    // Handle add-ons update
    if (body.addOns !== undefined) {
      const newAddOns = JSON.parse(body.addOns) as Array<{ name: string; price: number }>;
      await prisma.itemAddOn.deleteMany({ where: { menuItemId: id } });
      if (newAddOns.length > 0) {
        await prisma.itemAddOn.createMany({
          data: newAddOns.map((a) => ({ menuItemId: id, name: a.name, price: Number(a.price) })),
        });
      }
    }

    const item = await prisma.menuItem.update({
      where: { id },
      data: updateData,
      include: { variants: true, addOns: true, category: true },
    });

    await cacheDelPattern(`menu:${restaurant.slug}*`);
    res.json({ success: true, data: { item }, message: 'Menu item updated' });
  } catch (error) { next(error); }
}

export async function uploadAndParseMenu(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    if (!req.file) throw new AppError('No menu file provided.', 400, 'NO_FILE');

    const mimeType = req.file.mimetype;
    const fileName = req.file.originalname;
    const buffer = req.file.buffer;

    let previewUrl: string;
    if (mimeType.startsWith('image/')) {
      previewUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
    } else if (mimeType === 'application/pdf') {
      previewUrl = `data:application/pdf;base64,${buffer.toString('base64')}`;
    } else {
      previewUrl = `data:text/plain;base64,${buffer.toString('base64')}`;
    }

    const parsed = await parseMenuDocumentAI(buffer, mimeType, fileName);

    res.json({
      success: true,
      data: {
        previewUrl,
        parsed,
      },
      message: 'Menu document uploaded and parsed successfully',
    });
  } catch (error) { next(error); }
}

export async function batchImportMenu(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const { categories, items } = req.body as {
      categories: Array<{ name: string; parentName?: string }>;
      items: Array<{
        name: string;
        description?: string;
        price: number;
        categoryName: string;
        parentCategoryName?: string;
        isVeg?: boolean;
        isVegan?: boolean;
        variants?: Array<{ name: string; price: number }>;
        addOns?: Array<{ name: string; price: number }>;
      }>;
    };

    if (!items || !Array.isArray(items)) {
      throw new AppError('Invalid items list', 400, 'INVALID_ITEMS');
    }

    const categoryMap = new Map<string, string>();

    // Process top-level categories first
    if (categories && Array.isArray(categories)) {
      for (const cat of categories.filter((c) => !c.parentName)) {
        let existing = await prisma.menuCategory.findFirst({
          where: { restaurantId: restaurant.id, name: cat.name, parentId: null },
        });
        if (!existing) {
          existing = await prisma.menuCategory.create({
            data: { name: cat.name, restaurantId: restaurant.id },
          });
        }
        categoryMap.set(cat.name, existing.id);
      }

      // Process subcategories
      for (const cat of categories.filter((c) => c.parentName)) {
        const parentId = categoryMap.get(cat.parentName!) || null;
        let existing = await prisma.menuCategory.findFirst({
          where: { restaurantId: restaurant.id, name: cat.name, parentId },
        });
        if (!existing) {
          existing = await prisma.menuCategory.create({
            data: { name: cat.name, restaurantId: restaurant.id, parentId },
          });
        }
        categoryMap.set(cat.name, existing.id);
      }
    }

    // Process items
    let importedCount = 0;
    for (const itemData of items) {
      let catId = categoryMap.get(itemData.categoryName);
      if (!catId) {
        let parentId: string | null = null;
        if (itemData.parentCategoryName) {
          let parentCat = categoryMap.get(itemData.parentCategoryName);
          if (!parentCat) {
            const p = await prisma.menuCategory.create({
              data: { name: itemData.parentCategoryName, restaurantId: restaurant.id },
            });
            parentCat = p.id;
            categoryMap.set(itemData.parentCategoryName, p.id);
          }
          parentId = parentCat;
        }
        const createdCat = await prisma.menuCategory.create({
          data: { name: itemData.categoryName, parentId, restaurantId: restaurant.id },
        });
        catId = createdCat.id;
        categoryMap.set(itemData.categoryName, catId);
      }

      await prisma.menuItem.create({
        data: {
          name: itemData.name,
          description: itemData.description || null,
          price: Number(itemData.price) || 0,
          categoryId: catId,
          restaurantId: restaurant.id,
          isVeg: itemData.isVeg !== false,
          isVegan: itemData.isVegan === true,
          variants: {
            create: (itemData.variants || []).map((v) => ({ name: v.name, price: Number(v.price) })),
          },
          addOns: {
            create: (itemData.addOns || []).map((a) => ({ name: a.name, price: Number(a.price) })),
          },
        },
      });
      importedCount++;
    }

    await cacheDelPattern(`menu:${restaurant.slug}*`);

    res.status(201).json({
      success: true,
      data: { importedCount },
      message: `Successfully imported ${importedCount} items into your menu!`,
    });
  } catch (error) { next(error); }
}

export async function deleteMenuItem(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;
    const existing = await prisma.menuItem.findFirst({ where: { id, restaurantId: restaurant.id, deletedAt: null } });
    if (!existing) throw new AppError('Menu item not found.', 404, 'ITEM_NOT_FOUND');
    await prisma.menuItem.update({ where: { id }, data: { deletedAt: new Date() } });
    await cacheDelPattern(`menu:${restaurant.slug}*`);
    res.json({ success: true, data: null, message: 'Menu item deleted' });
  } catch (error) { next(error); }
}

export async function toggleMenuItemAvailability(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;
    const existing = await prisma.menuItem.findFirst({ where: { id, restaurantId: restaurant.id, deletedAt: null } });
    if (!existing) throw new AppError('Menu item not found.', 404, 'ITEM_NOT_FOUND');
    const updated = await prisma.menuItem.update({ where: { id }, data: { isAvailable: !existing.isAvailable } });
    await cacheDelPattern(`menu:${restaurant.slug}*`);
    res.json({ success: true, data: { isAvailable: updated.isAvailable } });
  } catch (error) { next(error); }
}

// ── Coupons ────────────────────────────────────────────────────

export async function getCoupons(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const coupons = await prisma.coupon.findMany({
      where: { restaurantId: restaurant.id },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: { coupons } });
  } catch (error) { next(error); }
}

export async function createCoupon(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const coupon = await prisma.coupon.create({
      data: { ...req.body as any, restaurantId: restaurant.id },
    });
    emitCouponsUpdated(restaurant.id, { action: 'CREATED', coupon, restaurantSlug: restaurant.slug });
    res.status(201).json({ success: true, data: { coupon }, message: 'Coupon created' });
  } catch (error) { next(error); }
}

export async function updateCoupon(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;
    const existing = await prisma.coupon.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!existing) throw new AppError('Coupon not found.', 404, 'COUPON_NOT_FOUND');
    const coupon = await prisma.coupon.update({ where: { id }, data: req.body as Record<string, unknown> });
    emitCouponsUpdated(restaurant.id, { action: 'UPDATED', coupon, restaurantSlug: restaurant.slug });
    res.json({ success: true, data: { coupon }, message: 'Coupon updated' });
  } catch (error) { next(error); }
}

export async function deleteCoupon(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;
    const existing = await prisma.coupon.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!existing) throw new AppError('Coupon not found.', 404, 'COUPON_NOT_FOUND');
    await prisma.coupon.delete({ where: { id } });
    emitCouponsUpdated(restaurant.id, { action: 'DELETED', id, restaurantSlug: restaurant.slug });
    res.json({ success: true, data: null, message: 'Coupon deleted' });
  } catch (error) { next(error); }
}

export async function toggleCoupon(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;
    const existing = await prisma.coupon.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!existing) throw new AppError('Coupon not found.', 404, 'COUPON_NOT_FOUND');
    const updated = await prisma.coupon.update({ where: { id }, data: { isActive: !existing.isActive } });
    emitCouponsUpdated(restaurant.id, { action: 'TOGGLED', coupon: updated, restaurantSlug: restaurant.slug });
    res.json({ success: true, data: { isActive: updated.isActive } });
  } catch (error) { next(error); }
}

// ── Orders ─────────────────────────────────────────────────────

export async function getOrders(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const { status, page = '1', limit = '20', search } = req.query as {
      status?: string; page?: string; limit?: string; search?: string;
    };

    const skip = (parseInt(page, 10) - 1) * parseInt(limit, 10);

    const where: Record<string, unknown> = {
      restaurantId: restaurant.id,
      deletedAt: null,
      NOT: {
        paymentMethod: 'UPI_INTENT',
        paymentStatus: 'PENDING',
      },
      ...(status && status !== 'ALL' && (
        status === 'PENDING'
          ? {
              OR: [
                { status: 'PENDING' },
                { addOnStatus: 'PENDING' },
              ],
            }
          : { status }
      )),
      ...(search && {
        OR: [
          { id: { contains: search, mode: 'insensitive' } },
          { guestName: { contains: search, mode: 'insensitive' } },
          { guestPhone: { contains: search } },
        ],
      }),
    };

    const [orders, total, onboarding, paymentAggregates] = await Promise.all([
      prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: parseInt(limit, 10),
        include: {
          user: { select: { name: true, phone: true, email: true } },
          items: { include: { menuItem: { select: { name: true } } } },
          address: true,
          paymentSplits: true,
        },
      }),
      prisma.order.count({ where }),
      prisma.merchantOnboardingRecord.findFirst({
        where: { restaurantId: restaurant.id },
        select: { gstin: true, legalBusinessName: true },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.order.findMany({
        where: {
          restaurantId: restaurant.id,
          deletedAt: null,
          status: { not: 'CANCELLED' },
        },
        select: {
          total: true,
          paymentStatus: true,
          paymentMethod: true,
          counterPaymentMethod: true,
        },
      }),
    ]);

    let totalPaid = 0;
    let cashTotal = 0;
    let cashCount = 0;
    let upiTotal = 0;
    let upiCount = 0;
    let cardTotal = 0;
    let cardCount = 0;
    let onlineTotal = 0;
    let onlineCount = 0;
    let pendingTotal = 0;
    let pendingCount = 0;

    for (const o of paymentAggregates) {
      const tot = Number(o.total || 0);
      if (o.paymentStatus === 'PAID') {
        totalPaid += tot;
        const cMethod = (o.counterPaymentMethod || '').toUpperCase();
        const pMethod = (o.paymentMethod || '').toUpperCase();

        if (cMethod === 'UPI' || cMethod === 'COUNTER_UPI' || pMethod === 'UPI_INTENT') {
          upiTotal += tot;
          upiCount++;
        } else if (cMethod === 'CARD') {
          cardTotal += tot;
          cardCount++;
        } else if (pMethod === 'RAZORPAY') {
          onlineTotal += tot;
          onlineCount++;
        } else {
          cashTotal += tot;
          cashCount++;
        }
      } else {
        pendingTotal += tot;
        pendingCount++;
      }
    }

    const paymentSummary = {
      totalPaid,
      paidCount: cashCount + upiCount + cardCount + onlineCount,
      cash: { total: cashTotal, count: cashCount },
      upi: { total: upiTotal, count: upiCount },
      card: { total: cardTotal, count: cardCount },
      online: { total: onlineTotal, count: onlineCount },
      pending: { total: pendingTotal, count: pendingCount },
    };

    const gstin = onboarding?.gstin || (restaurant.customFields as any)?.gstin || null;

    res.json({
      success: true,
      data: {
        orders,
        restaurant: {
          id: restaurant.id,
          name: restaurant.name,
          legalBusinessName: onboarding?.legalBusinessName || restaurant.merchantName || restaurant.name,
          address: restaurant.address,
          city: restaurant.city,
          state: restaurant.state,
          pincode: restaurant.pincode,
          phone: restaurant.phone,
          gstin,
          fssaiNumber: (restaurant.customFields as any)?.fssaiNumber || (restaurant.customFields as any)?.fssai || null,
          featureFlags: restaurant.featureFlags,
        },
        paymentSummary,
      },
      pagination: {
        total,
        page: parseInt(page, 10),
        limit: parseInt(limit, 10),
        totalPages: Math.ceil(total / parseInt(limit, 10)),
      },
    });
  } catch (error) { next(error); }
}

export async function getOrderDetail(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;

    const order = await prisma.order.findFirst({
      where: { id, restaurantId: restaurant.id, deletedAt: null },
      include: {
        user: { select: { name: true, email: true, phone: true } },
        items: { include: { menuItem: true, variant: true } },
        address: true,
        payment: true,
        coupon: true,
      },
    });

    if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
    res.json({ success: true, data: { order } });
  } catch (error) { next(error); }
}

export async function updateOrderStatus(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;
    const { status, addOnStatus, reason } = req.body as { status?: string; addOnStatus?: string; reason?: string };

    const order = await prisma.order.findFirst({
      where: { id, restaurantId: restaurant.id, deletedAt: null },
      include: { user: true },
    });

    if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');

    // Idempotency check: if status is already in the requested state and addOnStatus is unchanged,
    // avoid double billing, batch mutation, or sending duplicate notifications to the customer
    const isStatusIdentical = status === undefined || status === order.status;
    const isAddOnStatusIdentical = addOnStatus === undefined || addOnStatus === order.addOnStatus;

    if (isStatusIdentical && isAddOnStatusIdentical) {
      // Re-broadcast status and alert dismissal so all owner devices dismiss any open popups
      emitOrderStatusUpdate(id, restaurant.id, {
        orderId: id,
        status: order.status,
        addOnStatus: order.addOnStatus,
        lastAddOnAt: order.lastAddOnAt,
        updatedAt: order.updatedAt.toISOString(),
      });

      res.json({
        success: true,
        data: { order },
        message: 'Order status was already updated',
        alreadyProcessed: true,
      });
      return;
    }

    const statusDateFields: Record<string, string> = {
      CONFIRMED: 'confirmedAt',
      PREPARING: 'preparingAt',
      BAKING: 'bakingAt',
      READY: 'readyAt',
      ON_THE_WAY: 'onTheWayAt',
      DELIVERED: 'deliveredAt',
      CANCELLED: 'cancelledAt',
    };

    if (status === 'CANCELLED' && order.status !== 'CANCELLED') {
      // 1. Refund redeemed loyalty points
      const redeemedTx = await prisma.loyaltyTransaction.findFirst({
        where: { orderId: id, type: 'REDEEMED' },
      });
      if (redeemedTx && order.userId) {
        await prisma.$transaction(async (tx) => {
          await tx.user.update({
            where: { id: order.userId! },
            data: { loyaltyPoints: { increment: redeemedTx.points } },
          });
          await tx.loyaltyTransaction.create({
            data: {
              userId: order.userId!,
              orderId: id,
              points: redeemedTx.points,
              type: 'EARNED',
            },
          });
        });
      }

      // 2. Deduct earned loyalty points
      const earnedTx = await prisma.loyaltyTransaction.findFirst({
        where: { orderId: id, type: 'EARNED', points: { gt: 0 } },
      });
      if (earnedTx && order.userId) {
        await prisma.$transaction(async (tx) => {
          await tx.user.update({
            where: { id: order.userId! },
            data: { loyaltyPoints: { decrement: earnedTx.points } },
          });
          await tx.loyaltyTransaction.create({
            data: {
              userId: order.userId!,
              orderId: id,
              points: earnedTx.points,
              type: 'REDEEMED',
            },
          });
        });
      }

      // 3. Refund wallet balance
      const walletDebit = await prisma.walletTransaction.findFirst({
        where: { orderId: id, type: 'DEBIT' },
      });
      if (walletDebit && order.userId) {
        await prisma.$transaction(async (tx) => {
          await tx.user.update({
            where: { id: order.userId! },
            data: { walletBalance: { increment: walletDebit.amount } },
          });
          await tx.walletTransaction.create({
            data: {
              userId: order.userId!,
              orderId: id,
              amount: walletDebit.amount,
              type: 'CREDIT',
              reference: `Refund for Cancelled Order #${order.id.slice(-8).toUpperCase()}`,
            },
          });
        });
      }

      // 4. Emit the updated user points to the frontend socket in real-time
      if (order.userId) {
        const updatedUser = await prisma.user.findUnique({
          where: { id: order.userId },
          select: { loyaltyPoints: true },
        });
        if (updatedUser) {
          emitUserLoyaltyUpdate(order.userId, updatedUser.loyaltyPoints);
        }
      }
    }

    const updateData: Record<string, any> = {};
    if (status) {
      updateData.status = status;
      const dateField = statusDateFields[status];
      if (dateField) {
        updateData[dateField] = new Date();
      }
      if (status === 'CANCELLED' && order.addOnStatus) {
        updateData.addOnStatus = 'CANCELLED';
      } else if (status === 'DELIVERED') {
        updateData.addOnStatus = null;
      } else if (status === 'READY') {
        if (order.addOnStatus) updateData.addOnStatus = 'READY';
      } else if (status === 'PREPARING' || status === 'BAKING') {
        if (order.addOnStatus) updateData.addOnStatus = 'PREPARING';
      }
    }

    if (addOnStatus !== undefined) {
      updateData.addOnStatus = addOnStatus;
    }

    const updatedOrder = await prisma.order.update({
      where: { id },
      data: updateData,
    });

    // Emit real-time update via Socket.io
    emitOrderStatusUpdate(id, restaurant.id, {
      orderId: id,
      status: updatedOrder.status,
      addOnStatus: updatedOrder.addOnStatus,
      lastAddOnAt: updatedOrder.lastAddOnAt,
      updatedAt: updatedOrder.updatedAt.toISOString(),
      reason,
    });

    // Synchronize linked TableSession and OrderBatch
    if (updatedOrder.tableSessionId) {
      let batchStatus: any = undefined;
      const now = new Date();
      const batchTimestampUpdates: Record<string, any> = {};

      if (status === 'CONFIRMED') {
        batchStatus = 'ACCEPTED';
        batchTimestampUpdates.acceptedAt = now;
      } else if (status === 'PREPARING' || status === 'BAKING') {
        batchStatus = 'PREPARING';
        batchTimestampUpdates.preparingAt = now;
      } else if (status === 'READY') {
        batchStatus = 'READY';
        batchTimestampUpdates.readyAt = now;
      } else if (status === 'DELIVERED') {
        batchStatus = 'SERVED';
        batchTimestampUpdates.servedAt = now;
      } else if (status === 'CANCELLED') {
        batchStatus = 'CANCELLED';
      }

      if (batchStatus) {
        await prisma.orderBatch.updateMany({
          where: {
            OR: [
              { orderId: updatedOrder.id },
              { sessionId: updatedOrder.tableSessionId, batchNumber: updatedOrder.batchNumber || 1 },
            ],
          },
          data: {
            status: batchStatus,
            ...batchTimestampUpdates,
          },
        });
      }

      // If counter accepts a pending order, include it in the active TableSession running total
      if (status === 'CONFIRMED' && order.status === 'PENDING') {
        await prisma.tableSession.update({
          where: { id: updatedOrder.tableSessionId },
          data: {
            totalAmount: { increment: updatedOrder.total },
            paymentStatus: 'PENDING',
          },
        });
      } else if (status === 'CANCELLED' && order.status !== 'CANCELLED' && (order.status === 'CONFIRMED' || order.status === 'DELIVERED')) {
        // If counter rejects/cancels an order that was previously counted in bill, decrement it
        await prisma.tableSession.update({
          where: { id: updatedOrder.tableSessionId },
          data: {
            totalAmount: { decrement: updatedOrder.total },
          },
        });
      }

      // Handle Add-on acceptance or rejection
      if (addOnStatus === 'CONFIRMED' && order.addOnStatus === 'PENDING') {
        const pendingBatch = await prisma.orderBatch.findFirst({
          where: { sessionId: updatedOrder.tableSessionId, status: 'SUBMITTED' },
          orderBy: { batchNumber: 'desc' },
        });

        const addonItems = await prisma.orderItem.findMany({
          where: { orderId: updatedOrder.id, isAddon: true },
        });
        const addonSubtotal = addonItems.reduce((sum, item) => sum + (item.subtotal || 0), 0);
        const addonTax = addonSubtotal * 0.05;
        const addOnIncrement = pendingBatch?.total || (addonSubtotal + addonTax);

        await prisma.tableSession.update({
          where: { id: updatedOrder.tableSessionId },
          data: {
            totalAmount: { increment: addOnIncrement },
            paymentStatus: 'PENDING',
          },
        });

        if (pendingBatch) {
          await prisma.orderBatch.update({
            where: { id: pendingBatch.id },
            data: { status: 'ACCEPTED', acceptedAt: now },
          });
        }
      } else if (addOnStatus === 'CANCELLED' && order.addOnStatus === 'PENDING') {
        await prisma.orderBatch.updateMany({
          where: { sessionId: updatedOrder.tableSessionId, status: 'SUBMITTED' },
          data: { status: 'CANCELLED' },
        });

        const addonItems = await prisma.orderItem.findMany({
          where: { orderId: updatedOrder.id, isAddon: true },
        });
        const addonSubtotal = addonItems.reduce((sum, item) => sum + (item.subtotal || 0), 0);
        const addonTax = addonSubtotal * 0.05;
        const addonTotal = addonSubtotal + addonTax;

        await prisma.orderItem.deleteMany({
          where: { orderId: updatedOrder.id, isAddon: true },
        });

        await prisma.order.update({
          where: { id: updatedOrder.id },
          data: {
            subtotal: { decrement: addonSubtotal },
            gstAmount: { decrement: addonTax },
            total: { decrement: addonTotal },
            addOnStatus: 'CANCELLED',
          },
        });
      }

      if (updatedOrder.tableNumber) {
        emitTableSessionUpdate(restaurant.id, updatedOrder.tableNumber, {
          sessionId: updatedOrder.tableSessionId,
          orderId: updatedOrder.id,
          orderStatus: updatedOrder.status,
          batchStatus,
          paymentStatus: updatedOrder.paymentStatus,
          event: 'ORDER_STATUS_SYNCED',
        });
      }
    }

    // Notify customer on status update
    if (status && order.userId) {
      const statusMessages: Record<string, string> = {
        CONFIRMED: 'Order Accepted! Your order has been accepted and sent to the kitchen.',
        PREPARING: 'Order Accepted! Your order is being prepared in the kitchen.',
        BAKING: 'Order Accepted! Your food is cooking in the kitchen.',
        READY: 'Your food is ready to serve! 🍽️',
        ON_THE_WAY: 'Your order is on the way! 🚴',
        DELIVERED: 'Your order has been served. Enjoy your meal! 🎉',
        CANCELLED: `Order Not Accepted. ${reason ?? 'The restaurant could not accept your order. Please place a new order or contact staff.'}`,
      };

      await prisma.notification.create({
        data: {
          userId: order.userId,
          restaurantId: restaurant.id,
          type: 'ORDER_STATUS',
          title: `Order ${status}`,
          message: statusMessages[status] ?? `Order status updated to ${status}`,
        },
      });

      emitNotification(order.userId, {
        type: 'ORDER_STATUS',
        title: `Order ${status}`,
        message: statusMessages[status],
        orderId: id,
      });
    }

    // Notify customer on add-on status update
    if (addOnStatus && order.userId) {
      const addOnMessages: Record<string, string> = {
        CONFIRMED: 'Add-on Accepted! Your additional items have been accepted and sent to the kitchen.',
        PREPARING: 'Your add-on items are being prepared in the kitchen.',
        READY: 'Your add-on items are ready to serve! 🍽️',
        DELIVERED: 'Your add-on items have been served! ✅',
        CANCELLED: 'Add-on Not Accepted. The restaurant could not accept your additional items.',
      };

      const msg = addOnMessages[addOnStatus] ?? `Add-on status updated to ${addOnStatus}`;

      await prisma.notification.create({
        data: {
          userId: order.userId,
          restaurantId: restaurant.id,
          type: 'ORDER_STATUS',
          title: `Add-ons ${addOnStatus}`,
          message: msg,
        },
      });

      emitNotification(order.userId, {
        type: 'ORDER_STATUS',
        title: `Add-ons ${addOnStatus}`,
        message: msg,
        orderId: id,
      });
    }

    const finalOrder = await prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            menuItem: true,
            variant: true,
          },
        },
        restaurant: true,
        user: true,
      },
    });

    res.json({
      success: true,
      data: { order: finalOrder || updatedOrder },
      message: `Order status updated to ${status}`,
    });
  } catch (error) { next(error); }
}

// ── Confirm Cash Payment (Pay at Counter / Waiter) ─────────────────────────

export async function confirmPayment(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;

    const order = await prisma.order.findFirst({
      where: { id, restaurantId: restaurant.id, deletedAt: null },
    });

    if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
    const rawInstrument = (req.body?.instrument || req.body?.paymentMethod || 'CASH').toUpperCase();
    const instrument = rawInstrument === 'CARD' ? 'CARD' : rawInstrument.includes('UPI') ? 'UPI' : 'CASH';
    const now = new Date();

    // Synchronize TableSession if order is associated with a table session
    const targetSessionId = order.tableSessionId;
    let tableSession = targetSessionId
      ? await prisma.tableSession.findUnique({
          where: { id: targetSessionId },
          include: {
            orders: { where: { deletedAt: null } },
            restaurant: { select: { id: true, sessionManagementMode: true } },
          },
        })
      : null;

    if (!tableSession && order.tableNumber) {
      const bareNum = order.tableNumber.trim().replace(/^Table\s*/i, '').trim();
      const tableVariants = Array.from(new Set([normalizeTableNumber(order.tableNumber), order.tableNumber.trim(), bareNum, `Table ${bareNum}`]));
      tableSession = await prisma.tableSession.findFirst({
        where: {
          restaurantId: restaurant.id,
          tableNumber: { in: tableVariants },
          status: 'ACTIVE',
        },
        include: {
          orders: { where: { deletedAt: null } },
          restaurant: { select: { id: true, sessionManagementMode: true } },
        },
      });
    }

    // Determine all active orders for this table session so companion orders are settled together
    let allSessionOrders = tableSession && tableSession.status === 'ACTIVE'
      ? tableSession.orders.filter((o) => o.status !== 'CANCELLED')
      : [order];

    if (!allSessionOrders.some((o) => o.id === order.id)) {
      allSessionOrders.push(order);
    }

    const ordersToSettle = allSessionOrders.filter((o) => o.paymentStatus !== 'PAID');

    if (ordersToSettle.length === 0) {
      if (req.body?.instrument || req.body?.paymentMethod) {
        await prisma.order.updateMany({
          where: { id: { in: allSessionOrders.map((o) => o.id) } },
          data: {
            counterPaymentMethod: instrument,
            paymentConfirmedBy: req.user?.email || req.user?.name || 'Owner',
            paymentConfirmedAt: now,
          },
        });
        for (const ord of allSessionOrders) {
          emitOrderStatusUpdate(ord.id, restaurant.id, {
            orderId: ord.id,
            paymentStatus: 'PAID',
            counterPaymentMethod: instrument,
            isPaymentEvent: true,
            updatedAt: now.toISOString(),
          });
        }
        res.json({ success: true, message: `Payment mode updated to ${instrument}` });
        return;
      }
      throw new AppError('Payment is already marked as paid.', 400, 'ALREADY_PAID');
    }

    const loyaltySetting = await prisma.systemSetting.findUnique({
      where: { key: 'loyalty_settings' },
    });
    const loyaltyVal = (loyaltySetting?.value as Record<string, any>) ?? {};
    const loyaltyEnabled = loyaltyVal.enabled !== false;
    const pointsPerSpendRupees = Number(loyaltyVal.pointsPerSpendRupees) || 10;

    const settleOrderIds = ordersToSettle.map((o) => o.id);

    await prisma.$transaction(async (tx) => {
      await tx.order.updateMany({
        where: { id: { in: settleOrderIds } },
        data: {
          paymentStatus: 'PAID',
          counterPaymentMethod: instrument,
          paymentConfirmedBy: req.user?.email || req.user?.name || 'Owner',
          paymentConfirmedAt: now,
        },
      });

      await tx.payment.updateMany({
        where: { orderId: { in: settleOrderIds } },
        data: {
          status: 'PAID',
          paidAt: now,
          providerTxnId: `OFFLINE_${instrument}_${Date.now()}`,
        },
      });

      for (const ord of ordersToSettle) {
        await tx.paymentAuditLog.create({
          data: {
            orderId: ord.id,
            actorType: 'EMPLOYEE',
            actorId: req.user!.id,
            actorName: req.user?.email || 'Restaurant Staff',
            action: 'CASH_CONFIRMED',
            details: {
              instrument,
              amount: ord.total,
              confirmedAt: now.toISOString(),
            },
          },
        });

        const pointsEarned = loyaltyEnabled && ord.userId ? Math.floor(Number(ord.total) / pointsPerSpendRupees) : 0;
        if (ord.userId && pointsEarned > 0) {
          await tx.user.update({
            where: { id: ord.userId },
            data: { loyaltyPoints: { increment: pointsEarned } },
          });

          await tx.loyaltyTransaction.create({
            data: {
              userId: ord.userId,
              orderId: ord.id,
              points: pointsEarned,
              type: 'EARNED',
            },
          });
        }
      }
    });

    for (const ord of ordersToSettle) {
      if (ord.userId) {
        const pointsEarned = loyaltyEnabled ? Math.floor(Number(ord.total) / pointsPerSpendRupees) : 0;
        if (pointsEarned > 0) {
          const updatedUser = await prisma.user.findUnique({
            where: { id: ord.userId },
            select: { loyaltyPoints: true },
          });
          if (updatedUser) {
            emitUserLoyaltyUpdate(ord.userId, updatedUser.loyaltyPoints);
          }
        }

        await prisma.notification.create({
          data: {
            userId: ord.userId,
            restaurantId: restaurant.id,
            type: 'PAYMENT_RECEIPT',
            title: '✅ Payment Confirmed!',
            message: `Your payment of ₹${Number(ord.total).toFixed(2)} via ${instrument} has been confirmed. Enjoy your meal!`,
          },
        }).catch(() => {});

        emitNotification(ord.userId, {
          type: 'PAYMENT_RECEIPT',
          title: '✅ Payment Confirmed!',
          message: `Your payment of ₹${Number(ord.total).toFixed(2)} via ${instrument} has been confirmed!`,
          orderId: ord.id,
        });
      }

      // Emit real-time socket update to EVERY customer's device in this table session
      emitOrderStatusUpdate(ord.id, restaurant.id, {
        orderId: ord.id,
        paymentStatus: 'PAID',
        counterPaymentMethod: instrument,
        isPaymentEvent: true,
        updatedAt: now.toISOString(),
      });
    }

    if (tableSession && tableSession.status === 'ACTIVE') {
      const totalAmount = allSessionOrders.reduce((sum, o) => sum + (o.total || 0), 0);
      const effectiveMode = tableSession.restaurant?.sessionManagementMode || restaurant.sessionManagementMode || tableSession.sessionManagementModeSnapshot || 'MANUAL';

      if (effectiveMode === 'AUTO') {
        // Mode A: AUTO SESSION RESET
        // Fast automatic table release as soon as payment is confirmed
        await prisma.tableSession.update({
          where: { id: tableSession.id },
          data: {
            status: 'COMPLETED',
            completedAt: now,
            closedAt: now,
            closedBy: req.user?.id || 'AUTO_SESSION_RESET',
            closureReason: 'Auto Session Reset: All orders settled upon counter payment confirmation',
            paymentStatus: 'PAID',
            paidAmount: totalAmount,
          },
        });

        await prisma.sessionDeviceAccess.updateMany({
          where: { sessionId: tableSession.id, revokedAt: null },
          data: { revokedAt: now },
        });

        emitTableSessionUpdate(restaurant.id, tableSession.tableNumber, {
          sessionId: tableSession.id,
          event: 'SESSION_COMPLETED',
          status: 'COMPLETED',
          tableNumber: tableSession.tableNumber,
          isAvailable: true,
          isOccupied: false,
          totalAmount,
          paidAmount: totalAmount,
        });
      } else {
        await prisma.tableSession.update({
          where: { id: tableSession.id },
          data: {
            paymentStatus: 'PAID',
            paidAmount: totalAmount,
          },
        });

        emitTableSessionUpdate(restaurant.id, tableSession.tableNumber, {
          sessionId: tableSession.id,
          event: 'PAYMENT_UPDATED',
          status: tableSession.status,
          tableNumber: tableSession.tableNumber,
          paymentStatus: 'PAID',
          totalAmount,
          paidAmount: totalAmount,
        });
      }
    }

    res.json({
      success: true,
      message: ordersToSettle.length > 1
        ? `Payment of ₹${ordersToSettle.reduce((sum, o) => sum + Number(o.total || 0), 0)} confirmed for ${ordersToSettle.length} table orders via ${instrument}`
        : `Payment of ₹${order.total} confirmed via ${instrument}`,
      settledOrdersCount: ordersToSettle.length,
    });
  } catch (error) { next(error); }
}

export async function rejectPayment(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;

    const order = await prisma.order.findFirst({
      where: { id, restaurantId: restaurant.id, deletedAt: null },
    });

    if (!order) throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
    if (order.paymentStatus === 'PAID') {
      throw new AppError('Payment is already marked as paid.', 400, 'ALREADY_PAID');
    }

    await prisma.order.update({
      where: { id },
      data: { paymentStatus: 'FAILED' },
    });

    // Emit real-time socket event to the customer on this order's tracking page
    emitPaymentNotReceived(id, Number(order.total));
    emitOrderStatusUpdate(id, restaurant.id, {
      orderId: id,
      paymentStatus: 'FAILED',
      updatedAt: new Date().toISOString(),
    });

    // Also send an in-app notification if there's a userId
    if (order.userId) {
      await prisma.notification.create({
        data: {
          userId: order.userId,
          restaurantId: restaurant.id,
          type: 'SYSTEM',
          title: '⚠️ Payment Not Received',
          message: `Your payment of ₹${Number(order.total).toFixed(2)} for order #${id.slice(-8).toUpperCase()} was not received. Please complete payment to process your order, or it may be cancelled.`,
        },
      });
      emitNotification(order.userId, {
        type: 'SYSTEM',
        title: '⚠️ Payment Not Received',
        message: `Your payment of ₹${Number(order.total).toFixed(2)} for order #${id.slice(-8).toUpperCase()} was not received.`,
        createdAt: new Date().toISOString(),
      });
    }

    res.json({ success: true, message: 'Payment rejection notification sent to customer.' });
  } catch (error) { next(error); }
}



export async function getAnalytics(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const { period = '7d' } = req.query as { period?: string };

    const numDays = period === '30d' ? 30 : 7;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const startDate = new Date(today);
    startDate.setDate(startDate.getDate() - (numDays - 1));

    const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);

    const [periodOrders, topItems, reviewStats, todayOrders, monthlyOrders] = await Promise.all([
      // Period non-cancelled, non-deleted orders
      prisma.order.findMany({
        where: {
          restaurantId: restaurant.id,
          createdAt: { gte: startDate },
          status: { not: 'CANCELLED' },
          deletedAt: null,
          NOT: { paymentMethod: 'UPI_INTENT', paymentStatus: 'PENDING' },
        },
        select: { id: true, total: true, createdAt: true, paymentStatus: true },
      }),
      // Top selling items in period (ONLY from confirmed PAID orders)
      prisma.orderItem.groupBy({
        by: ['menuItemId'],
        where: {
          order: {
            restaurantId: restaurant.id,
            createdAt: { gte: startDate },
            status: { not: 'CANCELLED' },
            paymentStatus: 'PAID',
            deletedAt: null,
          },
        },
        _sum: { quantity: true, subtotal: true },
        orderBy: { _sum: { subtotal: 'desc' } },
        take: 5,
      }),
      // Review stats
      prisma.review.aggregate({
        where: { restaurantId: restaurant.id },
        _avg: { rating: true },
        _count: { rating: true },
      }),
      // Today orders
      prisma.order.findMany({
        where: {
          restaurantId: restaurant.id,
          createdAt: { gte: today },
          status: { not: 'CANCELLED' },
          deletedAt: null,
          NOT: { paymentMethod: 'UPI_INTENT', paymentStatus: 'PENDING' },
        },
        select: { id: true, total: true, createdAt: true, paymentStatus: true },
      }),
      // Monthly orders (aggregated by status for high performance)
      prisma.order.groupBy({
        by: ['paymentStatus'],
        where: {
          restaurantId: restaurant.id,
          createdAt: { gte: startOfMonth },
          status: { not: 'CANCELLED' },
          deletedAt: null,
          NOT: { paymentMethod: 'UPI_INTENT', paymentStatus: 'PENDING' },
        },
        _count: { _all: true },
        _sum: { total: true },
      }),
    ]);

    // Build day map for revenueData (ONLY PAID orders count toward revenue)
    const daysMap = new Map<string, { revenue: number; orders: number }>();
    for (let i = 0; i < numDays; i++) {
      const d = new Date(startDate);
      d.setDate(d.getDate() + i);
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const dateStr = `${year}-${month}-${day}`;
      daysMap.set(dateStr, { revenue: 0, orders: 0 });
    }

    for (const order of periodOrders) {
      const d = new Date(order.createdAt);
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const dateStr = `${year}-${month}-${day}`;

      const existing = daysMap.get(dateStr) || { revenue: 0, orders: 0 };
      if (order.paymentStatus === 'PAID') {
        existing.revenue += Number(order.total || 0);
      }
      existing.orders += 1;
      daysMap.set(dateStr, existing);
    }

    const revenueData = Array.from(daysMap.entries())
      .map(([date, val]) => ({
        date,
        revenue: Math.round((val.revenue + Number.EPSILON) * 100) / 100,
        orders: val.orders,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    // Top items formatting
    const topItemIds = topItems.map((t) => t.menuItemId);
    const topItemsWithNames = await prisma.menuItem.findMany({
      where: { id: { in: topItemIds } },
      select: { id: true, name: true },
    });

    const topItemsFormatted = topItems.map((t) => ({
      name: topItemsWithNames.find((i) => i.id === t.menuItemId)?.name ?? 'Unknown',
      quantity: t._sum.quantity ?? 0,
      revenue: Math.round(((t._sum.subtotal ?? 0) + Number.EPSILON) * 100) / 100,
    }));

    // Hourly breakdown for Today (ONLY PAID orders count toward revenue)
    const hourlyMap: Record<number, { revenue: number; orders: number }> = {};
    for (let h = 0; h < 24; h++) {
      hourlyMap[h] = { revenue: 0, orders: 0 };
    }
    for (const order of todayOrders) {
      const h = new Date(order.createdAt).getHours();
      if (order.paymentStatus === 'PAID') {
        hourlyMap[h].revenue += Number(order.total || 0);
      }
      hourlyMap[h].orders += 1;
    }
    const todayHourlyEarnings = Array.from({ length: 24 }, (_, h) => {
      const ampm = h >= 12 ? 'PM' : 'AM';
      const formattedHour = `${h % 12 === 0 ? 12 : h % 12} ${ampm}`;
      return {
        hour: formattedHour,
        rawHour: h,
        revenue: Math.round((hourlyMap[h].revenue + Number.EPSILON) * 100) / 100,
        orders: hourlyMap[h].orders,
      };
    });

    const paidTodayOrders = todayOrders.filter((o) => o.paymentStatus === 'PAID');
    let monthlyRevenueVal = 0;
    let monthlyOrderCount = 0;
    for (const group of monthlyOrders) {
      monthlyOrderCount += group._count._all;
      if (group.paymentStatus === 'PAID') {
        monthlyRevenueVal += Number(group._sum.total || 0);
      }
    }

    const todayRevenueVal = paidTodayOrders.reduce((sum, o) => sum + Number(o.total || 0), 0);

    const currentHour = new Date().getHours();
    const activeHours = Math.max(1, currentHour + 1);
    const todayHourlyAverage = todayRevenueVal > 0 ? todayRevenueVal / activeHours : 0;

    res.json({
      success: true,
      data: {
        revenueData,
        topItems: topItemsFormatted,
        reviewStats: {
          avgRating: reviewStats._avg.rating ?? 0,
          totalReviews: reviewStats._count.rating ?? 0,
        },
        summaryStats: {
          todayRevenue: Math.round((todayRevenueVal + Number.EPSILON) * 100) / 100,
          todayOrders: todayOrders.length,
          monthlyRevenue: Math.round((monthlyRevenueVal + Number.EPSILON) * 100) / 100,
          monthlyOrders: monthlyOrderCount,
          todayHourlyAverage: Math.round((todayHourlyAverage + Number.EPSILON) * 100) / 100,
        },
        todayHourlyEarnings,
      },
    });
  } catch (error) { next(error); }
}

export async function seedDemoMenu(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);

    const sampleCategories = [
      {
        name: 'Starters',
        sortOrder: 0,
        items: [
          { name: 'Paneer Tikka', description: 'Soft paneer cubes marinated in spiced yogurt and grilled to perfection in tandoor.', price: 240, isVeg: true, badges: ['POPULAR', 'BEST_SELLER'], image: 'https://images.unsplash.com/photo-1567188040759-fb8a883dc6d8?q=80&w=800&auto=format&fit=crop' },
          { name: 'Crispy Corn', description: 'Crunchy sweet corn kernels tossed with Indian spices, fresh lime and coriander.', price: 180, isVeg: true, badges: ['TRENDING'], image: 'https://images.unsplash.com/photo-1551782450-a2132b4ba21d?q=80&w=800&auto=format&fit=crop' },
          { name: 'Chicken 65', description: 'Spicy, deep-fried chicken bites tossed with curry leaves and green chilies.', price: 280, isVeg: false, badges: ['POPULAR'], image: 'https://images.unsplash.com/photo-1626777552726-4a6b54c97e46?q=80&w=800&auto=format&fit=crop' },
          { name: 'Tandoori Chicken', description: 'Whole chicken marinated in mustard oil, lemon juice & spices, roasted over charcoal.', price: 320, isVeg: false, badges: ['BEST_SELLER'], image: 'https://images.unsplash.com/photo-1599487488170-d11ec9c172f0?q=80&w=800&auto=format&fit=crop' },
          { name: 'Veg Spring Rolls', description: 'Crispy golden rolls stuffed with shredded vegetables & glass noodles.', price: 190, isVeg: true, badges: ['NEW'], image: 'https://images.unsplash.com/photo-1544025162-d76694265947?q=80&w=800&auto=format&fit=crop' },
          { name: 'Hara Bhara Kebab', description: 'Pan-fried spinach, green peas and potato patties infused with aromatic herbs.', price: 210, isVeg: true, badges: ['POPULAR'], image: 'https://images.unsplash.com/photo-1601050690597-df0568f70950?q=80&w=800&auto=format&fit=crop' },
        ],
      },
      {
        name: 'Main Course',
        sortOrder: 1,
        items: [
          { name: 'Butter Chicken', description: 'Tender chicken pieces cooked in a rich, creamy tomato butter gravy.', price: 350, isVeg: false, badges: ['BEST_SELLER'], image: 'https://images.unsplash.com/photo-1588166524941-3bf61a9c41db?q=80&w=800&auto=format&fit=crop' },
          { name: 'Dal Makhani', description: 'Slow-cooked black lentils simmered overnight with butter and fresh cream.', price: 260, isVeg: true, badges: ['POPULAR'], image: 'https://images.unsplash.com/photo-1546833999-b9f581a1996d?q=80&w=800&auto=format&fit=crop' },
          { name: 'Paneer Butter Masala', description: 'Cottage cheese cubes cooked in an aromatic, spiced tomato cream sauce.', price: 320, isVeg: true, badges: ['NEW'], image: 'https://images.unsplash.com/photo-1631452180519-c014fe946bc7?q=80&w=800&auto=format&fit=crop' },
          { name: 'Kadai Paneer', description: 'Fresh paneer tossed with capsicum, onion, and coarse Indian spices in a wok.', price: 310, isVeg: true, badges: ['TRENDING'], image: 'https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?q=80&w=800&auto=format&fit=crop' },
          { name: 'Mutton Rogan Josh', description: 'Authentic Kashmiri style tender lamb curry slow cooked with saffron and spices.', price: 440, isVeg: false, badges: ['BEST_SELLER'], image: 'https://images.unsplash.com/photo-1545247181-516773cae754?q=80&w=800&auto=format&fit=crop' },
          { name: 'Malai Kofta', description: 'Melt-in-mouth cottage cheese and cashew dumplings in a rich white cashew curry.', price: 290, isVeg: true, badges: ['POPULAR'], image: 'https://images.unsplash.com/photo-1589301760014-d929f3979dbc?q=80&w=800&auto=format&fit=crop' },
        ],
      },
      {
        name: 'Breads & Rice',
        sortOrder: 2,
        items: [
          { name: 'Butter Naan', description: 'Soft, fluffy tandoori flatbread brushed with fresh butter.', price: 50, isVeg: true, badges: [], image: 'https://images.unsplash.com/photo-1626074353765-517a681e40be?q=80&w=800&auto=format&fit=crop' },
          { name: 'Garlic Naan', description: 'Leavened Indian flatbread topped with minced garlic and herbs.', price: 65, isVeg: true, badges: ['POPULAR'], image: 'https://images.unsplash.com/photo-1601050690597-df0568f70950?q=80&w=800&auto=format&fit=crop' },
          { name: 'Hyderabadi Chicken Biryani', description: 'Fragrant basmati rice layered with marinated chicken and aromatic spices.', price: 340, isVeg: false, badges: ['BEST_SELLER'], image: 'https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?q=80&w=800&auto=format&fit=crop' },
          { name: 'Veg Dum Biryani', description: 'Slow cooked aromatic rice layered with farm fresh vegetables, saffron and mint.', price: 260, isVeg: true, badges: ['POPULAR'], image: 'https://images.unsplash.com/photo-1633945274405-b6c8069047b0?q=80&w=800&auto=format&fit=crop' },
          { name: 'Jeera Rice', description: 'Aromatic long-grain basmati rice tempered with cumin seeds and ghee.', price: 150, isVeg: true, badges: [], image: 'https://images.unsplash.com/photo-1596797038530-2c107229654b?q=80&w=800&auto=format&fit=crop' },
        ],
      },
      {
        name: 'Desserts',
        sortOrder: 3,
        items: [
          { name: 'Gulab Jamun', description: 'Warm milk-solid dumplings soaked in cardamom sugar syrup.', price: 120, isVeg: true, badges: ['BEST_SELLER'], image: 'https://images.unsplash.com/photo-1601050690597-df0568f70950?q=80&w=800&auto=format&fit=crop' },
          { name: 'Rasmalai', description: 'Soft flattened paneer discs soaked in chilled saffron flavored sweet milk.', price: 140, isVeg: true, badges: ['POPULAR'], image: 'https://images.unsplash.com/photo-1551024709-8f23befc6f87?q=80&w=800&auto=format&fit=crop' },
          { name: 'Matka Kulfi', description: 'Traditional thick Indian ice cream infused with pistachios & cardamom.', price: 100, isVeg: true, badges: ['TRENDING'], image: 'https://images.unsplash.com/photo-1570197788417-0e82375c9371?q=80&w=800&auto=format&fit=crop' },
        ],
      },
      {
        name: 'Beverages',
        sortOrder: 4,
        items: [
          { name: 'Mango Lassi', description: 'Creamy yogurt drink blended with sweet Alphonso mangoes.', price: 110, isVeg: true, badges: ['POPULAR'], image: 'https://images.unsplash.com/photo-1546173159-315724a31696?q=80&w=800&auto=format&fit=crop' },
          { name: 'Fresh Lime Soda', description: 'Refreshing sparkling soda infused with freshly squeezed lime and mint.', price: 80, isVeg: true, badges: [], image: 'https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?q=80&w=800&auto=format&fit=crop' },
          { name: 'Masala Chai', description: 'Aromatic Indian tea brewed with whole spices, milk and ginger.', price: 40, isVeg: true, badges: [], image: 'https://images.unsplash.com/photo-1576092768241-dec231879fc3?q=80&w=800&auto=format&fit=crop' },
        ],
      },
    ];

    for (const cat of sampleCategories) {
      let existingCat = await prisma.menuCategory.findFirst({
        where: { restaurantId: restaurant.id, name: cat.name },
      });

      if (!existingCat) {
        existingCat = await prisma.menuCategory.create({
          data: { name: cat.name, restaurantId: restaurant.id, sortOrder: cat.sortOrder },
        });
      }

      for (const item of cat.items) {
        const itemExists = await prisma.menuItem.findFirst({
          where: { restaurantId: restaurant.id, name: item.name, deletedAt: null },
        });

        if (!itemExists) {
          await prisma.menuItem.create({
            data: {
              name: item.name,
              description: item.description,
              price: item.price,
              categoryId: existingCat.id,
              restaurantId: restaurant.id,
              isVeg: item.isVeg,
              isAvailable: true,
              badges: item.badges as any,
              image: item.image,
            },
          });
        } else {
          // Force update image so no items remain without food image
          await prisma.menuItem.update({
            where: { id: itemExists.id },
            data: { image: item.image },
          });
        }
      }
    }

    await cacheDelPattern(`menu:${restaurant.slug}*`);
    res.json({ success: true, message: 'Sample demo menu loaded successfully!' });
  } catch (error) {
    next(error);
  }
}

export async function signTable(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const table = req.query.table as string;
    if (!table) {
      throw new AppError('Table number is required.', 400, 'BAD_REQUEST');
    }
    const signature = generateTableSignature(restaurant.id, table);
    res.json({ success: true, data: { signature } });
  } catch (error) {
    next(error);
  }
}

// ── Get Restaurant Reviews ──────────────────────────────────────────

export async function getRestaurantReviews(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);

    const reviews = await prisma.review.findMany({
      where: { restaurantId: restaurant.id },
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { name: true, email: true } },
        order: { select: { id: true, guestName: true, total: true } },
      },
    });

    const aggregate = await prisma.review.aggregate({
      where: { restaurantId: restaurant.id },
      _avg: { rating: true },
      _count: { rating: true },
    });

    const breakdown = await prisma.review.groupBy({
      by: ['rating'],
      where: { restaurantId: restaurant.id },
      _count: { rating: true },
    });

    const starBreakdown = {
      1: breakdown.find((b) => b.rating === 1)?._count.rating ?? 0,
      2: breakdown.find((b) => b.rating === 2)?._count.rating ?? 0,
      3: breakdown.find((b) => b.rating === 3)?._count.rating ?? 0,
      4: breakdown.find((b) => b.rating === 4)?._count.rating ?? 0,
      5: breakdown.find((b) => b.rating === 5)?._count.rating ?? 0,
    };

    res.json({
      success: true,
      data: {
        reviews,
        stats: {
          avgRating: aggregate._avg.rating ?? 0,
          totalReviews: aggregate._count.rating ?? 0,
          starBreakdown,
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

// ── Kitchen Staff Management ─────────────────────────────────────

export async function createKitchenStaff(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const flags = (restaurant.featureFlags as Record<string, any>) || {};
    const disabledTabs = Array.isArray(restaurant.disabledTabs) ? (restaurant.disabledTabs as string[]) : [];
    if (flags.kotMode === 'PRINT_KOT' || flags.kitchenDisplayEnabled === false || disabledTabs.includes('kitchen-staff')) {
      throw new AppError('Kitchen staff accounts and digital KDS are disabled while Simple Physical Print KOT mode is active.', 403, 'KDS_DISABLED');
    }

    const { name, email, password } = req.body as { name?: string; email?: string; password?: string };

    if (!name || !email || !password) {
      throw new AppError('Name, email, and password are required.', 400, 'MISSING_FIELDS');
    }

    const cleanEmail = email.toLowerCase().trim();

    const existingUser = await prisma.user.findFirst({ where: { email: cleanEmail } });
    if (existingUser) {
      throw new AppError('User with this email already exists.', 400, 'USER_EXISTS');
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const kitchenUser = await prisma.user.create({
      data: {
        name: name.trim(),
        email: cleanEmail,
        passwordHash,
        role: 'KITCHEN',
        isVerified: true,
        kitchenRestaurantId: restaurant.id,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        kitchenRestaurantId: true,
        createdAt: true,
      },
    });

    sendKitchenStaffWelcomeEmail(cleanEmail, name.trim(), restaurant.name, password).catch((err) => {
      logger.error(`Failed to send welcome email to kitchen staff ${cleanEmail}:`, err);
    });

    res.status(201).json({
      success: true,
      message: 'Kitchen staff account created successfully.',
      data: { staff: kitchenUser },
    });
  } catch (error) {
    next(error);
  }
}

export async function getKitchenStaff(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const flags = (restaurant.featureFlags as Record<string, any>) || {};
    const disabledTabs = Array.isArray(restaurant.disabledTabs) ? (restaurant.disabledTabs as string[]) : [];
    const isPrintKot = flags.kotMode === 'PRINT_KOT' || flags.kitchenDisplayEnabled === false || disabledTabs.includes('kitchen-staff');

    const staff = await prisma.user.findMany({
      where: {
        kitchenRestaurantId: restaurant.id,
        role: 'KITCHEN',
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({
      success: true,
      data: {
        staff,
        kotMode: flags.kotMode || 'PRINT_KOT',
        isPrintKot,
        kitchenDisplayEnabled: flags.kitchenDisplayEnabled !== false,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function deleteKitchenStaff(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;

    const staffUser = await prisma.user.findFirst({
      where: { id, kitchenRestaurantId: restaurant.id, role: 'KITCHEN', deletedAt: null },
    });

    if (!staffUser) {
      throw new AppError('Kitchen staff member not found.', 404, 'STAFF_NOT_FOUND');
    }

    await prisma.user.update({
      where: { id },
      data: { deletedAt: new Date() },
    });

    res.json({
      success: true,
      message: 'Kitchen staff account deleted successfully.',
    });
  } catch (error) {
    next(error);
  }
}

export async function deleteOwnerOrder(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const id = req.params.id as string;

    const order = await prisma.order.findFirst({
      where: { id, restaurantId: restaurant.id, deletedAt: null },
    });
    if (!order) {
      throw new AppError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }

    await prisma.order.update({
      where: { id },
      data: { deletedAt: new Date() },
    });

    emitOrderDeleted(id, restaurant.id);

    res.json({
      success: true,
      message: 'Order deleted successfully.',
    });
  } catch (error) {
    next(error);
  }
}

export async function clearOwnerOrderHistory(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const { status } = req.query as { status?: string };

    const validStatuses = ['PENDING', 'CONFIRMED', 'PREPARING', 'BAKING', 'READY', 'ON_THE_WAY', 'DELIVERED', 'CANCELLED'];

    const whereClause: any = { restaurantId: restaurant.id, deletedAt: null };
    if (status && status !== 'ALL' && validStatuses.includes(status)) {
      whereClause.status = status;
    }

    const result = await prisma.order.updateMany({
      where: whereClause,
      data: { deletedAt: new Date() },
    });

    emitOrderDeleted('ALL', restaurant.id);

    res.json({
      success: true,
      data: { count: result.count },
      message: `${result.count} order history records cleared successfully.`,
    });
  } catch (error) {
    next(error);
  }
}

// ── Owner Subscription Management ──────────────────────────────

const SUBSCRIPTION_DURATIONS = [30, 180, 365] as const;
const LEGACY_SUBSCRIPTION_DURATIONS = [30, 90, 180, 365] as const;

function getOwnerSubscriptionPricing(
  plan: { name: string; price: number },
  durationInDays: unknown,
  customQuotas?: Record<string, unknown>
): { days: number; totalPrice: number; customQuotas: Record<string, number | boolean> | null } {
  const days = Number(durationInDays);
  if (!SUBSCRIPTION_DURATIONS.includes(days as (typeof SUBSCRIPTION_DURATIONS)[number])) {
    throw new AppError('Subscription duration is invalid.', 400, 'INVALID_SUBSCRIPTION_DURATION');
  }

  if (!Number.isFinite(plan.price) || plan.price < 0) {
    throw new AppError('Subscription plan price is invalid.', 500, 'INVALID_PLAN_PRICE');
  }

  let monthlyPrice = plan.price;
  let normalizedQuotas: Record<string, number | boolean> | null = null;
  if (plan.name.toLowerCase().includes('enterprise')) {
    const tables = Number(customQuotas?.tables);
    const maxOrders = Number(customQuotas?.maxOrders);
    const dedicatedManager = customQuotas?.dedicatedManager;
    const orderPrices: Record<number, number> = {
      2500: 0,
      5000: 299,
      10000: 599,
      25000: 1199,
      [-1]: 1999,
    };

    if (
      !Number.isInteger(tables) ||
      tables < 10 ||
      tables > 250 ||
      tables % 5 !== 0 ||
      !Object.prototype.hasOwnProperty.call(orderPrices, maxOrders) ||
      typeof dedicatedManager !== 'boolean'
    ) {
      throw new AppError('Enterprise subscription options are invalid.', 400, 'INVALID_ENTERPRISE_OPTIONS');
    }

    monthlyPrice = 2499 + Math.max(0, tables - 20) * 25 + orderPrices[maxOrders] + (dedicatedManager ? 699 : 0);
    normalizedQuotas = { tables, maxOrders, dedicatedManager };
  }

  const months = days === 365 ? 12 : days / 30;
  const totalPrice = Math.round(monthlyPrice * months);
  if (!Number.isFinite(totalPrice) || totalPrice < 0 || (monthlyPrice > 0 && totalPrice === 0)) {
    throw new AppError('Subscription amount is invalid.', 400, 'INVALID_SUBSCRIPTION_AMOUNT');
  }

  return { days, totalPrice, customQuotas: normalizedQuotas };
}

function normalizeIndianMobile(phone?: string | null): string {
  const digits = phone?.replace(/\D/g, '') || '';
  return digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
}

export async function getOwnerSubscription(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const targetRestaurantId = (req.headers['x-restaurant-id'] as string) || (req.query?.restaurantId as string) || (req.user as any)?.restaurantId;
    const restaurant = await getOwnerRestaurant(req);

    // Check if subscription has expired and auto-suspend if so
    await checkRestaurantSubscriptionExpiry(restaurant.id);

    // Fetch refreshed restaurant record
    const updatedRest = await prisma.restaurant.findUnique({
      where: { id: restaurant.id },
      select: { id: true, name: true, isSuspended: true, isOpen: true, platformType: true, maxLogins: true } as any,
    });

    const [plans, subscriptions] = await Promise.all([
      prisma.subscriptionPlan.findMany({
        where: { archivedAt: null },
        orderBy: { price: 'asc' },
      }),
      prisma.restaurantSubscription.findMany({
        where: { restaurantId: restaurant.id },
        include: {
          plan: true,
          transactions: {
            orderBy: { createdAt: 'desc' },
            take: 10,
            select: {
              id: true,
              amount: true,
              currency: true,
              status: true,
              razorpayPaymentId: true,
              paidAt: true,
              createdAt: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const activeSubscription = subscriptions.find((s) => s.isActive) || null;
    const pendingSubscription = subscriptions.find(
      (subscription) =>
        ['PENDING', 'FAILED'].includes(subscription.paymentStatus) &&
        subscription.status === 'PENDING'
    ) || null;
    const now = new Date();

    // Check free trial history for this restaurant:
    // 1. Currently active free trial
    const activeFreeTrial = subscriptions.find(
      (s) => s.isActive && (s.paymentStatus === 'FREE_TRIAL' || (s.plan?.price === 0 && s.amount === 0)) && new Date(s.expiresAt) > now
    );

    // 2. Pending free trial awaiting admin approval
    const pendingTrialSub = subscriptions.find(
      (s) => s.paymentStatus === 'TRIAL_PENDING'
    );

    // 3. Past or expired free trial (after 1 month)
    const hadCompletedTrial = subscriptions.some(
      (s) => (s.paymentStatus === 'FREE_TRIAL' || s.paymentMethod === 'FREE_TRIAL' || (s.plan?.price === 0 && s.amount === 0)) &&
        (!s.isActive || new Date(s.expiresAt) <= now)
    );

    // Exclude hotel-specific and dual plans (strictly restaurant plans only)
    let filteredPlans = plans.filter(
      (p) => p.platformType === 'RESTAURANT' && !p.name.toLowerCase().includes('hotel') && !p.name.toLowerCase().includes('dual')
    );

    // If restaurant has any trial history (active, pending, or past/expired), remove free trial plans completely
    const hasAnyTrialHistory = subscriptions.some(
      (s) => s.paymentStatus === 'FREE_TRIAL' ||
        s.paymentStatus === 'TRIAL_PENDING' ||
        s.paymentMethod === 'FREE_TRIAL' ||
        (s.plan?.price === 0 && s.amount === 0)
    );

    if (hasAnyTrialHistory) {
      filteredPlans = filteredPlans.filter((p) => p.price > 0);
    }

    res.json({
      success: true,
      data: {
        plans: filteredPlans,
        activeSubscription,
        pendingSubscription,
        subscriptions,
        razorpayKeyId: process.env.RAZORPAY_KEY_ID,
        restaurant: updatedRest,
        trialStatus: {
          hasActiveTrial: !!activeFreeTrial,
          hasPendingTrial: !!pendingTrialSub,
          hasCompletedTrial: hadCompletedTrial && !activeFreeTrial,
          trialPlanId: activeFreeTrial?.planId || pendingTrialSub?.planId || null,
          pendingSubscriptionId: pendingTrialSub?.id || null,
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function buyOwnerSubscription(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const {
      planId,
      durationInDays = 30,
      customQuotas,
    } = req.body;

    if (!planId) {
      throw new AppError('Plan ID is required to subscribe.', 400, 'BAD_REQUEST');
    }

    const plan = await prisma.subscriptionPlan.findFirst({
      where: { id: planId, archivedAt: null },
    });
    if (!plan) {
      throw new AppError('Selected subscription plan not found.', 404, 'PLAN_NOT_FOUND');
    }

    const { days, totalPrice } = getOwnerSubscriptionPricing(plan, durationInDays, customQuotas);

    const now = new Date();

    // ── Free Tier Logic: 1 Month (30 Days) Free Trial (Claimable Once) ──
    if (totalPrice === 0 && plan.price === 0) {
      // Check existing trial records for this restaurant
      const existingTrials = await prisma.restaurantSubscription.findMany({
        where: { restaurantId: restaurant.id },
        include: { plan: true },
      });

      const hasTrialHistory = existingTrials.some(
        (s) => s.paymentStatus === 'FREE_TRIAL' ||
          s.paymentStatus === 'TRIAL_PENDING' ||
          s.paymentMethod === 'FREE_TRIAL' ||
          (s.plan?.price === 0 && s.amount === 0)
      );

      if (hasTrialHistory) {
        throw new AppError(
          'This restaurant has already claimed its free trial. Free trials can only be activated once and cannot be renewed.',
          400,
          'TRIAL_ALREADY_USED'
        );
      }

      // Free trial is strictly 30 days (1 month)
      const trialDurationDays = 30;
      const trialExpiresAt = new Date(now.getTime() + trialDurationDays * 24 * 60 * 60 * 1000);

      // Deactivate any previous active subscriptions
      await prisma.restaurantSubscription.updateMany({
        where: { restaurantId: restaurant.id, isActive: true },
        data: { isActive: false },
      });

      const freeTrialSub = await prisma.restaurantSubscription.create({
        data: {
          restaurantId: restaurant.id,
          planId,
          startsAt: now,
          expiresAt: trialExpiresAt,
          isActive: true,
          amount: 0,
          paymentStatus: 'FREE_TRIAL',
          paymentMethod: 'FREE_TRIAL',
        },
        include: { plan: true },
      });

      // Activate restaurant immediately for 30 days
      await prisma.restaurant.update({
        where: { id: restaurant.id },
        data: {
          isSuspended: false,
          isOpen: true,
          platformType: 'RESTAURANT',
        },
      });

      // Notify Owner
      await prisma.notification.create({
        data: {
          restaurantId: restaurant.id,
          userId: req.user!.id,
          type: 'SUBSCRIPTION_ACTIVATED',
          title: '🎉 Free Trial Activated',
          message: `Your 30-day free trial for ${plan.name} has been activated! Your digital restaurant is open and ready for orders.`,
        },
      }).catch(() => { });

      res.json({
        success: true,
        data: {
          subscription: freeTrialSub,
        },
        message: `Free trial for "${plan.name}" (30 days) activated successfully! 🎉`,
      });
      return;
    }

    throw new AppError('Paid subscriptions must be completed through Razorpay checkout.', 400, 'PAYMENT_REQUIRED');
  } catch (error) {
    next(error);
  }
}

export async function createOwnerSubscriptionOrder(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const { planId, durationInDays = 30, customQuotas } = req.body;

    if (!planId) throw new AppError('Plan ID is required.', 400, 'BAD_REQUEST');
    const plan = await prisma.subscriptionPlan.findFirst({ where: { id: planId, archivedAt: null } });
    if (!plan) throw new AppError('Plan not found.', 404, 'PLAN_NOT_FOUND');

    const pricing = getOwnerSubscriptionPricing(plan, durationInDays, customQuotas);
    const billingCycle = getRazorpayBillingCycleForDays(pricing.days);

    // Free plan bypass
    if (pricing.totalPrice === 0 && plan.price === 0) {
      const existingTrials = await prisma.restaurantSubscription.findMany({
        where: { restaurantId: restaurant.id },
        include: { plan: true },
      });

      const hasTrialHistory = existingTrials.some(
        (s) => s.paymentStatus === 'FREE_TRIAL' ||
          s.paymentStatus === 'TRIAL_PENDING' ||
          s.paymentMethod === 'FREE_TRIAL' ||
          (s.plan?.price === 0 && s.amount === 0)
      );

      if (hasTrialHistory) {
        throw new AppError(
          'This restaurant has already requested or completed its free trial. Free trials can only be activated once and cannot be renewed.',
          400,
          'TRIAL_ALREADY_USED'
        );
      }

      res.json({
        success: true,
        data: {
          isFree: true,
          amount: 0,
          currency: 'INR',
          planId: plan.id,
          planName: plan.name,
          durationInDays: 30, // Free trial is strictly 30 days
        },
      });
      return;
    }

    const ownerUser = await prisma.user.findUnique({ where: { id: req.user!.id } });
    const ownerPhone = normalizeIndianMobile(ownerUser?.phone);
    if (!/^[6-9]\d{9}$/.test(ownerPhone)) {
      throw new AppError('Add a valid owner contact number in subscription billing settings before checkout.', 400, 'OWNER_PHONE_REQUIRED');
    }

    const existingAutoRenewal = await prisma.restaurantSubscription.findFirst({
      where: {
        restaurantId: restaurant.id,
        razorpaySubscriptionId: { not: null },
        expiresAt: { gt: new Date() },
        OR: [{ isActive: true }, { status: 'PENDING' }],
      },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
    });
    if (existingAutoRenewal) {
      throw new AppError(
        'An active or pending auto-renewing subscription already exists. Cancel it or finish its authorization before starting another.',
        409,
        'AUTO_RENEWAL_ALREADY_EXISTS'
      );
    }

    const existingPlan = await prisma.restaurantSubscription.findFirst({
      where: {
        planId: plan.id,
        amount: pricing.totalPrice,
        billingCycle: billingCycle.billingCycle,
        razorpayPlanId: { not: null },
      },
      select: { razorpayPlanId: true },
    });
    const razorpayPlanId = existingPlan?.razorpayPlanId || (await createRazorpayPlan({
      name: plan.name,
      amount: pricing.totalPrice,
      billingCycle: billingCycle.billingCycle,
      notes: { internalPlanId: plan.id },
    })).id;
    const razorpaySubscription = await createRazorpaySubscription({
      planId: razorpayPlanId,
      totalCount: billingCycle.totalCount,
      customerNotify: 1,
      notes: {
        restaurantId: restaurant.id,
        planId: plan.id,
      },
    });

    const now = new Date();
    const expiresAt = new Date(now.getTime() + (pricing.days + 5) * 24 * 60 * 60 * 1000);

    const pendingSubscription = await prisma.$transaction(async (tx) => {
      const subscription = await tx.restaurantSubscription.create({
        data: {
          restaurantId: restaurant.id,
          planId: plan.id,
          startsAt: now,
          expiresAt,
          isActive: false,
          amount: pricing.totalPrice,
          paymentStatus: 'PENDING',
          paymentMethod: 'RAZORPAY',
          razorpaySubscriptionId: razorpaySubscription.id,
          razorpayPlanId,
          billingCycle: billingCycle.billingCycle,
          status: 'PENDING',
        },
        include: { plan: true },
      });

      await tx.subscriptionAuditLog.create({
        data: {
          subscriptionId: subscription.id,
          action: 'CREATED',
          actorId: req.user!.id,
          details: {
            durationInDays: pricing.days,
            billingCycle: billingCycle.billingCycle,
            platformType: plan.platformType,
            customQuotas: pricing.customQuotas,
          },
        },
      });

      return subscription;
    });

    res.json({
      success: true,
      data: {
        isFree: false,
        subscriptionId: razorpaySubscription.id,
        pendingSubscriptionId: pendingSubscription.id,
        amount: pricing.totalPrice,
        amountInPaise: Math.round(pricing.totalPrice * 100),
        currency: 'INR',
        keyId: process.env.RAZORPAY_KEY_ID,
        planId: plan.id,
        planName: plan.name,
        durationInDays: pricing.days,
        billingCycle: billingCycle.billingCycle,
        restaurant: {
          id: restaurant.id,
          name: restaurant.name,
          phone: restaurant.phone,
        },
        user: {
          name: ownerUser?.name || 'Restaurant Owner',
          email: ownerUser?.email && ownerUser.email.includes(':') ? ownerUser.email.split(':')[1] : (ownerUser?.email || ''),
          phone: ownerPhone,
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function getOwnerSubscriptionCheckoutDetails(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const subscription = await prisma.restaurantSubscription.findFirst({
      where: {
        id: req.params.id as string,
        restaurantId: restaurant.id,
        status: 'PENDING',
        razorpaySubscriptionId: { not: null },
      },
    });
    if (!subscription?.razorpaySubscriptionId || !subscription.razorpayPlanId) {
      throw new AppError('Pending Razorpay subscription was not found.', 404, 'SUBSCRIPTION_NOT_FOUND');
    }

    const razorpaySubscription = await fetchRazorpaySubscription(subscription.razorpaySubscriptionId);
    if (
      razorpaySubscription.id !== subscription.razorpaySubscriptionId ||
      razorpaySubscription.plan_id !== subscription.razorpayPlanId
    ) {
      throw new AppError('Razorpay subscription does not match the stored plan.', 409, 'SUBSCRIPTION_PLAN_MISMATCH');
    }
    if (['authenticated', 'active'].includes(razorpaySubscription.status)) {
      res.json({ success: true, data: { authorized: true } });
      return;
    }
    if (!['created', 'pending'].includes(razorpaySubscription.status)) {
      throw new AppError('This Razorpay subscription cannot be paid again. Contact support if it remains pending.', 409, 'SUBSCRIPTION_NOT_PAYABLE');
    }

    const ownerUser = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: { name: true, email: true, phone: true },
    });
    const ownerPhone = normalizeIndianMobile(ownerUser?.phone);
    if (!/^[6-9]\d{9}$/.test(ownerPhone)) {
      throw new AppError('Add a valid owner contact number in subscription billing settings before checkout.', 400, 'OWNER_PHONE_REQUIRED');
    }
    res.json({
      success: true,
      data: {
        authorized: false,
        subscriptionId: razorpaySubscription.id,
        keyId: process.env.RAZORPAY_KEY_ID,
        customer: {
          name: ownerUser?.name || restaurant.name,
          email: ownerUser?.email && ownerUser.email.includes(':') ? ownerUser.email.split(':')[1] : (ownerUser?.email || ''),
          contact: ownerPhone,
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function refreshOwnerSubscriptionCheckout(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const subscription = await prisma.restaurantSubscription.findFirst({
      where: {
        id: req.params.id as string,
        restaurantId: restaurant.id,
        status: 'PENDING',
        razorpaySubscriptionId: { not: null },
      },
    });
    if (!subscription?.razorpaySubscriptionId || !subscription.razorpayPlanId) {
      throw new AppError('Pending Razorpay subscription was not found.', 404, 'SUBSCRIPTION_NOT_FOUND');
    }

    const ownerUser = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: { name: true, email: true, phone: true },
    });
    const ownerPhone = normalizeIndianMobile(ownerUser?.phone);
    if (!/^[6-9]\d{9}$/.test(ownerPhone)) {
      throw new AppError('Add a valid owner contact number in subscription billing settings before checkout.', 400, 'OWNER_PHONE_REQUIRED');
    }

    const currentSubscription = await fetchRazorpaySubscription(subscription.razorpaySubscriptionId);
    if (
      currentSubscription.id !== subscription.razorpaySubscriptionId ||
      currentSubscription.plan_id !== subscription.razorpayPlanId
    ) {
      throw new AppError('Razorpay subscription does not match the stored plan.', 409, 'SUBSCRIPTION_PLAN_MISMATCH');
    }
    if (['authenticated', 'active'].includes(currentSubscription.status)) {
      res.json({
        success: true,
        data: { authorized: true, subscriptionId: currentSubscription.id },
      });
      return;
    }
    if (!['created', 'pending', 'cancelled'].includes(currentSubscription.status)) {
      throw new AppError('This Razorpay subscription cannot be replaced. Contact support if it remains pending.', 409, 'SUBSCRIPTION_NOT_PAYABLE');
    }

    const billingCycle = getRazorpayBillingCycle(subscription.billingCycle || 'MONTHLY');
    const replacement = currentSubscription.status === 'cancelled'
      ? await createRazorpaySubscription({
          planId: subscription.razorpayPlanId,
          totalCount: billingCycle.totalCount,
          customerNotify: 0,
          notes: {
            restaurantId: restaurant.id,
            planId: subscription.planId,
            replacesSubscriptionId: currentSubscription.id,
          },
        })
      : await replacePendingRazorpaySubscription({
          subscriptionId: currentSubscription.id,
          planId: subscription.razorpayPlanId,
          totalCount: billingCycle.totalCount,
          notes: {
            restaurantId: restaurant.id,
            planId: subscription.planId,
            replacesSubscriptionId: currentSubscription.id,
          },
        });

    try {
      await prisma.$transaction(async (tx) => {
        const updateResult = await tx.restaurantSubscription.updateMany({
          where: {
            id: subscription.id,
            restaurantId: restaurant.id,
            status: 'PENDING',
            razorpaySubscriptionId: currentSubscription.id,
          },
          data: {
            razorpaySubscriptionId: replacement.id,
            paymentStatus: 'PENDING',
            razorpayPaymentId: null,
            razorpaySignature: null,
          },
        });
        if (updateResult.count !== 1) {
          throw new AppError('Pending subscription changed while checkout was being refreshed. Refresh and try again.', 409, 'SUBSCRIPTION_CHECKOUT_CHANGED');
        }

        await tx.subscriptionAuditLog.create({
          data: {
            subscriptionId: subscription.id,
            action: 'CHECKOUT_REPLACED',
            actorId: req.user!.id,
            details: {
              previousRazorpaySubscriptionId: currentSubscription.id,
              replacementRazorpaySubscriptionId: replacement.id,
            },
          },
        });
      });
    } catch (error) {
      try {
        await cancelRazorpaySubscription(replacement.id, false);
      } catch (cleanupError) {
        logger.error('Failed to cancel replacement Razorpay subscription after local checkout refresh failed:', cleanupError);
      }
      throw error;
    }

    res.json({
      success: true,
      data: {
        authorized: false,
        subscriptionId: replacement.id,
        keyId: process.env.RAZORPAY_KEY_ID,
        customer: {
          name: ownerUser?.name || restaurant.name,
          email: ownerUser?.email && ownerUser.email.includes(':') ? ownerUser.email.split(':')[1] : (ownerUser?.email || ''),
          contact: ownerPhone,
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function verifyOwnerSubscriptionPayment(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const {
      planId,
      razorpaySubscriptionId,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
    } = req.body;
    if (!razorpaySubscriptionId && !razorpayOrderId) {
      throw new AppError('Razorpay subscription or order ID is required.', 400, 'PAYMENT_DETAILS_REQUIRED');
    }

    const subscription = await prisma.restaurantSubscription.findFirst({
      where: {
        restaurantId: restaurant.id,
        ...(razorpaySubscriptionId
          ? { razorpaySubscriptionId }
          : { razorpayOrderId }),
      },
      include: { plan: true },
    });
    if (!subscription) {
      throw new AppError('Pending subscription was not found.', 404, 'SUBSCRIPTION_NOT_FOUND');
    }
    if (planId && planId !== subscription.planId) {
      throw new AppError('Selected plan does not match the Razorpay subscription.', 400, 'SUBSCRIPTION_PLAN_MISMATCH');
    }
    if (subscription.amount <= 0) {
      throw new AppError('Free subscriptions must use the free-trial activation flow.', 400, 'INVALID_PAID_SUBSCRIPTION');
    }

    const isRecurring = Boolean(razorpaySubscriptionId);
    let verifiedPaymentId: string | null = null;
    let recurringCurrentEnd: Date | null = null;
    let shouldRecordTransaction = false;
    if (isRecurring) {
      if (Boolean(razorpayPaymentId) !== Boolean(razorpaySignature)) {
        throw new AppError('Razorpay subscription payment details are incomplete.', 400, 'PAYMENT_DETAILS_REQUIRED');
      }
      if (razorpayPaymentId && razorpaySignature) {
        const verifiedPayment = await verifyRazorpaySubscriptionPayment({
          subscriptionId: razorpaySubscriptionId!,
          paymentId: razorpayPaymentId,
          signature: razorpaySignature,
          expectedPlanId: subscription.razorpayPlanId || '',
          expectedAmountPaise: Math.round(subscription.amount * 100),
        });
        verifiedPaymentId = verifiedPayment.paymentId;
        recurringCurrentEnd = verifiedPayment.currentEnd;
        shouldRecordTransaction = verifiedPayment.status === 'captured';
      } else {
        const confirmedSubscription = await confirmRazorpaySubscription(
          razorpaySubscriptionId!,
          subscription.razorpayPlanId || ''
        );
        recurringCurrentEnd = confirmedSubscription.currentEnd;
      }
    } else {
      const verifiedPayment = await verifyRazorpayCheckoutPayment({
        orderId: razorpayOrderId!,
        paymentId: razorpayPaymentId,
        signature: razorpaySignature,
        expectedAmountPaise: Math.round(subscription.amount * 100),
        currency: 'INR',
      });
      verifiedPaymentId = verifiedPayment.paymentId;
      shouldRecordTransaction = true;
    }

    if (subscription.paymentStatus === 'PAID') {
      if (verifiedPaymentId && subscription.razorpayPaymentId && subscription.razorpayPaymentId !== verifiedPaymentId) {
        throw new AppError('This subscription was already completed with another payment.', 409, 'SUBSCRIPTION_ALREADY_COMPLETED');
      }
      if (!subscription.isActive || subscription.status !== 'ACTIVE') {
        throw new AppError('Subscription is not active despite its paid status.', 409, 'SUBSCRIPTION_NOT_ACTIVE');
      }
      res.json({
        success: true,
        data: { subscription, restaurant },
        message: 'Subscription payment was already verified.',
      });
      return;
    }
    if (!['PENDING', 'FAILED'].includes(subscription.paymentStatus) || subscription.status !== 'PENDING') {
      throw new AppError('Subscription is no longer pending.', 409, 'SUBSCRIPTION_NOT_PENDING');
    }

    const plan = subscription.plan;
    const now = new Date();
    let days = 30;
    let expiresAt: Date;
    if (isRecurring) {
      days = subscription.billingCycle === 'YEARLY' ? 365 : subscription.billingCycle === 'HALF_YEARLY' ? 180 : 30;
      expiresAt = recurringCurrentEnd || new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    } else {
      days = Math.round((subscription.expiresAt.getTime() - subscription.startsAt.getTime()) / (24 * 60 * 60 * 1000));
      if (!LEGACY_SUBSCRIPTION_DURATIONS.includes(days as (typeof LEGACY_SUBSCRIPTION_DURATIONS)[number])) {
        throw new AppError('Stored subscription duration is invalid.', 500, 'INVALID_SUBSCRIPTION_DURATION');
      }
      expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    }

    const creationAudit = await prisma.subscriptionAuditLog.findFirst({
      where: { subscriptionId: subscription.id, action: 'CREATED' },
      orderBy: { createdAt: 'desc' },
    });
    const creationDetails = creationAudit?.details && typeof creationAudit.details === 'object' && !Array.isArray(creationAudit.details)
      ? creationAudit.details as Record<string, unknown>
      : {};
    const storedQuotas = creationDetails.customQuotas && typeof creationDetails.customQuotas === 'object' && !Array.isArray(creationDetails.customQuotas)
      ? creationDetails.customQuotas as Record<string, unknown>
      : {};
    const targetPlatformType = plan.platformType || 'RESTAURANT';
    const currentFlags = (restaurant.featureFlags as Record<string, boolean>) || {};
    let featureFlagsUpdate: any = { ...currentFlags };

    if (targetPlatformType === 'DUAL') {
      featureFlagsUpdate.roomServiceEnabled = true;
      featureFlagsUpdate.callWaiterEnabled = true;
      featureFlagsUpdate.tableQrEnabled = true;
      featureFlagsUpdate.roomQrEnabled = true;
    } else if (targetPlatformType === 'HOTEL') {
      featureFlagsUpdate.roomServiceEnabled = true;
      featureFlagsUpdate.callWaiterEnabled = false;
      featureFlagsUpdate.tableQrEnabled = false;
      featureFlagsUpdate.roomQrEnabled = true;
    } else if (targetPlatformType === 'RESTAURANT') {
      featureFlagsUpdate.roomServiceEnabled = false;
      featureFlagsUpdate.callWaiterEnabled = true;
      featureFlagsUpdate.tableQrEnabled = true;
      featureFlagsUpdate.roomQrEnabled = false;
    }

    if (typeof storedQuotas.multiBranch === 'boolean') {
      featureFlagsUpdate.multiBranchEnabled = storedQuotas.multiBranch;
    }
    if (typeof storedQuotas.customDomain === 'boolean') {
      featureFlagsUpdate.customDomainEnabled = storedQuotas.customDomain;
    }

    const [newSubscription, updatedRestaurant] = await prisma.$transaction(async (tx) => {
      const updateResult = await tx.restaurantSubscription.updateMany({
        where: {
          id: subscription.id,
          paymentStatus: 'PENDING',
          status: 'PENDING',
        },
        data: {
          isActive: true,
          status: 'ACTIVE',
          paymentStatus: 'PAID',
          paymentMethod: 'RAZORPAY',
          startsAt: now,
          expiresAt,
          razorpayPaymentId: verifiedPaymentId,
          razorpaySignature: razorpaySignature || null,
        },
      });
      if (updateResult.count !== 1) {
        throw new AppError('Subscription order is no longer pending.', 409, 'SUBSCRIPTION_NOT_PENDING');
      }

      const activatedSubscription = await tx.restaurantSubscription.findUniqueOrThrow({
        where: { id: subscription.id },
        include: { plan: true },
      });

      await tx.restaurantSubscription.updateMany({
        where: { restaurantId: restaurant.id, isActive: true, id: { not: subscription.id } },
        data: { isActive: false, status: 'EXPIRED' },
      });

      if (shouldRecordTransaction) {
        await tx.subscriptionTransaction.create({
          data: {
            subscriptionId: subscription.id,
            restaurantId: restaurant.id,
            amount: subscription.amount,
            currency: 'INR',
            razorpayPaymentId: verifiedPaymentId,
            razorpayOrderId: razorpayOrderId || null,
            status: 'SUCCESS',
            paidAt: now,
          },
        });
      }

      await tx.subscriptionAuditLog.create({
        data: {
          subscriptionId: subscription.id,
          action: 'ACTIVATED',
          actorId: req.user!.id,
          details: {
            amount: subscription.amount,
            razorpayPaymentId: verifiedPaymentId,
            durationInDays: days,
          },
        },
      });

      const updatedRest = await tx.restaurant.update({
        where: { id: restaurant.id },
        data: {
          isSuspended: false,
          isOpen: true,
          platformType: targetPlatformType,
          featureFlags: featureFlagsUpdate,
        },
      });

      return [activatedSubscription, updatedRest] as const;
    });

    await cacheDelPattern(`menu:${restaurant.slug}*`);

    const formattedPrice = subscription.amount.toLocaleString('en-IN');
    await prisma.notification.create({
      data: {
        restaurantId: restaurant.id,
        userId: req.user!.id,
        type: 'SUBSCRIPTION_ACTIVATED',
        title: `${plan.name} subscription activated`,
        message: `Your payment of ₹${formattedPrice} was successful. ${plan.name} is active for ${days} days.`,
      },
    }).catch(() => { });

    emitNotification(req.user!.id, {
      type: 'SUBSCRIPTION_ACTIVATED',
      title: `${plan.name} subscription activated`,
      message: `Your payment of ₹${formattedPrice} was successfully verified.`,
      createdAt: new Date().toISOString(),
    });

    res.json({
      success: true,
      data: {
        subscription: newSubscription,
        restaurant: updatedRestaurant,
      },
      message: `Payment successful! Subscribed to ${plan.name} for ${days} days.`,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * RESTAURANT UPI ACCOUNT ONBOARDING APIS
 */

export async function getOwnerUpiAccount(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const ownerRestaurant = await getOwnerRestaurant(req);
    const restaurant = await prisma.restaurant.findUnique({
      where: { id: ownerRestaurant.id },
      include: {
        upiAccount: true,
        paymentConfiguration: true,
      },
    });

    if (!restaurant) {
      throw new AppError('Restaurant not found.', 404, 'RESTAURANT_NOT_FOUND');
    }

    const effectiveUpi = restaurant.paymentUpiId || restaurant.upiAccount?.upiId || '';
    if (effectiveUpi && !restaurant.paymentUpiId) {
      await prisma.restaurant.update({
        where: { id: restaurant.id },
        data: { paymentUpiId: effectiveUpi, upiEnabled: true, paymentEnabled: true },
      }).catch(() => null);
      restaurant.paymentUpiId = effectiveUpi;
    }

    res.json({
      success: true,
      data: {
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        paymentEnabled: restaurant.paymentEnabled,
        upiEnabled: Boolean(effectiveUpi ? true : (restaurant.upiEnabled ?? true)),
        paymentUpiId: effectiveUpi,
        upiAccount: restaurant.upiAccount
          ? {
              ...restaurant.upiAccount,
              verificationStatus: restaurant.upiAccount.verificationStatus === 'REJECTED' ? 'REJECTED' : 'VERIFIED',
              merchantEligibilityStatus: 'MERCHANT_APPROVED',
              accountType: 'MERCHANT',
              restrictionReason: null,
            }
          : {
              id: null,
              restaurantId: restaurant.id,
              upiId: restaurant.paymentUpiId || '',
              accountType: 'MERCHANT',
              accountHolderName: restaurant.bankAccountHolder || '',
              businessName: restaurant.merchantName || restaurant.name,
              bankName: restaurant.bankName || '',
              verificationStatus: restaurant.paymentUpiId ? 'VERIFIED' : 'NOT_SUBMITTED',
              merchantEligibilityStatus: restaurant.paymentUpiId ? 'MERCHANT_APPROVED' : 'NOT_SUBMITTED',
              restrictionReason: null,
            },
        paymentConfiguration: restaurant.paymentConfiguration || {
          providerId: restaurant.paymentProvider || 'MOCK_UPI',
          intentEnabled: restaurant.upiEnabled ?? true,
          dynamicQrEnabled: true,
          productionEnabled: true,
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function registerOwnerUpiAccount(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const ownerRestaurant = await getOwnerRestaurant(req);
    const restaurant = await prisma.restaurant.findUnique({
      where: { id: ownerRestaurant.id },
      include: { upiAccount: true, paymentConfiguration: true },
    });

    if (!restaurant) {
      throw new AppError('Restaurant not found.', 404, 'RESTAURANT_NOT_FOUND');
    }

    const { upiId, accountType, accountHolderName, businessName, bankName } = req.body as {
      upiId?: string;
      accountType?: string;
      accountHolderName?: string;
      businessName?: string;
      bankName?: string;
    };

    if (!upiId || typeof upiId !== 'string') {
      throw new AppError('A valid UPI ID is required.', 400, 'INVALID_UPI_ID');
    }

    const normalizedUpi = upiId.trim().toLowerCase();
    const cleanAccountType: 'PERSONAL' | 'MERCHANT' = 'MERCHANT';

    const provider = UpiProviderRegistry.getProvider(restaurant.paymentProvider || undefined);

    const verificationResult = await provider.verifyUpiAccount({
      upiId: normalizedUpi,
      accountType: 'MERCHANT',
      accountHolderName,
      businessName: businessName || restaurant.name,
    });

    if (!verificationResult.isValidSyntax) {
      throw new AppError(
        verificationResult.restrictionReason ||
        'Invalid UPI ID format. Expected username@bank (e.g. restaurant@okaxis).',
        400,
        'INVALID_UPI_SYNTAX'
      );
    }

    const now = new Date();

    const [savedAccount, savedConfig] = await prisma.$transaction(async (tx) => {
      const isVerified = verificationResult.isValidSyntax;
      const statusValue = isVerified ? 'VERIFIED' : 'REJECTED';
      const eligibilityValue = isVerified ? 'MERCHANT_APPROVED' : 'RESTRICTED';

      const upiAcc = await tx.restaurantUpiAccount.upsert({
        where: { restaurantId: restaurant.id },
        create: {
          restaurantId: restaurant.id,
          upiId: normalizedUpi,
          accountType: cleanAccountType,
          accountHolderName: verificationResult.accountHolderName || accountHolderName || null,
          businessName: verificationResult.businessName || businessName || restaurant.name,
          bankName: verificationResult.bankName || bankName || null,
          providerId: provider.providerName,
          providerMerchantId: verificationResult.providerMerchantId || `DIRECT-${normalizedUpi.replace(/[^a-zA-Z0-9]/g, '').slice(0, 16).toUpperCase()}`,
          verificationStatus: statusValue,
          merchantEligibilityStatus: eligibilityValue,
          restrictionReason: verificationResult.restrictionReason || null,
          verifiedAt: isVerified ? now : null,
          approvedAt: isVerified ? now : null,
          metadata: verificationResult.rawResponse || {},
        },
        update: {
          upiId: normalizedUpi,
          accountType: cleanAccountType,
          accountHolderName: verificationResult.accountHolderName || accountHolderName || null,
          businessName: verificationResult.businessName || businessName || restaurant.name,
          bankName: verificationResult.bankName || bankName || null,
          providerId: provider.providerName,
          providerMerchantId: verificationResult.providerMerchantId || `DIRECT-${normalizedUpi.replace(/[^a-zA-Z0-9]/g, '').slice(0, 16).toUpperCase()}`,
          verificationStatus: statusValue,
          merchantEligibilityStatus: eligibilityValue,
          restrictionReason: verificationResult.restrictionReason || null,
          verifiedAt: isVerified ? now : null,
          approvedAt: isVerified ? now : null,
          metadata: verificationResult.rawResponse || {},
        },
      });

      const payCfg = await tx.restaurantPaymentConfiguration.upsert({
        where: { restaurantId: restaurant.id },
        create: {
          restaurantId: restaurant.id,
          providerId: provider.providerName,
          merchantId: verificationResult.providerMerchantId || null,
          intentEnabled: isVerified,
          dynamicQrEnabled: isVerified,
          productionEnabled: isVerified,
        },
        update: {
          providerId: provider.providerName,
          merchantId: verificationResult.providerMerchantId || null,
          intentEnabled: isVerified,
          dynamicQrEnabled: isVerified,
          productionEnabled: isVerified,
        },
      });

      // Update restaurant's active upi settings
      await tx.restaurant.update({
        where: { id: restaurant.id },
        data: {
          paymentUpiId: normalizedUpi,
          merchantName: verificationResult.businessName || businessName || restaurant.name,
          upiEnabled: isVerified,
          paymentEnabled: true,
        },
      });

      // Record audit log safely without undefined properties
      try {
        await tx.paymentAuditLog.create({
          data: {
            orderId: restaurant.id,
            actorType: 'OWNER',
            actorId: req.user!.id,
            action: 'REGISTER_UPI_ACCOUNT',
            details: {
              accountType: cleanAccountType,
              verificationStatus: statusValue,
              merchantEligibilityStatus: eligibilityValue,
              restrictionReason: verificationResult.restrictionReason || null,
            },
          },
        });
      } catch (logErr) {
        logger.warn('[registerOwnerUpiAccount] Failed to create audit log:', logErr);
      }

      return [upiAcc, payCfg];
    });

    // Also sync the dedicated RestaurantPaymentAccount multi-stage record
    await MerchantAccountService.registerPaymentAccount({
      restaurantId: restaurant.id,
      upiVpa: normalizedUpi,
      payeeName: accountHolderName,
      businessName: businessName || restaurant.name,
      accountType: cleanAccountType,
      bankAccountNumber: restaurant.bankAccountNumber || undefined,
      bankIfsc: restaurant.bankIfsc || undefined,
      bankAccountHolder: restaurant.bankAccountHolder || undefined,
    }).catch((e) => logger.warn('Failed to mirror payment account:', e));

    await cacheDelPattern(`menu:${restaurant.slug}*`);

    res.json({
      success: true,
      message:
        savedAccount.merchantEligibilityStatus === 'MERCHANT_APPROVED'
          ? 'Merchant UPI account verified & approved for commercial payments.'
          : 'Personal UPI account registered. Note: Commercial online customer payments are restricted by bank policy on personal VPAs.',
      data: {
        upiAccount: savedAccount,
        paymentConfiguration: savedConfig,
        stages: await MerchantAccountService.getPaymentAccountStages(restaurant.id),
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Multi-Stage Payment Account & Onboarding Controller Endpoints
 */

export async function getPaymentAccountStages(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const stages = await MerchantAccountService.getPaymentAccountStages(restaurant.id);
    const paymentAccount = await prisma.restaurantPaymentAccount.findUnique({
      where: { restaurantId: restaurant.id },
    });
    const onboarding = await prisma.merchantOnboardingRecord.findFirst({
      where: { restaurantId: restaurant.id },
      orderBy: { createdAt: 'desc' },
    });

    res.json({
      success: true,
      data: {
        stages,
        paymentAccount,
        onboarding,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function registerPaymentAccount(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const { upiVpa, payeeName, businessName, accountType, bankAccountNumber, bankIfsc, bankAccountHolder, providerId } = req.body;

    if (!upiVpa) {
      throw new AppError('UPI VPA is required.', 400, 'UPI_VPA_REQUIRED');
    }

    const result = await MerchantAccountService.registerPaymentAccount({
      restaurantId: restaurant.id,
      upiVpa,
      payeeName,
      businessName: businessName || restaurant.name,
      accountType: accountType || 'MERCHANT',
      bankAccountNumber,
      bankIfsc,
      bankAccountHolder,
      providerId,
    });

    res.json({
      success: true,
      message: 'Restaurant payment account successfully registered and verified.',
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function submitMerchantOnboarding(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const {
      legalBusinessName,
      businessStructure,
      contactPhone,
      contactEmail,
      businessAddress,
      panNumber,
      gstin,
      bankAccountNumber,
      bankIfsc,
      bankAccountHolder,
      upiVpa,
    } = req.body;

    if (!legalBusinessName || !upiVpa) {
      throw new AppError('Legal business name and UPI VPA are required for onboarding.', 400, 'MISSING_ONBOARDING_FIELDS');
    }

    const result = await MerchantAccountService.submitMerchantOnboarding({
      restaurantId: restaurant.id,
      legalBusinessName,
      businessStructure,
      contactPhone,
      contactEmail,
      businessAddress,
      panNumber,
      gstin,
      bankAccountNumber,
      bankIfsc,
      bankAccountHolder,
      upiVpa,
    });

    res.json({
      success: true,
      message: 'Merchant onboarding application submitted to acquiring provider.',
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function refreshMerchantStatus(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const stages = await MerchantAccountService.refreshMerchantStatus(restaurant.id);

    res.json({
      success: true,
      message: 'Merchant acquiring status refreshed with provider.',
      data: { stages },
    });
  } catch (error) {
    next(error);
  }
}

// ── Manual Counter KOT Generation ──────────────────────────────────────────

export async function createManualOrder(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req);
    const { tableNumber, items, notes, guestName } = req.body as {
      tableNumber?: string;
      items: Array<{
        menuItemId: string;
        variantId?: string | null;
        quantity: number;
        addOns?: any;
        notes?: string;
      }>;
      notes?: string;
      guestName?: string;
    };

    if (!tableNumber || !tableNumber.trim()) {
      throw new AppError('Table or room number is required for manual KOT.', 400, 'TABLE_REQUIRED');
    }

    if (!items || !Array.isArray(items) || items.length === 0) {
      throw new AppError('At least one item is required to generate a manual KOT.', 400, 'EMPTY_ITEMS');
    }

    const cleanTable = normalizeTableNumber(tableNumber);
    const bareNum = tableNumber.trim().replace(/^Table\s*/i, '').trim();
    const tableVariants = Array.from(new Set([cleanTable, tableNumber.trim(), bareNum, `Table ${bareNum}`]));

    // 1. Resolve or create active TableSession
    let session = await prisma.tableSession.findFirst({
      where: {
        restaurantId: restaurant.id,
        tableNumber: { in: tableVariants },
        status: 'ACTIVE',
      },
      include: {
        batches: { orderBy: { batchNumber: 'desc' }, take: 1 },
        orders: { where: { deletedAt: null } },
      },
    });

    let targetBatchNumber = 1;
    let isAddon = false;

    if (session) {
      targetBatchNumber = Math.max(session.currentBatchNumber || 1, session.batches[0]?.batchNumber || 1) + 1;
      isAddon = session.orders.some((o) => o.status !== 'CANCELLED');
      await prisma.tableSession.update({
        where: { id: session.id },
        data: {
          tableNumber: cleanTable,
          currentBatchNumber: targetBatchNumber,
        },
      });
    } else {
      const sessionCode = String(Math.floor(1000 + Math.random() * 9000));
      session = await prisma.tableSession.create({
        data: {
          restaurantId: restaurant.id,
          tableNumber: cleanTable,
          sessionCode,
          tableAccessCode: sessionCode,
          accessCodeHash: crypto.createHash('sha256').update(sessionCode).digest('hex'),
          status: 'ACTIVE',
          currentBatchNumber: 1,
          primaryDeviceReference: 'CASHIER_MANUAL_KOT',
          sessionManagementModeSnapshot: restaurant.sessionManagementMode || 'AUTO',
        },
        include: {
          batches: true,
          orders: true,
        },
      });
      targetBatchNumber = 1;
      isAddon = false;
    }

    // 2. Fetch menu items & calculate price
    const menuItemIds = items.map((i) => i.menuItemId);
    const dbMenuItems = await prisma.menuItem.findMany({
      where: { id: { in: menuItemIds }, restaurantId: restaurant.id, deletedAt: null },
      include: { variants: true },
    });

    let subtotal = 0;
    const itemsToCreate: any[] = [];

    for (const item of items) {
      const dbItem = dbMenuItems.find((m) => m.id === item.menuItemId);
      if (!dbItem) continue;

      let unitPrice = dbItem.price;
      if (item.variantId) {
        const variant = dbItem.variants.find((v) => v.id === item.variantId);
        if (variant) unitPrice = variant.price;
      }

      let addOnsTotal = 0;
      if (item.addOns && Array.isArray(item.addOns)) {
        item.addOns.forEach((ao: any) => {
          addOnsTotal += Number(ao.price) || 0;
        });
      }

      const itemSubtotal = (unitPrice + addOnsTotal) * (Number(item.quantity) || 1);
      subtotal += itemSubtotal;

      itemsToCreate.push({
        menuItemId: item.menuItemId,
        variantId: item.variantId || null,
        quantity: Number(item.quantity) || 1,
        unitPrice: unitPrice + addOnsTotal,
        subtotal: itemSubtotal,
        addOns: item.addOns ? item.addOns : [],
        isAddon,
      });
    }

    if (itemsToCreate.length === 0) {
      throw new AppError('No valid menu items found for this restaurant.', 400, 'INVALID_ITEMS');
    }

    const gstRate = parseFloat(process.env.GST_RATE ?? '5') / 100;
    const gstAmount = subtotal * gstRate;
    const total = subtotal + gstAmount;

    // 3. Atomically create Order & OrderBatch, increment TableSession running bill
    const now = new Date();
    const createdOrder = await prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          restaurantId: restaurant.id,
          tableNumber: cleanTable,
          tableSessionId: session!.id,
          batchNumber: targetBatchNumber,
          status: 'CONFIRMED', // Directly accepted since authorized cashier entered it
          confirmedAt: now,
          paymentMethod: 'PAY_AT_COUNTER',
          paymentStatus: 'PENDING',
          subtotal,
          gstAmount,
          total,
          verificationCode: session!.sessionCode,
          guestName: guestName?.trim() || 'Manual Counter Order',
          items: {
            create: itemsToCreate,
          },
        },
        include: {
          items: {
            include: {
              menuItem: { select: { name: true, image: true } },
              variant: { select: { name: true } },
            },
          },
          restaurant: {
            select: { name: true, phone: true, themeColor: true },
          },
        },
      });

      // Create OrderBatch marked ACCEPTED
      await tx.orderBatch.create({
        data: {
          sessionId: session!.id,
          restaurantId: restaurant.id,
          batchNumber: targetBatchNumber,
          status: 'ACCEPTED',
          subtotal,
          tax: gstAmount,
          total,
          notes: notes?.trim() || null,
          submittedAt: now,
          acceptedAt: now,
          orderId: order.id,
        },
      });

      // Atomically increment running total of active TableSession
      await tx.tableSession.update({
        where: { id: session!.id },
        data: {
          totalAmount: { increment: total },
          paymentStatus: 'PENDING',
        },
      });

      return order;
    });

    // 4. Emit real-time updates via Socket.IO
    emitOrderStatusUpdate(createdOrder.id, restaurant.id, {
      orderId: createdOrder.id,
      status: 'CONFIRMED',
      updatedAt: now.toISOString(),
      items: createdOrder.items,
    });

    emitTableSessionUpdate(restaurant.id, cleanTable, {
      sessionId: session.id,
      orderId: createdOrder.id,
      orderStatus: 'CONFIRMED',
      batchNumber: targetBatchNumber,
      totalAmount: (session.totalAmount || 0) + total,
      event: 'ORDER_STATUS_SYNCED',
      orderSource: 'MANUAL',
    });

    res.status(201).json({
      success: true,
      data: { order: createdOrder },
      message: `Manual KOT generated for ${cleanTable} (Batch #${targetBatchNumber}).`,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * List all restaurants owned by the authenticated owner.
 * Used by the owner panel restaurant switcher to switch between multiple restaurants.
 */
export async function getOwnerRestaurantsList(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const restaurants = await prisma.restaurant.findMany({
      where: { ownerId: req.user!.id, deletedAt: null },
      select: {
        id: true,
        name: true,
        slug: true,
        logo: true,
        isOpen: true,
        platformType: true,
        themeColor: true,
      },
      orderBy: { createdAt: 'asc' },
    });
    res.json({ success: true, data: { restaurants } });
  } catch (error) {
    next(error);
  }
}






