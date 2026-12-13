import { prisma } from '../../../lib/prisma';
import { logger } from '../../../utils/logger';
import { emitNewOrder, emitNotification, emitOrderStatusUpdate } from '../../../services/socket.service';
import {
  IntegrationProvider,
  ProviderItemAvailabilityInput,
  ProviderOrderStatusInput,
  ProviderStoreToggleInput,
} from '../../types';
import { encryptSecret, generateWebhookToken, hashToken, maskSecret } from '../../crypto';
import { resolveAccountForRestaurant, urbanPiperClient, UrbanPiperClientConfig } from './client';
import { buildUrbanPiperMenuPayload } from './mappers/menu.mapper';
import { mapOrderPlacedToCreateInput, mapUrbanPiperStateToOrderStatus } from './mappers/order.mapper';
import { mapStoreToUrbanPiperPayload, StorePlatformEntry } from './mappers/store.mapper';
import {
  inventoryUpdatePayloadSchema,
  itemOrOptionTogglePayloadSchema,
  OrderPlacedPayload,
  orderPlacedPayloadSchema,
  orderStatusUpdatePayloadSchema,
  riderStatusUpdatePayloadSchema,
  storeActionPayloadSchema,
  storeCreationPayloadSchema,
  URBANPIPER_REASON_CODES,
  URBANPIPER_WEBHOOK_EVENTS,
  UrbanPiperWebhookEventType,
} from './types';

// Forward-only state rank
const STATE_RANK: Record<string, number> = {
  Placed: 1,
  Acknowledged: 2,
  Confirmed: 3,
  'Food Ready': 4,
  Dispatched: 5,
  Completed: 6,
  Cancelled: 99,
};

// Simple in-memory metrics for observability
export const urbanPiperMetrics = {
  eventsReceived: 0,
  eventsProcessed: 0,
  eventsFailed: 0,
  lastOrderAckLatencyMs: 0,
};

export function isForwardTransition(currentUpState: string | undefined, nextUpState: string): boolean {
  if (!currentUpState) return true;
  if (currentUpState === 'Cancelled' || currentUpState === 'Completed') return false;
  const curRank = STATE_RANK[currentUpState] ?? 0;
  const nextRank = STATE_RANK[nextUpState] ?? 0;
  return nextRank > curRank;
}

export function buildDedupeKey(params: {
  bizId: string;
  eventType: string;
  payload: Record<string, unknown>;
}): string {
  const { bizId, eventType, payload } = params;
  const orderObj = payload.order as Record<string, unknown> | undefined;
  const detailsObj = orderObj?.details as Record<string, unknown> | undefined;
  const ref =
    detailsObj?.id ??
    payload.order_id ??
    payload.reference ??
    payload.reference_id ??
    payload.location_ref_id ??
    'noref';
  const newState =
    (payload.new_state as string | undefined) ??
    (detailsObj?.state as string | undefined) ??
    (payload.action as string | undefined) ??
    (payload.status as string | undefined) ??
    'none';
  const ts =
    (payload.timestamp as string | number | undefined) ??
    (detailsObj?.created as string | number | undefined) ??
    '0';

  return `${bizId}:${eventType}:${String(ref)}:${String(newState)}:${String(ts)}`;
}

export class UrbanPiperService implements IntegrationProvider {
  readonly providerKey = 'URBANPIPER';

  async upsertAccount(params: {
    restaurantId?: string | null;
    bizId: string;
    apiUsername: string;
    apiKey: string;
    env: 'SANDBOX' | 'PRODUCTION';
  }) {
    const existing = await prisma.urbanPiperAccount.findUnique({ where: { bizId: params.bizId } });
    const webhookToken = existing ? undefined : generateWebhookToken(32);

    const account = await prisma.urbanPiperAccount.upsert({
      where: { bizId: params.bizId },
      update: {
        restaurantId: params.restaurantId ?? existing?.restaurantId ?? null,
        apiUsername: params.apiUsername,
        apiKeyEncrypted: encryptSecret(params.apiKey),
        env: params.env,
        status: 'ACTIVE',
      },
      create: {
        restaurantId: params.restaurantId ?? null,
        bizId: params.bizId,
        apiUsername: params.apiUsername,
        apiKeyEncrypted: encryptSecret(params.apiKey),
        webhookTokenHash: hashToken(webhookToken!),
        webhookTokenEncrypted: encryptSecret(webhookToken!),
        env: params.env,
        status: 'ACTIVE',
      },
    });

    return {
      id: account.id,
      bizId: account.bizId,
      apiUsername: account.apiUsername,
      apiKeyMasked: maskSecret(params.apiKey),
      env: account.env,
      status: account.status,
    };
  }

