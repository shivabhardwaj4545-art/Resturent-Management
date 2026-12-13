import { encryptSecret, decryptSecret, generateWebhookToken, timingSafeTokenMatch } from '../src/integrations/crypto';
import { mapOrderPlacedToCreateInput, toPaise } from '../src/integrations/providers/urbanpiper/mappers/order.mapper';
import { buildUrbanPiperMenuPayload } from '../src/integrations/providers/urbanpiper/mappers/menu.mapper';
import { buildDedupeKey, isForwardTransition } from '../src/integrations/providers/urbanpiper/service';
import { orderPlacedPayloadSchema } from '../src/integrations/providers/urbanpiper/types';
import { markRateLimitLockout } from '../src/integrations/providers/urbanpiper/client';

describe('UrbanPiper POS-Partner Integration', () => {
  beforeAll(() => {
    process.env.CREDENTIAL_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  });

  test('encrypts and decrypts API keys with AES-256-GCM and verifies webhook tokens safely', () => {
    const secret = 'up_live_secret_key_998877';
    const encrypted = encryptSecret(secret);
    expect(encrypted).not.toContain(secret);
    expect(decryptSecret(encrypted)).toBe(secret);

    const token = generateWebhookToken(32);
    expect(token.length).toBe(64);
    expect(timingSafeTokenMatch(token, token)).toBe(true);
    expect(timingSafeTokenMatch('wrong_token', token)).toBe(false);
  });

  test('maps new Zomato order_placed payload with integer paise math and flags unknown item ref as UNMAPPED_ITEM', () => {
    const payload = orderPlacedPayloadSchema.parse({
      customer: { name: 'Riya', phone: '9999988888' },
      order: {
        details: {
          id: 'UP-1001',
          channel: 'zomato',
          order_type: 'delivery',
          order_subtotal: 199.5,
          order_total: 209.48,
          total_taxes: 9.98,
          taxes: [{ title: 'GST', rate: 5, value: 9.98, liability_on: 'merchant' }],
          charges: [],
          ext_platforms: [{ id: 'ZOM-555', name: 'zomato', delivery_type: 'aggregator' }],
          state: 'Placed',
          is_test_order: true,
        },
        items: [
          { merchant_id: 'item_1', title: 'Paneer Tikka', quantity: 1, price: 100.25 },
          { merchant_id: 'unknown_ref_99', title: 'Mystery Dish', quantity: 1, price: 99.25 },
        ],
        payment: [{ option: 'online', amount: 209.48 }],
      },
    });

    const mapped = mapOrderPlacedToCreateInput({
      restaurantId: 'rest_1',
      payload,
      menuItems: [{ id: 'item_1', name: 'Paneer Tikka', price: 100.25 }],
    });

    expect(mapped.hasUnmappedItems).toBe(true);
    expect(mapped.unmappedItemRefs).toEqual(['unknown_ref_99']);
    expect(mapped.createData.channel).toBe('ZOMATO');
    expect(mapped.createData.externalOrderId).toBe('ZOM-555');
    expect(mapped.createData.upOrderId).toBe('UP-1001');
    expect(mapped.createData.isTestOrder).toBe(true);
    expect(mapped.createData.subtotalPaise).toBe(toPaise(199.5));
    expect(mapped.createData.totalPaise).toBe(toPaise(209.48));
  });

  test('generates deterministic dedupeKey for duplicate webhook delivery', () => {
    const key1 = buildDedupeKey({
      bizId: 'biz_1',
      eventType: 'order_placed',
      payload: { order: { details: { id: 'UP-1', state: 'Placed', created: 1700000000 } } },
    });
    const key2 = buildDedupeKey({
      bizId: 'biz_1',
      eventType: 'order_placed',
      payload: { order: { details: { id: 'UP-1', state: 'Placed', created: 1700000000 } } },
    });
    expect(key1).toBe(key2);
  });

  test('enforces forward-only state transitions and rejects out-of-order status', () => {
    expect(isForwardTransition('Placed', 'Acknowledged')).toBe(true);
    expect(isForwardTransition('Acknowledged', 'Food Ready')).toBe(true);
    expect(isForwardTransition('Food Ready', 'Acknowledged')).toBe(false);
    expect(isForwardTransition('Cancelled', 'Food Ready')).toBe(false);
    expect(isForwardTransition('Completed', 'Dispatched')).toBe(false);
  });

  test('validates modified order fields and Swiggy can_reject_order flag in schema', () => {
    const modified = orderPlacedPayloadSchema.parse({
      order: {
        details: {
          id: 'UP-2002',
          channel: 'swiggy',
          modified_from: 'UP-2001',
          can_reject_order: false,
          ext_platforms: [{ id: 'SWG-2002', name: 'swiggy' }],
          state: 'Placed',
        },
        items: [{ merchant_id: 'item_1', title: 'Biryani', quantity: 1, price: 250 }],
      },
    });

    expect(modified.order.details.modified_from).toBe('UP-2001');
    expect(modified.order.details.can_reject_order).toBe(false);
  });

  test('menu mapper validates references and catches missing categories', () => {
    const { payload, validationErrors } = buildUrbanPiperMenuPayload({
      categories: [{ id: 'cat_1', name: 'Starters', parentId: null, sortOrder: 1 }],
      items: [
        {
          id: 'item_1',
          name: 'Veg Spring Roll',
          description: 'Crispy',
          price: 150,
          deliveryPrice: 170,
          image: null,
          categoryId: 'cat_missing',
          isVeg: true,
          isAvailable: true,
          gstRate: 5,
          variants: [],
          addOns: [],
        },
      ],
    });

    expect(payload.items[0].food_type).toBe(1);
    expect(payload.items[0].current_stock).toBe(-1);
    expect(validationErrors.some((e) => e.includes('cat_missing'))).toBe(true);
  });

  test('rate limit lockout helper records 429 lockout cleanly', () => {
    expect(() => markRateLimitLockout('biz_test:order_status', 60_000)).not.toThrow();
  });
});
