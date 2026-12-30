const mockPrisma: any = {
  restaurant: { findFirst: jest.fn(), update: jest.fn() },
  user: { findUnique: jest.fn() },
  subscriptionPlan: { findFirst: jest.fn() },
  restaurantSubscription: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findUniqueOrThrow: jest.fn(),
    create: jest.fn(),
    updateMany: jest.fn(),
  },
  subscriptionTransaction: { create: jest.fn() },
  subscriptionAuditLog: { create: jest.fn(), findFirst: jest.fn() },
  notification: { create: jest.fn() },
  $transaction: jest.fn(),
};
const razorpay = {
  createRazorpayOrder: jest.fn(),
  isRazorpayOrderPaid: jest.fn(),
  fetchRazorpaySubscription: jest.fn(),
  cancelRazorpaySubscription: jest.fn(),
  verifyRazorpayCheckoutPayment: jest.fn(),
  verifyRazorpayWebhookSignature: jest.fn(),
};

jest.mock('../src/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('../src/services/payment.razorpay.service', () => ({
  ...jest.requireActual('../src/services/payment.razorpay.service'),
  ...razorpay,
}));
jest.mock('../src/services/redis.service', () => ({
  cacheGet: jest.fn(), cacheSet: jest.fn(), cacheDel: jest.fn(), cacheDelPattern: jest.fn(),
}));

import {
  createOwnerSubscriptionOrder,
  refreshOwnerSubscriptionCheckout,
  verifyOwnerSubscriptionPayment,
} from '../src/controllers/owner.controller';
import { handleRazorpayWebhook } from '../src/controllers/webhook.controller';

const DAY = 24 * 60 * 60 * 1000;
const restaurant = { id: 'restaurant_1', name: 'Upstates', slug: 'upstates', featureFlags: {} };
const plan = { id: 'plan_1', name: 'Restaurant Pro', price: 1499, platformType: 'RESTAURANT' };
const starts = new Date();
const pendingOrder = {
  id: 'sub_local', restaurantId: restaurant.id, planId: plan.id, plan, amount: 1499,
  status: 'PENDING', paymentStatus: 'PENDING', isActive: false, billingCycle: 'MONTHLY',
  startsAt: starts, expiresAt: new Date(starts.getTime() + 30 * DAY),
  razorpayOrderId: 'order_1', razorpaySubscriptionId: null, razorpayPaymentId: null,
};
const days = (date: Date) => Math.round((date.getTime() - Date.now()) / DAY);

async function call(handler: any, req: object) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const next = jest.fn();
  await handler({ user: { id: 'owner_1', role: 'OWNER' }, headers: {}, params: {}, body: {}, query: {}, ...req }, res, next);
  return { data: res.json.mock.calls[0]?.[0]?.data, res, next };
}

beforeEach(() => {
  jest.resetAllMocks();
  mockPrisma.restaurant.findFirst.mockResolvedValue(restaurant);
  mockPrisma.user.findUnique.mockResolvedValue({ name: 'Owner', email: 'o@example.com', phone: '9876543210' });
  mockPrisma.subscriptionPlan.findFirst.mockResolvedValue(plan);
  mockPrisma.restaurantSubscription.findMany.mockResolvedValue([]);
  mockPrisma.restaurantSubscription.findFirst.mockResolvedValue(null);
  mockPrisma.restaurantSubscription.create.mockResolvedValue({ id: 'sub_local' });
  mockPrisma.restaurantSubscription.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.notification.create.mockResolvedValue({});
  mockPrisma.$transaction.mockImplementation((cb: any) => cb(mockPrisma));
  razorpay.createRazorpayOrder.mockResolvedValue({ id: 'order_new' });
  razorpay.verifyRazorpayCheckoutPayment.mockResolvedValue({ paymentId: 'pay_1' });
  razorpay.verifyRazorpayWebhookSignature.mockReturnValue(true);
});