  async rotateWebhookToken(bizId: string): Promise<{ webhookToken: string }> {
    const newToken = generateWebhookToken(32);
    await prisma.urbanPiperAccount.update({
      where: { bizId },
      data: {
        webhookTokenHash: hashToken(newToken),
        webhookTokenEncrypted: encryptSecret(newToken),
      },
    });
    return { webhookToken: newToken };
  }

  async registerWebhooks(params: {
    restaurantId: string;
    publicBaseUrl: string;
  }): Promise<{ registered: string[]; failed: Array<{ event: string; error: string }> }> {
    const config = await resolveAccountForRestaurant(params.restaurantId);
    const account = await prisma.urbanPiperAccount.findUnique({ where: { bizId: config.bizId } });
    if (!account) throw new Error('UrbanPiper account not found');

    const { decryptSecret } = await import('../../crypto');
    const webhookToken = decryptSecret(account.webhookTokenEncrypted);

    const registered: string[] = [];
    const failed: Array<{ event: string; error: string }> = [];
    const base = params.publicBaseUrl.replace(/\/+$/, '');

    for (const eventType of URBANPIPER_WEBHOOK_EVENTS) {
      const res = await urbanPiperClient.request({
        config,
        method: 'POST',
        path: '/external/api/v1/webhooks/',
        rateBucket: { key: 'webhooks', maxRequests: 5, windowMs: 60_000 },
        correlationId: `wh_reg_${eventType}`,
        body: {
          active: true,
          event_type: eventType,
          url: `${base}/api/v1/webhooks/urbanpiper/${eventType}`,
          headers: {
            x_api_token: webhookToken,
          },
          retrial_interval_units: 'seconds',
        },
      });

      if (res.ok) {
        registered.push(eventType);
      } else {
        failed.push({ event: eventType, error: res.message || `HTTP ${res.statusCode}` });
      }
    }

    if (registered.length > 0) {
      await prisma.urbanPiperAccount.update({
        where: { id: account.id },
        data: { webhookRegisteredAt: new Date() },
      });
    }

    return { registered, failed };
  }

  async syncStores(restaurantId: string, storeIds?: string[]) {
    const config = await resolveAccountForRestaurant(restaurantId);
    const stores = await prisma.urbanPiperStore.findMany({
      where: {
        restaurantId,
        ...(storeIds && storeIds.length > 0 ? { id: { in: storeIds } } : {}),
      },
    });

    if (stores.length === 0) {
      return { ok: false, message: 'No UrbanPiper stores configured for this restaurant.' };
    }
    if (stores.length > 5000) {
      throw new Error('Maximum 5000 stores allowed per UrbanPiper store sync request');
    }

    const payload = {
      stores: stores.map((s) => mapStoreToUrbanPiperPayload(s)),
    };

    const res = await urbanPiperClient.request<{ reference?: string }>({
      config,
      method: 'POST',
      path: '/external/api/v1/stores/',
      body: payload,
      rateBucket: { key: 'stores', maxRequests: 20, windowMs: 60_000 },
      correlationId: `stores_${restaurantId}`,
      noRetryOn400: true,
    });

    const reference = res.data?.reference || null;
    await prisma.urbanPiperStore.updateMany({
      where: { id: { in: stores.map((s) => s.id) } },
      data: {
        syncStatus: res.ok ? 'PENDING' : 'FAILED',
        lastSyncRef: reference,
        lastSyncError: res.ok ? null : res.message || `HTTP ${res.statusCode}`,
      },
    });

    return {
      ok: res.ok,
      reference,
      message: res.message,
      statusCode: res.statusCode,
    };
  }

