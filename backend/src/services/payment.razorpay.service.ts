import Razorpay from 'razorpay';
import crypto from 'node:crypto';
import { AppError } from '../utils/AppError';
import { logger } from '../utils/logger';

let razorpayInstance: Razorpay | null = null;

export type RazorpayBillingCycle = 'MONTHLY' | 'HALF_YEARLY' | 'YEARLY';

export type RazorpayBillingCycleDetails = {
  billingCycle: RazorpayBillingCycle;
  months: number;
  period: 'monthly' | 'yearly';
  interval: number;
  totalCount: number;
  label: string;
};

// totalCount caps the UPI Autopay mandate at 10 years.
const BILLING_CYCLES: Record<RazorpayBillingCycle, RazorpayBillingCycleDetails> = {
  MONTHLY: { billingCycle: 'MONTHLY', months: 1, period: 'monthly', interval: 1, totalCount: 120, label: 'monthly' },
  HALF_YEARLY: { billingCycle: 'HALF_YEARLY', months: 6, period: 'monthly', interval: 6, totalCount: 20, label: 'every 6 months' },
  YEARLY: { billingCycle: 'YEARLY', months: 12, period: 'yearly', interval: 1, totalCount: 10, label: 'yearly' },
};

export function getRazorpayBillingCycle(value: unknown): RazorpayBillingCycleDetails {
  const cycle = String(value).toUpperCase() as RazorpayBillingCycle;
  const details = BILLING_CYCLES[cycle];
  if (!details) {
    throw new AppError('Billing cycle must be monthly, 6-month, or yearly.', 400, 'INVALID_BILLING_CYCLE');
  }
  return details;
}

export function getRazorpayBillingCycleForDays(days: number): RazorpayBillingCycleDetails {
  if (days === 30) return BILLING_CYCLES.MONTHLY;
  if (days === 180) return BILLING_CYCLES.HALF_YEARLY;
  if (days === 365) return BILLING_CYCLES.YEARLY;
  throw new AppError('Subscription duration is invalid.', 400, 'INVALID_SUBSCRIPTION_DURATION');
}

function getRazorpay(): Razorpay {
  if (!razorpayInstance) {
    const key_id = process.env.RAZORPAY_KEY_ID || '';
    const key_secret = process.env.RAZORPAY_KEY_SECRET || '';
    if (!key_id || !key_secret) {
      throw new AppError('Razorpay API keys not configured', 500, 'RAZORPAY_CONFIG_ERROR');
    }
    razorpayInstance = new Razorpay({
      key_id,
      key_secret,
    });
  }
  return razorpayInstance;
}

export async function createRazorpayOrder(
  amount: number,
  currency = 'INR',
  receipt: string,
  notes: Record<string, string> = {}
): Promise<{ id: string; amount: number; currency: string; receipt: string }> {
  try {
    const rz = getRazorpay();
    const order = await rz.orders.create({
      amount: Math.round(amount * 100), // amount in paise
      currency,
      receipt: receipt.slice(0, 40),
      payment_capture: true,
      notes,
    });
    return {
      id: order.id,
      amount: order.amount as number,
      currency: order.currency,
      receipt: order.receipt ?? receipt,
    };
  } catch (err: any) {
    logger.error('Failed to create Razorpay order:', err?.message || err);
    throw new AppError(err?.error?.description || err.message || 'Failed to initialize payment gateway order.', 500, 'RAZORPAY_ORDER_FAILED');
  }
}

export async function isRazorpayOrderPaid(orderId: string): Promise<boolean> {
  try {
    const order = await getRazorpay().orders.fetch(orderId);
    return order.status === 'paid';
  } catch (error) {
    if (error instanceof AppError) throw error;
    logger.warn('Failed to fetch Razorpay order:', error);
    throw new AppError('Could not check the payment with Razorpay. Please try again.', 502, 'PAYMENT_CONFIRMATION_FAILED');
  }
}

