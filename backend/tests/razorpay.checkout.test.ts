const mockPaymentFetch = jest.fn();
const mockOrderPaymentsFetch = jest.fn();
const mockSubscriptionFetch = jest.fn();
const mockSubscriptionCreate = jest.fn();
const mockSubscriptionCancel = jest.fn();
const mockPlanCreate = jest.fn();

jest.mock('razorpay', () =>
  jest.fn().mockImplementation(() => ({
    payments: { fetch: (...args: unknown[]) => mockPaymentFetch(...args) },
    orders: { fetchPayments: (...args: unknown[]) => mockOrderPaymentsFetch(...args) },
    subscriptions: {
      fetch: (...args: unknown[]) => mockSubscriptionFetch(...args),
      create: (...args: unknown[]) => mockSubscriptionCreate(...args),
      cancel: (...args: unknown[]) => mockSubscriptionCancel(...args),
    },
    plans: { create: (...args: unknown[]) => mockPlanCreate(...args) },
  }))
);

import crypto from 'node:crypto';
import {
  confirmRazorpaySubscription,
  createRazorpayPlan,
  replacePendingRazorpaySubscription,
  verifyRazorpayCheckoutPayment,
  verifyRazorpaySubscriptionPayment,
  verifyRazorpayWebhookSignature,
} from '../src/services/payment.razorpay.service';

const originalKeyId = process.env.RAZORPAY_KEY_ID;
const originalKeySecret = process.env.RAZORPAY_KEY_SECRET;
const originalWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