describe('One-time subscription payments', () => {
  it('creates a Razorpay order for exactly the paid period', async () => {
    const { data, next } = await call(createOwnerSubscriptionOrder, { body: { planId: plan.id, durationInDays: 180 } });

    expect(next).not.toHaveBeenCalled();
    expect(razorpay.createRazorpayOrder).toHaveBeenCalledWith(8994, 'INR', expect.any(String), expect.any(Object));
    const row = mockPrisma.restaurantSubscription.create.mock.calls[0][0].data;
    expect(row).toMatchObject({ razorpayOrderId: 'order_new', amount: 8994, isActive: false });
    expect(row.expiresAt - row.startsAt).toBe(180 * DAY);
    expect(data).toMatchObject({ orderId: 'order_new', authorized: false });
  });

  it('closes an unapproved autopay request before creating an order', async () => {
    mockPrisma.restaurantSubscription.findMany.mockResolvedValue([{ id: 'old', razorpaySubscriptionId: 'sub_old' }]);
    razorpay.fetchRazorpaySubscription.mockResolvedValue({ status: 'created' });
    const { next } = await call(createOwnerSubscriptionOrder, { body: { planId: plan.id, durationInDays: 30 } });

    expect(next).not.toHaveBeenCalled();
    expect(razorpay.cancelRazorpaySubscription).toHaveBeenCalledWith('sub_old', false);
  });

  it('turns a pending autopay plan into a one-time order on Pay Now', async () => {
    mockPrisma.restaurantSubscription.findFirst.mockResolvedValue({
      ...pendingOrder, razorpayOrderId: null, razorpaySubscriptionId: 'sub_old',
      expiresAt: new Date(starts.getTime() + 35 * DAY),
    });
    razorpay.fetchRazorpaySubscription.mockResolvedValue({ status: 'created' });
    const { data } = await call(refreshOwnerSubscriptionCheckout, { params: { id: 'sub_local' } });

    const update = mockPrisma.restaurantSubscription.updateMany.mock.calls[0][0].data;
    expect(update).toMatchObject({ razorpaySubscriptionId: null, razorpayOrderId: 'order_new' });
    expect(update.expiresAt - update.startsAt).toBe(30 * DAY);
    expect(razorpay.cancelRazorpaySubscription).toHaveBeenCalledWith('sub_old', false);
    expect(data).toMatchObject({ authorized: false, orderId: 'order_new' });
  });

  it('does not ask for a second payment when the order is already paid', async () => {
    mockPrisma.restaurantSubscription.findFirst.mockResolvedValue(pendingOrder);
    razorpay.isRazorpayOrderPaid.mockResolvedValue(true);
    const { data } = await call(refreshOwnerSubscriptionCheckout, { params: { id: 'sub_local' } });

    expect(data).toEqual({ authorized: true, orderId: 'order_1' });
  });

  it('activates after a failed attempt and keeps days left on the same plan', async () => {
    mockPrisma.restaurantSubscription.findFirst
      .mockResolvedValueOnce({ ...pendingOrder, paymentStatus: 'FAILED' })
      .mockResolvedValueOnce({ expiresAt: new Date(Date.now() + 10 * DAY) });
    mockPrisma.restaurantSubscription.findUniqueOrThrow.mockResolvedValue({ ...pendingOrder, isActive: true });
    const { next } = await call(verifyOwnerSubscriptionPayment, {
      body: { razorpayOrderId: 'order_1', razorpayPaymentId: 'pay_1', razorpaySignature: 'sig' },
    });

    expect(next).not.toHaveBeenCalled();
    const update = mockPrisma.restaurantSubscription.updateMany.mock.calls[0][0];
    expect(update.where.paymentStatus).toEqual({ in: ['PENDING', 'FAILED'] });
    expect(days(update.data.expiresAt)).toBe(40);
  });

  it('reports success when the webhook activated the plan first', async () => {
    mockPrisma.restaurantSubscription.findFirst.mockResolvedValueOnce(pendingOrder);
    mockPrisma.restaurantSubscription.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.restaurantSubscription.findUnique.mockResolvedValue({
      ...pendingOrder, isActive: true, paymentStatus: 'PAID', status: 'ACTIVE', razorpayPaymentId: 'pay_1',
    });
    const { res, next } = await call(verifyOwnerSubscriptionPayment, {
      body: { razorpayOrderId: 'order_1', razorpayPaymentId: 'pay_1', razorpaySignature: 'sig' },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  it('activates from the webhook when the customer closes the page after a retry', async () => {
    mockPrisma.restaurantSubscription.findFirst.mockResolvedValueOnce({ ...pendingOrder, paymentStatus: 'FAILED' });
    const { res, next } = await call(handleRazorpayWebhook, {
      headers: { 'x-razorpay-signature': 'signed' },
      body: {
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1', status: 'captured', amount: 149900, currency: 'INR' } } },
      },
    });

    expect(next).not.toHaveBeenCalled();
    const update = mockPrisma.restaurantSubscription.updateMany.mock.calls[0][0].data;
    expect(update).toMatchObject({ isActive: true, paymentStatus: 'PAID', razorpayPaymentId: 'pay_1' });
    expect(days(update.expiresAt)).toBe(30);
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
