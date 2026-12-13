import { Request, Response, NextFunction } from 'express';
import { prisma } from '../../../lib/prisma';
import { AppError } from '../../../utils/AppError';
import { decryptSecret, redactLogPayload, timingSafeTokenMatch } from '../../crypto';
import { triggerUrbanPiperWorker } from '../../../jobs/urbanpiper.job';
import { buildDedupeKey, urbanPiperMetrics, urbanPiperService } from './service';
import {
  genericWebhookPayloadSchema,
  inventoryUpdatePayloadSchema,
  itemOrOptionTogglePayloadSchema,
  orderPlacedPayloadSchema,
  orderStatusUpdatePayloadSchema,
  riderStatusUpdatePayloadSchema,
  storeActionPayloadSchema,
  storeCreationPayloadSchema,
  URBANPIPER_WEBHOOK_EVENTS,
  UrbanPiperWebhookEventType,
} from './types';

function validatePayloadForEvent(eventType: UrbanPiperWebhookEventType, body: unknown) {
  switch (eventType) {
    case 'order_placed':
      return orderPlacedPayloadSchema.safeParse(body);
    case 'order_status_update':
      return orderStatusUpdatePayloadSchema.safeParse(body);
    case 'rider_status_update':
      return riderStatusUpdatePayloadSchema.safeParse(body);
    case 'store_creation':
      return storeCreationPayloadSchema.safeParse(body);
    case 'store_action':
      return storeActionPayloadSchema.safeParse(body);
    case 'inventory_update':
      return inventoryUpdatePayloadSchema.safeParse(body);
    case 'item_state_toggle':
    case 'option_state_toggle':
      return itemOrOptionTogglePayloadSchema.safeParse(body);
    default:
      return genericWebhookPayloadSchema.safeParse(body);
  }
}

export function createUrbanPiperWebhookHandler(fixedEventType?: UrbanPiperWebhookEventType) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const eventType = (fixedEventType || String(req.params.eventType || '').trim()) as UrbanPiperWebhookEventType;
      if (!URBANPIPER_WEBHOOK_EVENTS.includes(eventType)) {
        res.status(422).json({ success: false, error: `Unsupported UrbanPiper event type: ${eventType}` });
        return;
      }

      const bizId = String(req.headers['x-upr-biz-id'] || '').trim();
      if (!bizId) {
        res.status(401).json({ success: false, error: 'Missing X-UPR-Biz-Id header' });
        return;
      }

      const account = await prisma.urbanPiperAccount.findUnique({
        where: { bizId },
      });

      if (!account || account.status !== 'ACTIVE') {
        res.status(401).json({ success: false, error: 'Unknown or inactive UrbanPiper business ID' });
        return;
      }

      const incomingToken =
        (req.headers['x_api_token'] as string | undefined) ||
        (req.headers['x-api-token'] as string | undefined);
      const expectedToken = decryptSecret(account.webhookTokenEncrypted);

      if (!timingSafeTokenMatch(incomingToken, expectedToken)) {
        res.status(401).json({ success: false, error: 'Invalid webhook authentication token' });
        return;
      }

      const parsed = validatePayloadForEvent(eventType, req.body);
      if (!parsed.success) {
        // 422 is NOT retried by UrbanPiper — use only for permanently invalid payloads
        res.status(422).json({
          success: false,
          error: 'Invalid webhook payload schema',
          details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
        });
        return;
      }

      urbanPiperMetrics.eventsReceived += 1;

      const bodyObj = parsed.data as Record<string, unknown>;
      const dedupeKey = buildDedupeKey({ bizId, eventType, payload: bodyObj });

      // Idempotency check: duplicates return 2xx and do nothing
      const existingEvent = await prisma.urbanPiperEvent.findUnique({
        where: { dedupeKey },
      });
      if (existingEvent) {
        if (eventType === 'order_placed') {
          const parsedOrder = orderPlacedPayloadSchema.parse(bodyObj);
          const existingOrder = await prisma.order.findFirst({
            where: { upOrderId: parsedOrder.order.details.id, deletedAt: null },
            select: { id: true },
          });
          res.status(200).json({ order_ref_id: existingOrder?.id || existingEvent.id, deduplicated: true });
          return;
        }
        res.status(200).json({ success: true, deduplicated: true });
        return;
      }

      // Resolve restaurantId from store merchant_ref_id / location_ref_id or account.restaurantId
      let restaurantId: string | null = account.restaurantId;
      const storeRef =
        (eventType === 'order_placed'
          ? (bodyObj.order as { store?: { merchant_ref_id?: string }; details?: { merchant_ref_id?: string } })?.store?.merchant_ref_id ||
            (bodyObj.order as { details?: { merchant_ref_id?: string } })?.details?.merchant_ref_id
          : (bodyObj.location_ref_id as string | undefined) || (bodyObj.store_ref_id as string | undefined)) || null;

      if (storeRef) {
        const upStore = await prisma.urbanPiperStore.findUnique({
          where: { refId: storeRef },
          select: { restaurantId: true },
        });
        if (upStore) restaurantId = upStore.restaurantId;
      }

      let orderRefId: string | null = null;
      if (eventType === 'order_placed') {
        if (!restaurantId) {
          res.status(422).json({ success: false, error: 'Unable to resolve restaurant for store merchant_ref_id' });
          return;
        }
        const persisted = await urbanPiperService.persistOrderPlaced({
          restaurantId,
          payload: orderPlacedPayloadSchema.parse(bodyObj),
        });
        orderRefId = persisted.orderId;
      }

      // Persist event & enqueue async job durably before returning 2xx
      const event = await prisma.urbanPiperEvent.create({
        data: {
          restaurantId,
          bizId,
          eventType,
          dedupeKey,
          payload: bodyObj as object,
          headers: redactLogPayload(req.headers) as object,
          status: 'RECEIVED',
        },
      });

      await prisma.urbanPiperJob.create({
        data: {
          eventId: event.id,
          restaurantId,
          bizId,
          eventType,
          status: 'PENDING',
        },
      });

      await prisma.integrationLog.create({
        data: {
          restaurantId: restaurantId || 'PARTNER',
          provider: 'URBANPIPER',
          direction: 'INBOUND_WEBHOOK',
          endpoint: `/webhooks/urbanpiper/${eventType}`,
          statusCode: 200,
          requestRedacted: redactLogPayload(bodyObj) as object,
          responseRedacted: orderRefId ? { order_ref_id: orderRefId } : { accepted: true },
        },
      });

      triggerUrbanPiperWorker();

      if (eventType === 'order_placed' && orderRefId) {
        res.status(200).json({ order_ref_id: orderRefId });
        return;
      }
      res.status(200).json({ success: true, eventId: event.id });
    } catch (err) {
      if (err instanceof AppError) {
        next(err);
        return;
      }
      next(err);
    }
  };
}
