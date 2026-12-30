import { Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { AppError } from '../utils/AppError';
import { emitNotification } from '../services/socket.service';
import type { AuthenticatedRequest } from '../middlewares/auth.middleware';
import {
  cancelRazorpaySubscription,
  createRazorpayPlan,
  createRazorpaySubscription,
  getRazorpayBillingCycle,
  verifyRazorpayCheckoutPayment,
  verifyRazorpaySubscriptionPayment,
} from '../services/payment.razorpay.service';

async function getOwnerRestaurant(ownerId: string) {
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

/**
 * GET /api/v1/saas/plans
 * List all available SaaS subscription tiers (Basic, Pro, Enterprise, etc.)
 */
export async function getSaasPlans(_req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const plans = await prisma.subscriptionPlan.findMany({
      where: { archivedAt: null },
      orderBy: { price: 'asc' },
    });

    res.json({
      success: true,
      data: { plans: plans.map((plan) => ({ ...plan, monthlyPrice: plan.price })) },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/saas/subscriptions
 * Initiate SaaS subscription via Razorpay
 */
export async function createSaasSubscription(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req.user!.id);
    const { planId, billingCycle = 'MONTHLY' } = req.body as {
      planId: string;
      billingCycle?: string;
    };

    if (!planId) {
      throw new AppError('Plan ID is required.', 400, 'PLAN_ID_REQUIRED');
    }

    const plan = await prisma.subscriptionPlan.findFirst({
      where: { id: planId, archivedAt: null },
    });

    if (!plan) {
      throw new AppError('Subscription plan not found.', 404, 'PLAN_NOT_FOUND');
    }

    const cycle = getRazorpayBillingCycle(billingCycle);
    const normalizedBillingCycle = cycle.billingCycle;
    const durationInDays = cycle.months === 12 ? 365 : cycle.months * 30;
    const effectiveAmount = plan.price * cycle.months;
    if (!Number.isFinite(effectiveAmount) || effectiveAmount <= 0) {
      throw new AppError('Free plans must use the free-trial activation flow.', 400, 'FREE_TRIAL_FLOW_REQUIRED');
    }

    const existingAutoRenewal = await prisma.restaurantSubscription.findFirst({
      where: {
        restaurantId: restaurant.id,
        razorpaySubscriptionId: { not: null },
        expiresAt: { gt: new Date() },
        OR: [{ isActive: true }, { status: 'PENDING' }],
      },
      select: { id: true },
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
        amount: effectiveAmount,
        billingCycle: normalizedBillingCycle,
        razorpayPlanId: { not: null },
      },
      select: { razorpayPlanId: true },
    });
    const razorpayPlanId = existingPlan?.razorpayPlanId || (await createRazorpayPlan({
      name: plan.name,
      amount: effectiveAmount,
      billingCycle: normalizedBillingCycle,
      notes: { internalPlanId: plan.id },
    })).id;
    const razorpaySubscription = await createRazorpaySubscription({
      planId: razorpayPlanId,
      totalCount: cycle.totalCount,
      customerNotify: 1,
      notes: { restaurantId: restaurant.id, planId: plan.id },
    });
    const startsAt = new Date();
    const expiresAt = new Date(startsAt.getTime() + (durationInDays + 5) * 24 * 60 * 60 * 1000);
    const pendingSubscription = await prisma.$transaction(async (tx) => {
      const subscription = await tx.restaurantSubscription.create({
        data: {
          restaurantId: restaurant.id,
          planId: plan.id,
          startsAt,
          expiresAt,
          isActive: false,
          amount: effectiveAmount,
          paymentStatus: 'PENDING',
          paymentMethod: 'RAZORPAY',
          razorpaySubscriptionId: razorpaySubscription.id,
          razorpayPlanId,
          billingCycle: normalizedBillingCycle,
          status: 'PENDING',
        },
        include: { plan: true },
      });

      await tx.subscriptionAuditLog.create({
        data: {
          subscriptionId: subscription.id,
          action: 'CREATED',
          actorId: req.user!.id,
          details: { billingCycle: normalizedBillingCycle, durationInDays },
        },
      });
      return subscription;
    });

    const ownerUser = await prisma.user.findUnique({ where: { id: req.user!.id } });

    res.json({
      success: true,
      data: {
        isFree: false,
        subscriptionId: razorpaySubscription.id,
        subscriptionUrl: razorpaySubscription.short_url,
        pendingSubscriptionId: pendingSubscription.id,
        amount: effectiveAmount,
        amountInPaise: Math.round(effectiveAmount * 100),
        currency: 'INR',
        keyId: process.env.RAZORPAY_KEY_ID,
        planId: plan.id,
        planName: plan.name,
        billingCycle: normalizedBillingCycle,
        durationInDays,
        restaurant: {
          id: restaurant.id,
          name: restaurant.name,
          slug: restaurant.slug,
        },
        user: {
          name: ownerUser?.name || 'Restaurant Owner',
          email: ownerUser?.email || '',
          phone: ownerUser?.phone || restaurant.phone || '',
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/saas/subscriptions/verify
 * Verifies Razorpay subscription payment signature and activates subscription atomically
 */
export async function verifySaasSubscription(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req.user!.id);
    const {
      planId,
      razorpaySubscriptionId,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
    } = req.body;
    if ((!razorpaySubscriptionId && !razorpayOrderId) || !razorpayPaymentId || !razorpaySignature) {
      throw new AppError('Razorpay subscription payment details are required.', 400, 'PAYMENT_DETAILS_REQUIRED');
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
    let verifiedPaymentId: string;
    let recurringCurrentEnd: Date | null = null;
    let shouldRecordTransaction = !isRecurring;
    if (isRecurring) {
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
      const verifiedPayment = await verifyRazorpayCheckoutPayment({
        orderId: razorpayOrderId!,
        paymentId: razorpayPaymentId,
        signature: razorpaySignature,
        expectedAmountPaise: Math.round(subscription.amount * 100),
        currency: 'INR',
      });
      verifiedPaymentId = verifiedPayment.paymentId;
    }
    if (subscription.paymentStatus === 'PAID') {
      if (subscription.razorpayPaymentId && subscription.razorpayPaymentId !== verifiedPaymentId) {
        throw new AppError('This subscription order was already completed with another payment.', 409, 'SUBSCRIPTION_ALREADY_COMPLETED');
      }
      res.json({
        success: true,
        data: { subscription, restaurant },
        message: 'Subscription payment was already verified.',
      });
      return;
    }
    if (subscription.paymentStatus !== 'PENDING' || subscription.status !== 'PENDING') {
      throw new AppError('Subscription is no longer pending.', 409, 'SUBSCRIPTION_NOT_PENDING');
    }

    const plan = subscription.plan;
    const totalPrice = subscription.amount;
    const billingCycle = subscription.billingCycle || 'MONTHLY';
    const now = new Date();
    let expiresAt: Date;
    if (isRecurring) {
      const durationInDays = billingCycle === 'YEARLY' ? 365 : billingCycle === 'HALF_YEARLY' ? 180 : 30;
      expiresAt = recurringCurrentEnd || new Date(now.getTime() + durationInDays * 24 * 60 * 60 * 1000);
    } else {
      const days = Math.round((subscription.expiresAt.getTime() - subscription.startsAt.getTime()) / (24 * 60 * 60 * 1000));
      if (days !== 30 && days !== 365) {
        throw new AppError('Stored subscription duration is invalid.', 500, 'INVALID_SUBSCRIPTION_DURATION');
      }
      expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    }

    const [newSubscription, updatedRestaurant] = await prisma.$transaction(async (tx) => {
      const updateResult = await tx.restaurantSubscription.updateMany({
        where: { id: subscription.id, paymentStatus: 'PENDING', status: 'PENDING' },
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
            amount: totalPrice,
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
          details: { planName: plan.name, billingCycle, amount: totalPrice, razorpayPaymentId: verifiedPaymentId },
        },
      });

      const updatedRest = await tx.restaurant.update({
        where: { id: restaurant.id },
        data: { isSuspended: false, isOpen: true, platformType: plan.platformType || 'RESTAURANT' },
      });
      return [activatedSubscription, updatedRest] as const;
    });

    emitNotification(req.user!.id, {
      type: 'SUBSCRIPTION_ACTIVATED',
      title: `🎉 ${plan.name} Plan Activated!`,
      message: `Your SaaS subscription of ₹${totalPrice.toLocaleString('en-IN')} has been verified. Valid until ${expiresAt.toLocaleDateString()}.`,
      createdAt: now.toISOString(),
    });

    res.json({
      success: true,
      data: {
        subscription: newSubscription,
        restaurant: updatedRestaurant,
      },
      message: `Successfully subscribed to ${plan.name} (${billingCycle})!`,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/v1/saas/subscriptions/current
 * Return active restaurant SaaS subscription
 */
export async function getCurrentSubscription(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req.user!.id);
    const subscription = await prisma.restaurantSubscription.findFirst({
      where: { restaurantId: restaurant.id, isActive: true },
      include: {
        plan: true,
        transactions: { orderBy: { createdAt: 'desc' }, take: 5 },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({
      success: true,
      data: {
        subscription,
        restaurant: {
          id: restaurant.id,
          name: restaurant.name,
          platformType: restaurant.platformType,
          isSuspended: restaurant.isSuspended,
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/saas/subscriptions/:id/cancel
 * Cancel a recurring SaaS subscription
 */
export async function cancelSaasSubscription(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const restaurant = await getOwnerRestaurant(req.user!.id);
    const subId = req.params.id as string;

    const sub = await prisma.restaurantSubscription.findFirst({
      where: { id: subId, restaurantId: restaurant.id },
    });

    if (!sub) {
      throw new AppError('Subscription not found.', 404, 'SUBSCRIPTION_NOT_FOUND');
    }

    if (sub.razorpaySubscriptionId && sub.status !== 'CANCELLED') {
      await cancelRazorpaySubscription(sub.razorpaySubscriptionId, true);
    }

    const updated = await prisma.restaurantSubscription.update({
      where: { id: sub.id },
      data: {
        status: 'CANCELLED',
        cancelledAt: new Date(),
      },
    });

    await prisma.subscriptionAuditLog.create({
      data: {
        subscriptionId: sub.id,
        action: 'CANCELLED',
        actorId: req.user!.id,
        details: {
          cancelledAt: new Date().toISOString(),
          cancelAtCycleEnd: Boolean(sub.razorpaySubscriptionId),
        },
      },
    });

    res.json({
      success: true,
      data: { subscription: updated },
      message: 'Subscription has been cancelled. It will remain active until its expiry date.',
    });
  } catch (error) {
    next(error);
  }
}

