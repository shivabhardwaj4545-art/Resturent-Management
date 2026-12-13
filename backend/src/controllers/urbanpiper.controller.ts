import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { AppError } from '../utils/AppError';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { resolveRmsRestaurant } from '../utils/rmsContext';
import { decryptSecret, maskSecret } from '../integrations/crypto';
import { urbanPiperMetrics, urbanPiperService } from '../integrations/providers/urbanpiper/service';
import { URBANPIPER_REASON_CODES } from '../integrations/providers/urbanpiper/types';
import { DEFAULT_WEEKLY_TIMINGS } from '../integrations/providers/urbanpiper/mappers/store.mapper';

const accountSchema = z.object({
  bizId: z.string().min(1),
  apiUsername: z.string().min(1),
  apiKey: z.string().min(1),
  env: z.enum(['SANDBOX', 'PRODUCTION']).default('SANDBOX'),
});

const storeSchema = z.object({
  id: z.string().optional(),
  refId: z.string().min(1).max(128),
  outletId: z.string().optional().nullable(),
  name: z.string().min(1),
  city: z.string().min(1),
  address: z.string().min(1),
  geoLatitude: z.number().optional().nullable(),
  geoLongitude: z.number().optional().nullable(),
  contactPhone: z.string().min(6),
  minPickupTime: z.number().int().positive().default(900),
  minDeliveryTime: z.number().int().positive().default(1800),
  active: z.boolean().default(true),
  orderingEnabled: z.boolean().default(true),
  platformData: z.array(
    z.object({
      platform: z.enum(['zomato', 'swiggy']),
      platformStoreId: z.string().min(1),
      url: z.string().optional().default(''),
    }),
  ).default([]),
});

const orderStatusSyncSchema = z.object({
  newStatus: z.enum(['Acknowledged', 'Food Ready', 'Dispatched', 'Completed', 'Cancelled']),
  reasonCode: z.enum(URBANPIPER_REASON_CODES).optional(),
  prepTimeMins: z.number().int().positive().optional(),
  riderName: z.string().optional(),
  riderPhone: z.string().optional(),
  unavailableItemRefIds: z.array(z.string()).optional(),
  turnOnAtEpochMs: z.number().int().optional(),
  swiggyDirectCancellation: z.boolean().optional(),
  acceptCustomerCancellation: z.boolean().optional(),
});