describe('Razorpay checkout payment verification', () => {
  const orderId = 'order_subscription_123';
  const paymentId = 'pay_subscription_123';
  const subscriptionId = 'sub_subscription_123';
  const razorpayPlanId = 'plan_subscription_123';
  const keySecret = 'test_subscription_key_secret';
  const expectedAmountPaise = 149900;

  beforeAll(() => {
    process.env.RAZORPAY_KEY_ID = 'rzp_test_subscription_key';
    process.env.RAZORPAY_KEY_SECRET = keySecret;
  });

  afterAll(() => {
    if (originalKeyId === undefined) delete process.env.RAZORPAY_KEY_ID;
    else process.env.RAZORPAY_KEY_ID = originalKeyId;
    if (originalKeySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = originalKeySecret;
    if (originalWebhookSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
    else process.env.RAZORPAY_WEBHOOK_SECRET = originalWebhookSecret;
  });

  beforeEach(() => {
    mockPaymentFetch.mockReset();
    mockOrderPaymentsFetch.mockReset();
    mockSubscriptionFetch.mockReset();
    mockSubscriptionCreate.mockReset();
    mockSubscriptionCancel.mockReset();
    mockPlanCreate.mockReset();
  });

  function signatureFor(id = paymentId): string {
    return crypto
      .createHmac('sha256', keySecret)
      .update(`${orderId}|${id}`)
      .digest('hex');
  }

  function subscriptionSignatureFor(): string {
    return crypto
      .createHmac('sha256', keySecret)
      .update(`${paymentId}|${subscriptionId}`)
      .digest('hex');
  }

  it('accepts only a captured payment matching order, amount, and currency', async () => {
    mockPaymentFetch.mockResolvedValue({
      id: paymentId,
      order_id: orderId,
      amount: expectedAmountPaise,
      currency: 'INR',
      status: 'captured',
    });

    await expect(verifyRazorpayCheckoutPayment({
      orderId,
      paymentId,
      signature: signatureFor(),
      expectedAmountPaise,
    })).resolves.toEqual({ paymentId });

    expect(mockPaymentFetch).toHaveBeenCalledWith(paymentId);
  });

  it('rejects invalid signatures before querying payment status', async () => {
    await expect(verifyRazorpayCheckoutPayment({
      orderId,
      paymentId,
      signature: 'invalid-signature',
      expectedAmountPaise,
    })).rejects.toMatchObject({ code: 'INVALID_PAYMENT_SIGNATURE' });

    expect(mockPaymentFetch).not.toHaveBeenCalled();
  });

  it('rejects payments with a mismatched amount', async () => {
    mockPaymentFetch.mockResolvedValue({
      id: paymentId,
      order_id: orderId,
      amount: expectedAmountPaise - 100,
      currency: 'INR',
      status: 'captured',
    });

    await expect(verifyRazorpayCheckoutPayment({
      orderId,
      paymentId,
      signature: signatureFor(),
      expectedAmountPaise,
    })).rejects.toMatchObject({ code: 'PAYMENT_MISMATCH' });
  });

  it('confirms phone/QR payments from Razorpay order payments without trusting the client', async () => {
    mockOrderPaymentsFetch.mockResolvedValue({
      items: [
        {
          id: paymentId,
          order_id: orderId,
          amount: expectedAmountPaise,
          currency: 'INR',
          status: 'captured',
        },
      ],
    });

    await expect(verifyRazorpayCheckoutPayment({
      orderId,
      expectedAmountPaise,
    })).resolves.toEqual({ paymentId });
    expect(mockOrderPaymentsFetch).toHaveBeenCalledWith(orderId);
  });

  it('accepts a signed subscription authorization matching the stored plan and amount', async () => {
    mockSubscriptionFetch.mockResolvedValue({
      id: subscriptionId,
      plan_id: razorpayPlanId,
      status: 'authenticated',
      current_end: 1_800_000_000,
    });
    mockPaymentFetch.mockResolvedValue({
      id: paymentId,
      subscription_id: subscriptionId,
      amount: expectedAmountPaise,
      currency: 'INR',
      status: 'authorized',
    });

    await expect(verifyRazorpaySubscriptionPayment({
      paymentId,
      subscriptionId,
      signature: subscriptionSignatureFor(),
      expectedPlanId: razorpayPlanId,
      expectedAmountPaise,
    })).resolves.toMatchObject({
      paymentId,
      status: 'authorized',
      currentEnd: new Date(1_800_000_000 * 1000),
    });
  });

  it('rejects subscription payments that do not match the stored plan and amount', async () => {
    mockSubscriptionFetch.mockResolvedValue({
      id: subscriptionId,
      plan_id: 'another_plan',
      status: 'authenticated',
    });
    mockPaymentFetch.mockResolvedValue({
      id: paymentId,
      subscription_id: subscriptionId,
      amount: expectedAmountPaise - 100,
      currency: 'INR',
      status: 'authorized',
    });

    await expect(verifyRazorpaySubscriptionPayment({
      paymentId,
      subscriptionId,
      signature: subscriptionSignatureFor(),
      expectedPlanId: razorpayPlanId,
      expectedAmountPaise,
    })).rejects.toMatchObject({ code: 'SUBSCRIPTION_PAYMENT_MISMATCH' });
  });

  it('confirms an authorized subscription for manual checkout recovery', async () => {
    mockSubscriptionFetch.mockResolvedValue({
      id: subscriptionId,
      plan_id: razorpayPlanId,
      status: 'active',
      current_end: 1_800_000_000,
    });

    await expect(confirmRazorpaySubscription(subscriptionId, razorpayPlanId))
      .resolves.toEqual({ currentEnd: new Date(1_800_000_000 * 1000) });
  });

  it('creates a fresh subscription without customer notifications before canceling the old pending one', async () => {
    mockSubscriptionCreate.mockResolvedValue({
      id: 'sub_replacement_123',
      plan_id: razorpayPlanId,
      status: 'created',
      short_url: 'https://rzp.io/i/replacement',
    });
    mockSubscriptionCancel.mockResolvedValue({ id: subscriptionId, status: 'cancelled' });

    await expect(replacePendingRazorpaySubscription({
      subscriptionId,
      planId: razorpayPlanId,
      totalCount: 1200,
      notes: { replacesSubscriptionId: subscriptionId },
    })).resolves.toMatchObject({ id: 'sub_replacement_123' });

    expect(mockSubscriptionCreate).toHaveBeenCalledWith(expect.objectContaining({
      plan_id: razorpayPlanId,
      total_count: 1200,
      customer_notify: 0,
    }));
    expect(mockSubscriptionCancel).toHaveBeenCalledWith(subscriptionId, false);
  });

  it('cancels the replacement if the old pending subscription cannot be canceled', async () => {
    mockSubscriptionCreate.mockResolvedValue({
      id: 'sub_replacement_123',
      plan_id: razorpayPlanId,
      status: 'created',
      short_url: 'https://rzp.io/i/replacement',
    });
    mockSubscriptionCancel
      .mockRejectedValueOnce(new Error('Old subscription could not be canceled'))
      .mockResolvedValueOnce({ id: 'sub_replacement_123', status: 'cancelled' });

    await expect(replacePendingRazorpaySubscription({
      subscriptionId,
      planId: razorpayPlanId,
      totalCount: 1200,
    })).rejects.toThrow('Old subscription could not be canceled');

    expect(mockSubscriptionCancel).toHaveBeenNthCalledWith(1, subscriptionId, false);
    expect(mockSubscriptionCancel).toHaveBeenNthCalledWith(2, 'sub_replacement_123', false);
  });

  it('does not confirm an unauthorized subscription', async () => {
    mockSubscriptionFetch.mockResolvedValue({
      id: subscriptionId,
      plan_id: razorpayPlanId,
      status: 'created',
    });

    await expect(confirmRazorpaySubscription(subscriptionId, razorpayPlanId))
      .rejects.toMatchObject({ code: 'SUBSCRIPTION_NOT_AUTHORIZED' });
  });

  it('does not use the API key secret as a webhook signing secret', () => {
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    const signature = crypto
      .createHmac('sha256', keySecret)
      .update('{"event":"subscription.charged"}')
      .digest('hex');

    expect(verifyRazorpayWebhookSignature('{"event":"subscription.charged"}', signature)).toBe(false);
  });

  it.each([
    ['HALF_YEARLY', 'monthly', 6],
    ['YEARLY', 'yearly', 1],
  ] as const)('creates the Razorpay %s recurring plan at the expected interval', async (billingCycle, period, interval) => {
    mockPlanCreate.mockResolvedValue({ id: 'plan_recurring_123' });

    await expect(createRazorpayPlan({
      name: 'Restaurant Pro',
      amount: 8994,
      billingCycle,
    })).resolves.toEqual({ id: 'plan_recurring_123' });

    expect(mockPlanCreate).toHaveBeenCalledWith(expect.objectContaining({
      period,
      interval,
      item: expect.objectContaining({ amount: 899400 }),
    }));
  });
});