  async pushMenu(
    restaurantId: string,
    storeRefId: string,
    flush = false,
  ): Promise<{ ok: boolean; reference?: string; validationErrors?: string[]; message?: string }> {
    const config = await resolveAccountForRestaurant(restaurantId);
    const [categories, items] = await Promise.all([
      prisma.menuCategory.findMany({
        where: { restaurantId },
        orderBy: { sortOrder: 'asc' },
      }),
      prisma.menuItem.findMany({
        where: { restaurantId, deletedAt: null },
        include: { variants: true, addOns: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    const { payload, validationErrors } = buildUrbanPiperMenuPayload({
      categories,
      items,
    });

    if (validationErrors.length > 0) {
      return { ok: false, validationErrors, message: 'Menu pre-push validation failed' };
    }

    const bodyToSend = flush
      ? { ...payload, flush_categories: true, flush_items: true, flush_option_groups: true, flush_options: true }
      : payload;

    const targetRef = storeRefId || '-1';
    const res = await urbanPiperClient.request<{ reference?: string }>({
      config,
      method: 'POST',
      path: `/external/api/v1/inventory/locations/${encodeURIComponent(targetRef)}/`,
      body: bodyToSend,
      // Throttle: 1 request per 5 seconds
      rateBucket: { key: 'menu_push', maxRequests: 1, windowMs: 5_000 },
      correlationId: `menu_${restaurantId}_${targetRef}`,
    });

    return {
      ok: res.ok,
      reference: res.data?.reference,
      message: res.message,
    };
  }

  async syncOrderStatus(input: ProviderOrderStatusInput): Promise<{ ok: boolean; reference?: string; message?: string }> {
    const order = await prisma.order.findFirst({
      where: { id: input.orderId, restaurantId: input.restaurantId, deletedAt: null },
    });
    if (!order || !order.upOrderId) {
      return { ok: false, message: 'Order does not have an UrbanPiper order ID (upOrderId).' };
    }

    const extras = (order.aggregatorExtras as Record<string, unknown>) || {};
    const currentUpState = typeof extras.upState === 'string' ? extras.upState : undefined;

    if (!isForwardTransition(currentUpState, input.newStatus)) {
      return { ok: false, message: `Cannot transition backwards from ${currentUpState} to ${input.newStatus}` };
    }

    // In India, aggregator-delivered orders can only be marked Completed by the aggregator.
    const isAggregatorDelivered =
      (order.channel === 'ZOMATO' || order.channel === 'SWIGGY') &&
      order.platformDeliveryType !== 'self';
    if (input.newStatus === 'Completed' && isAggregatorDelivered) {
      return {
        ok: false,
        message: 'Aggregator-delivered orders cannot be marked Completed by POS; only Zomato/Swiggy marks Completed.',
      };
    }

    // Swiggy direct cancellation guard
    if (input.newStatus === 'Cancelled' && order.channel === 'SWIGGY') {
      const canReject = Boolean(extras.canRejectOrder);
      if (input.swiggyDirectCancellation && !canReject) {
        return {
          ok: false,
          message: 'Swiggy order does not allow direct cancellation (can_reject_order=false).',
        };
      }
    }

    const config = await resolveAccountForRestaurant(input.restaurantId);
    const extra: Record<string, unknown> = {};

    if (input.newStatus === 'Acknowledged' && input.prepTimeMins !== undefined) {
      const prepObj = extras.prepTime as { adjustable?: boolean } | undefined;
      if (prepObj?.adjustable) {
        extra.prep_time_mins = input.prepTimeMins;
      }
    }

    if (input.newStatus === 'Dispatched' && order.platformDeliveryType === 'self') {
      if (input.riderName) extra.rider_name = input.riderName;
      // Docs table notes extra.rider_phone while sample uses rider_phone_number.
      // TODO(confirm with pos.support@urbanpiper.com): confirm canonical field between rider_phone and rider_phone_number in sandbox.
      if (input.riderPhone) extra.rider_phone = input.riderPhone;
    }

    if (input.newStatus === 'Cancelled') {
      const reasonCode =
        input.reasonCode && (URBANPIPER_REASON_CODES as readonly string[]).includes(input.reasonCode)
          ? input.reasonCode
          : 'unspecified';
      if (reasonCode === 'item_out_of_stock' && input.unavailableItemRefIds?.length) {
        extra.unavailable = {
          item_ref_ids: input.unavailableItemRefIds,
          ...(input.turnOnAtEpochMs ? { turn_on_at: input.turnOnAtEpochMs } : {}),
        };
      }
      if (order.channel === 'SWIGGY' && extras.canRejectOrder === true) {
        extra.swiggy_direct_cancellation = true;
      }
      if (order.channel === 'ZOMATO' && input.acceptCustomerCancellation !== undefined) {
        extra.accept_customer_cancellation = input.acceptCustomerCancellation;
      }
    }

    const buildBody = (statusToSend: string) => ({
      new_status: statusToSend,
      ...(input.reasonCode ? { reason_code: input.reasonCode } : {}),
      ...(Object.keys(extra).length > 0 ? { extra } : {}),
    });

    const startMs = Date.now();
    let res = await urbanPiperClient.request<{ reference?: string }>({
      config,
      method: 'PUT',
      path: `/external/api/v1/orders/${encodeURIComponent(order.upOrderId)}/status/`,
      body: buildBody(input.newStatus),
      rateBucket: { key: 'order_status', maxRequests: 100, windowMs: 60_000 },
      correlationId: order.upOrderId,
      noRetryOn400: order.channel === 'SWIGGY' && input.newStatus === 'Cancelled',
    });

    if (input.newStatus === 'Acknowledged') {
      urbanPiperMetrics.lastOrderAckLatencyMs = Date.now() - startMs;
    }

    // Handle specific UrbanPiper err_code values
    if (!res.ok && res.errCode === 'err_order_already_in_status') {
      return { ok: true, message: 'Order already in requested status (idempotent).' };
    }

    if (!res.ok && res.errCode === 'err_order_missing_ack' && input.newStatus !== 'Acknowledged') {
      const ackRes = await urbanPiperClient.request({
        config,
        method: 'PUT',
        path: `/external/api/v1/orders/${encodeURIComponent(order.upOrderId)}/status/`,
        body: { new_status: 'Acknowledged' },
        rateBucket: { key: 'order_status', maxRequests: 100, windowMs: 60_000 },
        correlationId: order.upOrderId,
      });
      if (ackRes.ok) {
        res = await urbanPiperClient.request({
          config,
          method: 'PUT',
          path: `/external/api/v1/orders/${encodeURIComponent(order.upOrderId)}/status/`,
          body: buildBody(input.newStatus),
          rateBucket: { key: 'order_status', maxRequests: 100, windowMs: 60_000 },
          correlationId: order.upOrderId,
        });
      }
    }

    if (res.ok) {
      await prisma.order.update({
        where: { id: order.id },
        data: {
          aggregatorExtras: { ...extras, upState: input.newStatus } as object,
        },
      });
    }

    return {
      ok: res.ok,
      reference: res.data?.reference,
      message: res.message || res.errCode,
    };
  }

  async toggleStore(input: ProviderStoreToggleInput): Promise<{ ok: boolean; reference?: string; message?: string }> {
    if (input.action === 'disable' && input.turnOnAtEpochMs !== undefined) {
      const deltaMs = input.turnOnAtEpochMs - Date.now();
      const fiveMins = 5 * 60 * 1000;
      const thirtyDays = 30 * 24 * 60 * 60 * 1000;
      if (deltaMs < fiveMins || deltaMs > thirtyDays) {
        return {
          ok: false,
          message: 'turn_on_at for store disable must be between 5 minutes and 30 days in the future.',
        };
      }
    }

    const config = await resolveAccountForRestaurant(input.restaurantId);
    const res = await urbanPiperClient.request<{ reference?: string }>({
      config,
      method: 'POST',
      path: '/hub/api/v1/location/',
      body: {
        location_ref_id: input.locationRefId,
        platforms: input.platforms,
        action: input.action,
        ...(input.turnOnAtEpochMs ? { turn_on_at: input.turnOnAtEpochMs } : {}),
        ...(input.reasonCode ? { reason_code: input.reasonCode } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
      },
      rateBucket: { key: 'store_toggle', maxRequests: 20, windowMs: 60_000 },
      correlationId: `store_toggle_${input.locationRefId}`,
    });

    return { ok: res.ok, reference: res.data?.reference, message: res.message };
  }

  async toggleItemAvailability(
    input: ProviderItemAvailabilityInput,
  ): Promise<{ ok: boolean; reference?: string; message?: string }> {
    const config = await resolveAccountForRestaurant(input.restaurantId);
    const res = await urbanPiperClient.request<{ reference?: string }>({
      config,
      method: 'POST',
      path: '/hub/api/v1/items/',
      body: {
        location_ref_id: input.locationRefId,
        action: input.action,
        ...(input.itemRefIds?.length ? { item_ref_ids: input.itemRefIds } : {}),
        ...(input.optionRefIds?.length ? { option_ref_ids: input.optionRefIds } : {}),
        ...(input.platforms?.length ? { platforms: input.platforms } : {}),
      },
      rateBucket: { key: 'item_toggle', maxRequests: 20, windowMs: 60_000 },
      correlationId: `item_toggle_${input.locationRefId}`,
    });

    return { ok: res.ok, reference: res.data?.reference, message: res.message };
  }

  // Persist order_placed immediately so we can return {"order_ref_id": order.id} in the webhook response
  async persistOrderPlaced(params: {
    restaurantId: string;
    payload: OrderPlacedPayload;
  }): Promise<{ orderId: string; hasUnmappedItems: boolean; unmappedItemRefs: string[] }> {
    const { restaurantId, payload } = params;
    const upOrderId = payload.order.details.id;

    const existing = await prisma.order.findFirst({
      where: { restaurantId, upOrderId, deletedAt: null },
      select: { id: true, hasUnmappedItems: true },
    });
    if (existing) {
      return { orderId: existing.id, hasUnmappedItems: existing.hasUnmappedItems, unmappedItemRefs: [] };
    }

    const menuItems = await prisma.menuItem.findMany({
      where: { restaurantId, deletedAt: null },
      orderBy: [{ isAvailable: 'desc' }, { createdAt: 'asc' }],
      select: { id: true, name: true, price: true },
    });

    if (menuItems.length === 0) {
      throw new Error(`Restaurant ${restaurantId} has no menu items to receive order ${upOrderId}`);
    }

    const mapped = mapOrderPlacedToCreateInput({ restaurantId, payload, menuItems });
    const created = await prisma.order.create({
      data: {
        ...mapped.createData,
        hasUnmappedItems: mapped.hasUnmappedItems,
      },
    });

    // If modified_from is set, link original order's modifiedTo
    if (payload.order.details.modified_from) {
      await prisma.order.updateMany({
        where: { restaurantId, upOrderId: String(payload.order.details.modified_from) },
        data: { modifiedTo: upOrderId },
      });
    }

    return {
      orderId: created.id,
      hasUnmappedItems: mapped.hasUnmappedItems,
      unmappedItemRefs: mapped.unmappedItemRefs,
    };
  }

  async processEvent(eventId: string): Promise<void> {
    const event = await prisma.urbanPiperEvent.findUnique({ where: { id: eventId } });
    if (!event || event.status === 'PROCESSED') return;

    const eventType = event.eventType as UrbanPiperWebhookEventType;
    const payload = event.payload as Record<string, unknown>;

    try {
      if (eventType === 'order_placed') {
        const parsed = orderPlacedPayloadSchema.parse(payload);
        const restaurantId = event.restaurantId;
        if (restaurantId) {
          const order = await prisma.order.findFirst({
            where: { restaurantId, upOrderId: parsed.order.details.id, deletedAt: null },
            include: { items: { include: { menuItem: { select: { name: true, image: true } } } } },
          });
          if (order) {
            const rest = await prisma.restaurant.findUnique({
              where: { id: restaurantId },
              select: { ownerId: true },
            });
            await emitNewOrder(restaurantId, order, rest?.ownerId);
            if (order.hasUnmappedItems && rest?.ownerId) {
              emitNotification(rest.ownerId, {
                type: 'UNMAPPED_ITEM',
                title: `Unmapped items in ${order.channel} order #${order.orderNumber}`,
                message: 'Some aggregator items did not match local menu ref_ids. Please review.',
                orderId: order.id,
              });
            }
          }
        }
      } else if (eventType === 'order_status_update') {
        const parsed = orderStatusUpdatePayloadSchema.parse(payload);
        const order = await prisma.order.findFirst({
          where: {
            ...(event.restaurantId ? { restaurantId: event.restaurantId } : {}),
            upOrderId: parsed.order_id,
            deletedAt: null,
          },
        });
        if (order) {
          const extras = (order.aggregatorExtras as Record<string, unknown>) || {};
          const currentUpState = typeof extras.upState === 'string' ? extras.upState : undefined;
          const isModifiedCancel =
            parsed.new_state === 'Cancelled' && Boolean(parsed.additional_info?.is_modified);
          const isCustomerCancelled =
            parsed.new_state.toLowerCase() === 'customer_cancelled' ||
            Boolean(parsed.additional_info?.customer_cancelled);

          if (isCustomerCancelled) {
            await prisma.order.update({
              where: { id: order.id },
              data: {
                aggregatorExtras: {
                  ...extras,
                  customerCancelledPending: true,
                  customerCancelledTimeoutSecs: parsed.additional_info?.timeout_secs ?? 60,
                  customerCancelledAt: new Date().toISOString(),
                  fromAggregator: parsed.from_aggregator,
                  reasonCode: parsed.reason_code ?? 'customer_cancelled',
                } as object,
              },
            });
            emitOrderStatusUpdate(order.id, order.restaurantId, {
              orderId: order.id,
              status: order.status,
              updatedAt: new Date().toISOString(),
            });
          } else if (isForwardTransition(currentUpState, parsed.new_state)) {
            const nextLocalStatus = isModifiedCancel
              ? order.status
              : mapUrbanPiperStateToOrderStatus(parsed.new_state);

            await prisma.order.update({
              where: { id: order.id },
              data: {
                status: nextLocalStatus as 'PENDING' | 'CONFIRMED' | 'READY' | 'ON_THE_WAY' | 'DELIVERED' | 'CANCELLED',
                modifiedTo: parsed.additional_info?.modified_to
                  ? String(parsed.additional_info.modified_to)
                  : order.modifiedTo,
                nextStates: parsed.next_states.length > 0
                  ? parsed.next_states
                  : parsed.next_state
                    ? [parsed.next_state]
                    : (order.nextStates as object) ?? undefined,
                aggregatorExtras: {
                  ...extras,
                  upState: isModifiedCancel ? 'Modified' : parsed.new_state,
                  isModified: isModifiedCancel || Boolean(extras.isModified),
                  fromAggregator: parsed.from_aggregator,
                  reasonCode: parsed.reason_code ?? null,
                } as object,
              },
            });
            emitOrderStatusUpdate(order.id, order.restaurantId, {
              orderId: order.id,
              status: nextLocalStatus,
              updatedAt: new Date().toISOString(),
            });
          }
        }
      } else if (eventType === 'rider_status_update') {
        const parsed = riderStatusUpdatePayloadSchema.parse(payload);
        const order = await prisma.order.findFirst({
          where: {
            ...(event.restaurantId ? { restaurantId: event.restaurantId } : {}),
            upOrderId: parsed.order_id,
            deletedAt: null,
          },
        });
        if (order) {
          const riderName =
            parsed.delivery_info?.rider_name ||
            parsed.delivery_info?.delivery_person_details?.name ||
            parsed.rider_name ||
            order.riderName;
          const riderPhone =
            parsed.delivery_info?.rider_phone ||
            parsed.delivery_info?.rider_phone_number ||
            parsed.delivery_info?.delivery_person_details?.phone ||
            parsed.rider_phone ||
            order.riderPhone;
          const riderStatus =
            parsed.delivery_info?.current_state ||
            parsed.delivery_info?.status ||
            parsed.status ||
            order.riderStatus;

          await prisma.order.update({
            where: { id: order.id },
            data: { riderName, riderPhone, riderStatus },
          });
          emitOrderStatusUpdate(order.id, order.restaurantId, {
            orderId: order.id,
            status: order.status,
            updatedAt: new Date().toISOString(),
          });
        }
      } else if (eventType === 'store_creation') {
        const parsed = storeCreationPayloadSchema.parse(payload);
        for (const s of parsed.stores) {
          if (!s.ref_id) continue;
          const hasErr = Boolean(s.upipr_status?.error || s.upipr_status?.err_msg);
          await prisma.urbanPiperStore.updateMany({
            where: { refId: s.ref_id },
            data: {
              upStoreId: s.upipr_status?.id ? String(s.upipr_status.id) : undefined,
              syncStatus: hasErr ? 'FAILED' : 'SYNCED',
              lastSyncError: s.upipr_status?.err_msg || null,
            },
          });
        }
      } else if (eventType === 'store_action') {
        const parsed = storeActionPayloadSchema.parse(payload);
        if (parsed.location_ref_id) {
          const store = await prisma.urbanPiperStore.findUnique({
            where: { refId: parsed.location_ref_id },
          });
          if (store) {
            const currentLive = (store.liveStatusPerPlatform as Record<string, unknown>) || {};
            currentLive[parsed.platform.toLowerCase()] = {
              action: parsed.action,
              status: parsed.status,
              actionSrc: parsed.action_src || 'pos',
              editable: parsed.editable,
              message: parsed.message || null,
              updatedAt: new Date().toISOString(),
            };
            await prisma.urbanPiperStore.update({
              where: { id: store.id },
              data: { liveStatusPerPlatform: currentLive as object },
            });
          }
        }
      } else if (eventType === 'inventory_update') {
        const parsed = inventoryUpdatePayloadSchema.parse(payload);
        logger.info(`[UrbanPiper] inventory_update ref=${parsed.reference || 'n/a'} errors=${parsed.errors.length}`);
      } else if (eventType === 'item_state_toggle' || eventType === 'option_state_toggle') {
        const parsed = itemOrOptionTogglePayloadSchema.parse(payload);
        if (eventType === 'item_state_toggle' && parsed.item_ref_ids.length > 0 && parsed.action) {
          await prisma.menuItem.updateMany({
            where: {
              id: { in: parsed.item_ref_ids },
              ...(event.restaurantId ? { restaurantId: event.restaurantId } : {}),
            },
            data: { isAvailable: parsed.action === 'enable' },
          });
        }
      }

      await prisma.urbanPiperEvent.update({
        where: { id: event.id },
        data: {
          status: 'PROCESSED',
          attempts: { increment: 1 },
          processedAt: new Date(),
          lastError: null,
        },
      });
      urbanPiperMetrics.eventsProcessed += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Processing failed';
      await prisma.urbanPiperEvent.update({
        where: { id: event.id },
        data: {
          status: 'FAILED',
          attempts: { increment: 1 },
          lastError: msg,
        },
      });
      urbanPiperMetrics.eventsFailed += 1;
      throw err;
    }
  }

  // Reconciliation using Webhook Order Retry API
  // TODO(confirm with pos.support@urbanpiper.com): verify exact query/body parameters for /external/api/v1/orders/retry/ in production.
  async reconcileMissedOrders(hoursBack = 2): Promise<void> {
    const accounts = await prisma.urbanPiperAccount.findMany({ where: { status: 'ACTIVE' } });
    const sinceEpoch = Math.floor((Date.now() - hoursBack * 3600 * 1000) / 1000);

    for (const acc of accounts) {
      try {
        const { decryptSecret } = await import('../../crypto');
        const config: UrbanPiperClientConfig = {
          bizId: acc.bizId,
          apiUsername: acc.apiUsername,
          apiKey: decryptSecret(acc.apiKeyEncrypted),
          baseUrl: (await import('./client')).getUrbanPiperBaseUrl(acc.env),
          restaurantId: acc.restaurantId,
        };

        await urbanPiperClient.request({
          config,
          method: 'POST',
          path: '/external/api/v1/orders/retry/',
          body: {
            from_ts: sinceEpoch,
            event_type: 'order_placed',
          },
          rateBucket: { key: 'reconcile', maxRequests: 5, windowMs: 60_000 },
          correlationId: `reconcile_${acc.bizId}`,
        });

        await prisma.urbanPiperAccount.update({
          where: { id: acc.id },
          data: { lastReconciledAt: new Date() },
        });
      } catch (err) {
        logger.warn(`[UrbanPiper] Reconciliation failed for bizId=${acc.bizId}:`, err);
      }
    }
  }
}

export const urbanPiperService = new UrbanPiperService();