export async function getUrbanPiperStatus(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const [account, stores, events] = await Promise.all([
      prisma.urbanPiperAccount.findFirst({
        where: { OR: [{ restaurantId: restaurant.id }, { stores: { some: { restaurantId: restaurant.id } } }] },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.urbanPiperStore.findMany({
        where: { restaurantId: restaurant.id },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.urbanPiperEvent.findMany({
        where: { restaurantId: restaurant.id },
        orderBy: { createdAt: 'desc' },
        take: 40,
        select: {
          id: true,
          eventType: true,
          dedupeKey: true,
          status: true,
          attempts: true,
          lastError: true,
          processedAt: true,
          createdAt: true,
        },
      }),
    ]);

    let webhookTokenPreview: string | null = null;
    if (account) {
      try {
        webhookTokenPreview = maskSecret(decryptSecret(account.webhookTokenEncrypted));
      } catch {
        webhookTokenPreview = '***';
      }
    }

    res.json({
      success: true,
      data: {
        account: account
          ? {
              id: account.id,
              bizId: account.bizId,
              apiUsername: account.apiUsername,
              env: account.env,
              status: account.status,
              webhookTokenPreview,
              webhookRegisteredAt: account.webhookRegisteredAt,
              lastReconciledAt: account.lastReconciledAt,
            }
          : null,
        stores,
        events,
        metrics: urbanPiperMetrics,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function saveUrbanPiperAccount(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const parsed = accountSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(parsed.error.issues.map((i) => i.message).join(', '), 400, 'INVALID_INPUT');
    }

    const account = await urbanPiperService.upsertAccount({
      restaurantId: restaurant.id,
      ...parsed.data,
    });

    res.json({ success: true, data: { account } });
  } catch (err) {
    next(err);
  }
}

export async function rotateUrbanPiperWebhookToken(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const account = await prisma.urbanPiperAccount.findFirst({
      where: { restaurantId: restaurant.id },
    });
    if (!account) {
      throw new AppError('UrbanPiper account not found for this restaurant.', 404, 'ACCOUNT_NOT_FOUND');
    }
    const { webhookToken } = await urbanPiperService.rotateWebhookToken(account.bizId);
    res.json({ success: true, data: { webhookToken } });
  } catch (err) {
    next(err);
  }
}

export async function registerUrbanPiperWebhooks(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const publicBaseUrl = String(req.body?.publicBaseUrl || process.env.API_URL || '').trim();
    if (!publicBaseUrl) {
      throw new AppError('publicBaseUrl is required to register webhooks.', 400, 'MISSING_PUBLIC_URL');
    }
    const result = await urbanPiperService.registerWebhooks({
      restaurantId: restaurant.id,
      publicBaseUrl,
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

export async function upsertUrbanPiperStore(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const parsed = storeSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(parsed.error.issues.map((i) => i.message).join(', '), 400, 'INVALID_STORE');
    }

    const account = await prisma.urbanPiperAccount.findFirst({
      where: { restaurantId: restaurant.id, status: 'ACTIVE' },
    });
    if (!account) {
      throw new AppError('Configure UrbanPiper account credentials first.', 400, 'MISSING_ACCOUNT');
    }

    const d = parsed.data;
    const store = await prisma.urbanPiperStore.upsert({
      where: { refId: d.refId },
      update: {
        outletId: d.outletId || null,
        name: d.name,
        city: d.city,
        address: d.address,
        geoLatitude: d.geoLatitude ?? null,
        geoLongitude: d.geoLongitude ?? null,
        contactPhone: d.contactPhone,
        minPickupTime: d.minPickupTime,
        minDeliveryTime: d.minDeliveryTime,
        active: d.active,
        orderingEnabled: d.orderingEnabled,
        platformData: d.platformData as object[],
      },
      create: {
        restaurantId: restaurant.id,
        accountId: account.id,
        bizId: account.bizId,
        refId: d.refId,
        outletId: d.outletId || null,
        name: d.name,
        city: d.city,
        address: d.address,
        geoLatitude: d.geoLatitude ?? null,
        geoLongitude: d.geoLongitude ?? null,
        contactPhone: d.contactPhone,
        minPickupTime: d.minPickupTime,
        minDeliveryTime: d.minDeliveryTime,
        active: d.active,
        orderingEnabled: d.orderingEnabled,
        timings: DEFAULT_WEEKLY_TIMINGS as object,
        platformData: d.platformData as object[],
      },
    });

    res.json({ success: true, data: { store } });
  } catch (err) {
    next(err);
  }
}

export async function syncUrbanPiperStores(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const storeIds = Array.isArray(req.body?.storeIds) ? (req.body.storeIds as string[]) : undefined;
    const result = await urbanPiperService.syncStores(restaurant.id, storeIds);
    res.json({ success: result.ok, data: result });
  } catch (err) {
    next(err);
  }
}

export async function toggleUrbanPiperStore(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const refId = String(req.params.refId || '').trim();
    const platforms = Array.isArray(req.body?.platforms) ? (req.body.platforms as string[]) : ['zomato', 'swiggy'];
    const action = req.body?.action as
      | 'enable'
      | 'disable'
      | 'publish'
      | 'verify'
      | 'publish_timings'
      | 'publish_holiday_timings'
      | 'enable_busy_prep_mode'
      | 'enable_quiet_prep_mode';

    const result = await urbanPiperService.toggleStore({
      restaurantId: restaurant.id,
      locationRefId: refId,
      platforms,
      action,
      turnOnAtEpochMs: req.body?.turnOnAtEpochMs ? Number(req.body.turnOnAtEpochMs) : undefined,
      reasonCode: req.body?.reasonCode,
      reason: req.body?.reason,
    });

    if (!result.ok) {
      throw new AppError(result.message || 'Store toggle failed', 400, 'STORE_TOGGLE_FAILED');
    }
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

export async function pushUrbanPiperMenu(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const storeRefId = String(req.body?.storeRefId || '-1');
    const flush = Boolean(req.body?.confirmFullReset === true);
    const result = await urbanPiperService.pushMenu(restaurant.id, storeRefId, flush);

    if (!result.ok) {
      res.status(400).json({
        success: false,
        error: result.message || 'Menu push failed',
        validationErrors: result.validationErrors || [],
      });
      return;
    }

    // Trigger publish flow if requested and storeRefId is specific
    if (req.body?.autoPublish && storeRefId !== '-1') {
      await urbanPiperService.toggleStore({
        restaurantId: restaurant.id,
        locationRefId: storeRefId,
        platforms: Array.isArray(req.body?.platforms) ? req.body.platforms : ['zomato', 'swiggy'],
        action: 'publish',
      });
    }

    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

export async function toggleUrbanPiperItems(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const locationRefId = String(req.body?.locationRefId || '-1');
    const action = req.body?.action === 'disable' ? 'disable' : 'enable';
    const itemRefIds = Array.isArray(req.body?.itemRefIds) ? (req.body.itemRefIds as string[]) : undefined;
    const optionRefIds = Array.isArray(req.body?.optionRefIds) ? (req.body.optionRefIds as string[]) : undefined;
    const platforms = Array.isArray(req.body?.platforms) ? (req.body.platforms as string[]) : undefined;

    const result = await urbanPiperService.toggleItemAvailability({
      restaurantId: restaurant.id,
      locationRefId,
      action,
      itemRefIds,
      optionRefIds,
      platforms,
    });

    if (!result.ok) {
      throw new AppError(result.message || 'Item availability toggle failed', 400, 'ITEM_TOGGLE_FAILED');
    }
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

export async function syncUrbanPiperOrderStatus(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const orderId = String(req.params.id);
    const parsed = orderStatusSyncSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(parsed.error.issues.map((i) => i.message).join(', '), 400, 'INVALID_STATUS_PAYLOAD');
    }

    const result = await urbanPiperService.syncOrderStatus({
      restaurantId: restaurant.id,
      orderId,
      ...parsed.data,
    });

    if (!result.ok) {
      throw new AppError(result.message || 'Order status sync failed', 400, 'ORDER_STATUS_SYNC_FAILED');
    }
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}