export function verifyRazorpaySignature(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  razorpaySignature: string
): boolean {
  try {
    const secret = process.env.RAZORPAY_KEY_SECRET || '';
    if (!secret) return false;
    const body = `${razorpayOrderId}|${razorpayPaymentId}`;
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(body)
      .digest('hex');
    const expected = Buffer.from(expectedSignature, 'hex');
    const actual = Buffer.from(razorpaySignature, 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch (err) {
    logger.error('Error verifying Razorpay signature:', err);
    return false;
  }
}

export async function verifyRazorpayCheckoutPayment(params: {
  orderId: string;
  paymentId?: string;
  signature?: string;
  expectedAmountPaise: number;
  currency?: string;
}): Promise<{ paymentId: string }> {
  if (!params.orderId || Boolean(params.paymentId) !== Boolean(params.signature)) {
    throw new AppError('Razorpay payment details are incomplete.', 400, 'PAYMENT_DETAILS_REQUIRED');
  }

  if (
    params.paymentId &&
    params.signature &&
    !verifyRazorpaySignature(params.orderId, params.paymentId, params.signature)
  ) {
    throw new AppError('Razorpay payment signature is invalid.', 400, 'INVALID_PAYMENT_SIGNATURE');
  }

  try {
    const razorpay = getRazorpay();
    const payments = params.paymentId
      ? [await razorpay.payments.fetch(params.paymentId)]
      : (await razorpay.orders.fetchPayments(params.orderId)).items.filter(
          (payment) =>
            payment.order_id === params.orderId &&
            payment.amount === params.expectedAmountPaise &&
            payment.currency === (params.currency || 'INR') &&
            payment.status === 'captured'
        );
    const payment = payments.find(
      (candidate) =>
        candidate.order_id === params.orderId &&
        candidate.amount === params.expectedAmountPaise &&
        candidate.currency === (params.currency || 'INR') &&
        candidate.status === 'captured'
    );
    if (!payment || payments.filter((candidate) =>
      candidate.order_id === params.orderId &&
      candidate.amount === params.expectedAmountPaise &&
      candidate.currency === (params.currency || 'INR') &&
      candidate.status === 'captured'
    ).length !== 1) {
      throw new AppError('Razorpay payment does not match the pending subscription.', 400, 'PAYMENT_MISMATCH');
    }
    return { paymentId: payment.id };
  } catch (error) {
    if (error instanceof AppError) throw error;
    logger.warn('Failed to verify Razorpay checkout payment:', error);
    throw new AppError('Could not confirm payment with Razorpay.', 502, 'PAYMENT_CONFIRMATION_FAILED');
  }
}

export function verifyRazorpayWebhookSignature(
  rawBody: string,
  signature: string
): boolean {
  try {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
    if (!secret) return false;
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex');
    const expected = Buffer.from(expectedSignature, 'hex');
    const actual = Buffer.from(signature, 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch (err) {
    logger.error('Error verifying Razorpay webhook signature:', err);
    return false;
  }
}

export async function fetchRazorpayPayment(paymentId: string): Promise<{
  id: string;
  amount: number;
  currency: string;
  status: string;
  method: string;
}> {
  const rz = getRazorpay();
  const payment = await rz.payments.fetch(paymentId);
  return {
    id: payment.id,
    amount: payment.amount as number,
    currency: payment.currency,
    status: payment.status,
    method: payment.method ?? 'unknown',
  };
}

export async function initiateRefund(
  paymentId: string,
  amount: number,
  reason = 'Order cancelled'
): Promise<{ id: string; amount: number }> {
  const rz = getRazorpay();
  const refund = await rz.payments.refund(paymentId, {
    amount: Math.round(amount * 100),
    notes: { reason },
  });
  if (!refund || !refund.id) {
    throw new AppError('Failed to initiate refund', 500, 'REFUND_FAILED');
  }
  return {
    id: refund.id,
    amount: refund.amount as number,
  };
}

export async function createRazorpaySubscription(params: {
  planId: string;
  totalCount: number;
  quantity?: number;
  customerNotify?: 0 | 1;
  notes?: Record<string, string>;
}): Promise<{ id: string; plan_id: string; status: string; short_url: string }> {
  try {
    const rz = getRazorpay();
    const sub = await rz.subscriptions.create({
      plan_id: params.planId,
      total_count: params.totalCount,
      quantity: params.quantity ?? 1,
      customer_notify: params.customerNotify ?? 1,
      notes: params.notes || {},
    });
    return {
      id: sub.id,
      plan_id: sub.plan_id,
      status: sub.status,
      short_url: sub.short_url,
    };
  } catch (err: any) {
    logger.warn('Failed to create Razorpay recurring subscription:', err?.message || err);
    throw new AppError(err?.error?.description || err.message || 'Failed to initialize subscription.', 500, 'SUBSCRIPTION_CREATION_FAILED');
  }
}

export async function createRazorpayPlan(params: {
  name: string;
  amount: number;
  billingCycle: RazorpayBillingCycle;
  notes?: Record<string, string>;
}): Promise<{ id: string }> {
  try {
    const cycle = getRazorpayBillingCycle(params.billingCycle);
    const plan = await getRazorpay().plans.create({
      period: cycle.period,
      interval: cycle.interval,
      item: {
        name: params.name,
        amount: Math.round(params.amount * 100),
        currency: 'INR',
        description: `${params.name} ${cycle.label} subscription`,
      },
      notes: params.notes,
    });
    return { id: plan.id };
  } catch (error: any) {
    logger.warn('Failed to create Razorpay monthly plan:', error?.message || error);
    throw new AppError(error?.error?.description || error?.message || 'Failed to create Razorpay plan.', 502, 'SUBSCRIPTION_PLAN_CREATION_FAILED');
  }
}

export async function verifyRazorpaySubscriptionSignature(
  paymentId: string,
  subscriptionId: string,
  signature: string
): Promise<void> {
  const secret = process.env.RAZORPAY_KEY_SECRET || '';
  if (!secret || !paymentId || !subscriptionId || !signature) {
    throw new AppError('Razorpay subscription payment details are incomplete.', 400, 'PAYMENT_DETAILS_REQUIRED');
  }

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${paymentId}|${subscriptionId}`)
    .digest();
  const actual = Buffer.from(signature, 'hex');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw new AppError('Razorpay subscription signature is invalid.', 400, 'INVALID_PAYMENT_SIGNATURE');
  }
}

export async function verifyRazorpaySubscriptionPayment(params: {
  paymentId: string;
  subscriptionId: string;
  signature: string;
  expectedPlanId: string;
  expectedAmountPaise: number;
}): Promise<{ paymentId: string; amount: number; status: string; currentEnd: Date | null }> {
  await verifyRazorpaySubscriptionSignature(params.paymentId, params.subscriptionId, params.signature);
  try {
    const razorpay = getRazorpay();
    const [subscription, payment] = await Promise.all([
      razorpay.subscriptions.fetch(params.subscriptionId),
      razorpay.payments.fetch(params.paymentId),
    ]);

    if (
      subscription.id !== params.subscriptionId ||
      subscription.plan_id !== params.expectedPlanId ||
      !['authenticated', 'active'].includes(subscription.status) ||
      payment.subscription_id !== params.subscriptionId ||
      !['authorized', 'captured'].includes(payment.status) ||
      payment.amount !== params.expectedAmountPaise ||
      payment.currency !== 'INR'
    ) {
      throw new AppError('Razorpay subscription payment does not match the pending subscription.', 400, 'SUBSCRIPTION_PAYMENT_MISMATCH');
    }

    return {
      paymentId: payment.id,
      amount: payment.amount,
      status: payment.status,
      currentEnd: subscription.current_end ? new Date(subscription.current_end * 1000) : null,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    logger.warn('Failed to verify Razorpay subscription payment:', error);
    throw new AppError('Could not confirm subscription with Razorpay.', 502, 'SUBSCRIPTION_CONFIRMATION_FAILED');
  }
}

export async function fetchRazorpaySubscription(subscriptionId: string) {
  const rz = getRazorpay();
  return rz.subscriptions.fetch(subscriptionId);
}

export async function confirmRazorpaySubscription(
  subscriptionId: string,
  expectedPlanId: string
): Promise<{ currentEnd: Date | null }> {
  try {
    const subscription = await getRazorpay().subscriptions.fetch(subscriptionId);
    if (
      subscription.id !== subscriptionId ||
      subscription.plan_id !== expectedPlanId ||
      !['authenticated', 'active'].includes(subscription.status)
    ) {
      throw new AppError('Razorpay subscription is not authorized for this plan.', 400, 'SUBSCRIPTION_NOT_AUTHORIZED');
    }
    return {
      currentEnd: subscription.current_end ? new Date(subscription.current_end * 1000) : null,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    logger.warn('Failed to confirm Razorpay subscription:', error);
    throw new AppError('Could not confirm subscription with Razorpay.', 502, 'SUBSCRIPTION_CONFIRMATION_FAILED');
  }
}

export function cancelRazorpaySubscription(
  subscriptionId: string,
  cancelAtCycleEnd = false
) {
  const rz = getRazorpay();
  return rz.subscriptions.cancel(subscriptionId, cancelAtCycleEnd);
}

export async function replacePendingRazorpaySubscription(params: {
  subscriptionId: string;
  planId: string;
  totalCount: number;
  notes?: Record<string, string>;
}): Promise<{ id: string; plan_id: string; status: string; short_url: string }> {
  const replacement = await createRazorpaySubscription({
    planId: params.planId,
    totalCount: params.totalCount,
    customerNotify: 0,
    notes: params.notes,
  });

  try {
    await cancelRazorpaySubscription(params.subscriptionId, false);
  } catch (error) {
    try {
      await cancelRazorpaySubscription(replacement.id, false);
    } catch (cleanupError) {
      logger.error('Failed to cancel replacement Razorpay subscription after the previous subscription could not be canceled:', cleanupError);
    }
    throw error;
  }

  return replacement;
}
