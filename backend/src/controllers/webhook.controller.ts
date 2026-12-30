import { Request, Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { verifyRazorpayWebhookSignature } from '../services/payment.razorpay.service';
import { getPaidPeriodEnd } from '../services/subscription.payment.service';
import { AppError } from '../utils/AppError';
import { emitNewOrder, emitNotification, emitOrderStatusUpdate } from '../services/socket.service';
import { logger } from '../utils/logger';

interface CustomRequest extends Request {
  rawBody?: Buffer;
}

export async function handleRazorpayWebhook(
  req: CustomRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const signature = req.headers['x-razorpay-signature'] as string;
    if (!signature) {
      throw new AppError('Missing signature header', 400, 'MISSING_SIGNATURE');
    }

    // Verify webhook signature using raw body buffer
    const bodyStr = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body);
    const isValid = verifyRazorpayWebhookSignature(bodyStr, signature);

    if (!isValid) {
      throw new AppError('Invalid webhook signature', 400, 'INVALID_SIGNATURE');
    }

    const { event, payload } = req.body as {
      event: string;
      payload: any;
    };

    logger.info(`[Razorpay Webhook Received] Event: ${event}`);

    // ============================================================
    // 1. RAZORPAY SAAS SUBSCRIPTIONS EVENTS
    // ============================================================
    if (event.startsWith('subscription.')) {
      const subEntity = payload.subscription?.entity;
      const paymentEntity = payload.payment?.entity;

      if (!subEntity) {
        throw new AppError('Razorpay subscription webhook is missing its subscription entity.', 400, 'SUBSCRIPTION_ENTITY_REQUIRED');
      }

      const razorpaySubscriptionId = subEntity.id;
      const subscription = await prisma.restaurantSubscription.findFirst({
        where: { razorpaySubscriptionId },
        include: { restaurant: true, plan: true },
      });

      if (!subscription) {
        logger.warn(`Razorpay subscription record not found for: ${razorpaySubscriptionId}`);
        res.status(200).json({ success: true, message: 'Subscription record not found' });
        return;
      }
      if (!subscription.razorpayPlanId || subEntity.plan_id !== subscription.razorpayPlanId) {
        throw new AppError('Razorpay subscription plan does not match the stored plan.', 400, 'SUBSCRIPTION_PLAN_MISMATCH');
      }

      const now = new Date();
      const periodDays = subscription.billingCycle === 'YEARLY' ? 365 : subscription.billingCycle === 'HALF_YEARLY' ? 180 : 30;
      const providerCurrentEnd = subEntity.current_end ? new Date(subEntity.current_end * 1000) : null;
      const currentEnd = providerCurrentEnd || subscription.expiresAt;
      const billingPeriodEnd = providerCurrentEnd || new Date(now.getTime() + periodDays * 24 * 60 * 60 * 1000);
      const activateSubscription = event === 'subscription.authenticated' ||
        event === 'subscription.activated' ||
        event === 'subscription.charged';

      if (event === 'subscription.charged') {
        if (
          !paymentEntity?.id ||
          paymentEntity.subscription_id !== razorpaySubscriptionId ||
          paymentEntity.status !== 'captured' ||
          paymentEntity.amount !== Math.round(subscription.amount * 100) ||
          paymentEntity.currency !== 'INR'
        ) {
          throw new AppError('Razorpay recurring charge does not match the stored subscription.', 400, 'SUBSCRIPTION_CHARGE_MISMATCH');
        }

        const alreadyRecorded = await prisma.subscriptionTransaction.findFirst({
          where: { razorpayPaymentId: paymentEntity.id },
          select: { id: true, subscriptionId: true },
        });
        if (alreadyRecorded && alreadyRecorded.subscriptionId !== subscription.id) {
          throw new AppError('Razorpay payment is already linked to another subscription.', 409, 'PAYMENT_ALREADY_LINKED');
        }

        await prisma.$transaction(async (tx) => {
          await tx.restaurantSubscription.update({
            where: { id: subscription.id },
            data: {
              isActive: true,
              paymentStatus: 'PAID',
              status: 'ACTIVE',
              razorpaySubscriptionId,
              razorpayPaymentId: paymentEntity.id,
              expiresAt: billingPeriodEnd,
            },
          });

          if (!alreadyRecorded) {
            await tx.subscriptionTransaction.create({
              data: {
                subscriptionId: subscription.id,
                restaurantId: subscription.restaurantId,
                amount: paymentEntity.amount / 100,
                currency: paymentEntity.currency,
                razorpayPaymentId: paymentEntity.id,
                status: 'SUCCESS',
                paidAt: now,
                rawResponse: payload,
              },
            });

            await tx.subscriptionAuditLog.create({
              data: {
                subscriptionId: subscription.id,
                action: 'RENEWED',
                details: {
                  event,
                  amount: paymentEntity.amount / 100,
                  expiresAt: billingPeriodEnd.toISOString(),
                },
              },
            });
          }

          await tx.restaurant.update({
            where: { id: subscription.restaurantId },
            data: { isSuspended: false },
          });
        });

        logger.info(`[Razorpay Webhook Success] Subscription ${subscription.id} renewed until ${billingPeriodEnd.toISOString()}`);
      } else if (activateSubscription) {
        await prisma.$transaction(async (tx) => {
          await tx.restaurantSubscription.update({
            where: { id: subscription.id },
            data: {
              isActive: true,
              paymentStatus: 'PAID',
              status: 'ACTIVE',
              razorpaySubscriptionId,
              expiresAt: billingPeriodEnd,
            },
          });
          await tx.restaurantSubscription.updateMany({
            where: { restaurantId: subscription.restaurantId, isActive: true, id: { not: subscription.id } },
            data: { isActive: false, status: 'EXPIRED' },
          });
          await tx.restaurant.update({
            where: { id: subscription.restaurantId },
            data: { isSuspended: false, isOpen: true },
          });
          await tx.subscriptionAuditLog.create({
            data: {
              subscriptionId: subscription.id,
              action: 'ACTIVATED',
              details: { event, expiresAt: billingPeriodEnd.toISOString() },
            },
          });
        });
      } else if (event === 'subscription.pending') {
        if (!subscription.isActive) {
          await prisma.restaurantSubscription.update({
            where: { id: subscription.id },
            data: { status: 'PENDING' },
          });
        }
      } else if (event === 'subscription.halted') {
        await prisma.$transaction(async (tx) => {
          await tx.restaurantSubscription.update({
            where: { id: subscription.id },
            data: { status: 'HALTED', isActive: false },
          });

          await tx.subscriptionAuditLog.create({
            data: {
              subscriptionId: subscription.id,
              action: 'HALTED',
              details: { reason: 'Recurring mandate charge failed multiple times' },
            },
          });
          const otherActiveSubscription = await tx.restaurantSubscription.findFirst({
            where: { restaurantId: subscription.restaurantId, isActive: true },
            select: { id: true },
          });
          if (!otherActiveSubscription) {
            await tx.restaurant.update({
              where: { id: subscription.restaurantId },
              data: { isSuspended: true },
            });
          }
        });
      } else if (event === 'subscription.cancelled') {
        await prisma.$transaction(async (tx) => {
          await tx.restaurantSubscription.update({
            where: { id: subscription.id },
            data: {
              status: 'CANCELLED',
              cancelledAt: now,
              expiresAt: currentEnd,
              isActive: currentEnd > now,
            },
          });

          await tx.subscriptionAuditLog.create({
            data: {
              subscriptionId: subscription.id,
              action: 'CANCELLED',
              details: { cancelledVia: 'Razorpay Webhook' },
            },
          });
        });
      } else if (event === 'subscription.completed') {
        await prisma.$transaction(async (tx) => {
          await tx.restaurantSubscription.update({
            where: { id: subscription.id },
            data: { status: 'EXPIRED', isActive: false, expiresAt: currentEnd },
          });
          const otherActiveSubscription = await tx.restaurantSubscription.findFirst({
            where: { restaurantId: subscription.restaurantId, isActive: true },
            select: { id: true },
          });
          if (!otherActiveSubscription) {
            await tx.restaurant.update({
              where: { id: subscription.restaurantId },
              data: { isSuspended: true },
            });
          }
          await tx.subscriptionAuditLog.create({
            data: {
              subscriptionId: subscription.id,
              action: 'EXPIRED',
              details: { event, expiredAt: currentEnd.toISOString() },
            },
          });
        });
      }

      res.status(200).json({ success: true });
      return;
    }

    if (event === 'payment.failed') {
      const paymentEntity = payload.payment?.entity;
      if (!paymentEntity?.id) {
        throw new AppError('Razorpay failed-payment webhook is missing its payment ID.', 400, 'PAYMENT_ID_REQUIRED');
      }

      const subscription = paymentEntity.subscription_id
        ? await prisma.restaurantSubscription.findFirst({
            where: { razorpaySubscriptionId: paymentEntity.subscription_id },
          })
        : paymentEntity.order_id
          ? await prisma.restaurantSubscription.findFirst({
              where: { razorpayOrderId: paymentEntity.order_id },
            })
          : null;

      if (!subscription) {
        res.status(200).json({ success: true, message: 'No matching subscription payment' });
        return;
      }
      if (
        paymentEntity.amount !== Math.round(subscription.amount * 100) ||
        paymentEntity.currency !== 'INR'
      ) {
        throw new AppError('Failed Razorpay payment does not match the stored subscription.', 400, 'SUBSCRIPTION_PAYMENT_MISMATCH');
      }

      const existingTransaction = await prisma.subscriptionTransaction.findFirst({
        where: { razorpayPaymentId: paymentEntity.id },
        select: { id: true, subscriptionId: true, status: true },
      });
      if (existingTransaction && existingTransaction.subscriptionId !== subscription.id) {
        throw new AppError('Razorpay payment is already linked to another subscription.', 409, 'PAYMENT_ALREADY_LINKED');
      }
      if (existingTransaction?.status === 'SUCCESS') {
        logger.warn(`Ignoring failed webhook for already captured Razorpay payment: ${paymentEntity.id}`);
        res.status(200).json({ success: true });
        return;
      }

      await prisma.$transaction(async (tx) => {
        if (!existingTransaction) {
          await tx.subscriptionTransaction.create({
            data: {
              subscriptionId: subscription.id,
              restaurantId: subscription.restaurantId,
              amount: paymentEntity.amount / 100,
              currency: paymentEntity.currency,
              razorpayPaymentId: paymentEntity.id,
              razorpayOrderId: paymentEntity.order_id || null,
              status: 'FAILED',
              rawResponse: payload,
            },
          });
        } else if (existingTransaction.status !== 'FAILED') {
          await tx.subscriptionTransaction.update({
            where: { id: existingTransaction.id },
            data: {
              status: 'FAILED',
              rawResponse: payload,
            },
          });
        }

        if (!existingTransaction || existingTransaction.status !== 'FAILED') {
          await tx.subscriptionAuditLog.create({
            data: {
              subscriptionId: subscription.id,
              action: 'PAYMENT_FAILED',
              details: {
                razorpayPaymentId: paymentEntity.id,
                reason: paymentEntity.error_description || paymentEntity.error_reason || 'Payment failed',
              },
            },
          });
        }

        // A late failure notice must not undo a later successful payment.
        await tx.restaurantSubscription.updateMany({
          where: { id: subscription.id, paymentStatus: { not: 'PAID' } },
          data: { paymentStatus: 'FAILED' },
        });
      });

      res.status(200).json({ success: true });
      return;
    }

    // ============================================================
    // 2. GENERAL PAYMENT CAPTURED / ORDER PAID (Fallback)
    // ============================================================
    if (event === 'order.paid' || event === 'payment.captured') {
      const razorpayOrderId = payload.order?.entity?.id || payload.payment?.entity?.order_id;
      const paymentEntity = payload.payment?.entity;
      const razorpayPaymentId = paymentEntity?.id;

      if (!razorpayOrderId) {
        res.status(200).json({ success: true, message: 'No action taken: missing razorpayOrderId' });
        return;
      }

      // Check if this is a SaaS subscription order
      const subOrder = await prisma.restaurantSubscription.findFirst({
        where: { razorpayOrderId },
      });

      if (subOrder) {
        if (
          !razorpayPaymentId ||
          paymentEntity?.status !== 'captured' ||
          paymentEntity?.order_id !== razorpayOrderId ||
          paymentEntity?.amount !== Math.round(subOrder.amount * 100) ||
          paymentEntity?.currency !== 'INR'
        ) {
          throw new AppError('Razorpay subscription payment does not match the pending order.', 400, 'SUBSCRIPTION_PAYMENT_MISMATCH');
        }

        if (subOrder.paymentStatus === 'PAID') {
          if (subOrder.razorpayPaymentId !== razorpayPaymentId) {
            throw new AppError('Subscription order was completed with another payment.', 409, 'SUBSCRIPTION_ALREADY_COMPLETED');
          }
          res.status(200).json({ success: true, message: 'Subscription payment was already processed' });
          return;
        }
        if (!['PENDING', 'FAILED'].includes(subOrder.paymentStatus) || subOrder.status !== 'PENDING') {
          throw new AppError('Subscription order is no longer pending.', 409, 'SUBSCRIPTION_NOT_PENDING');
        }

        const now = new Date();
        const durationInDays = Math.round(
          (subOrder.expiresAt.getTime() - subOrder.startsAt.getTime()) / (24 * 60 * 60 * 1000)
        );
        if (![30, 90, 180, 365].includes(durationInDays)) {
          throw new AppError('Stored subscription duration is invalid.', 500, 'INVALID_SUBSCRIPTION_DURATION');
        }

        await prisma.$transaction(async (tx) => {
          const expiresAt = await getPaidPeriodEnd(tx, {
            subscriptionId: subOrder.id,
            restaurantId: subOrder.restaurantId,
            planId: subOrder.planId,
            days: durationInDays,
            now,
          });
          const updateResult = await tx.restaurantSubscription.updateMany({
            where: { id: subOrder.id, paymentStatus: { in: ['PENDING', 'FAILED'] }, status: 'PENDING' },
            data: {
              paymentStatus: 'PAID',
              isActive: true,
              status: 'ACTIVE',
              razorpayPaymentId,
              startsAt: now,
              expiresAt,
            },
          });
          if (updateResult.count !== 1) {
            throw new AppError('Subscription order is no longer pending.', 409, 'SUBSCRIPTION_NOT_PENDING');
          }
          await tx.restaurantSubscription.updateMany({
            where: { restaurantId: subOrder.restaurantId, isActive: true, id: { not: subOrder.id } },
            data: { isActive: false, status: 'EXPIRED' },
          });

          await tx.subscriptionTransaction.create({
            data: {
              subscriptionId: subOrder.id,
              restaurantId: subOrder.restaurantId,
              amount: subOrder.amount,
              currency: 'INR',
              razorpayPaymentId,
              razorpayOrderId,
              status: 'SUCCESS',
              paidAt: new Date(),
            },
          });
          await tx.subscriptionAuditLog.create({
            data: {
              subscriptionId: subOrder.id,
              action: 'ACTIVATED',
              details: { event, razorpayPaymentId },
            },
          });

          await tx.restaurant.update({
            where: { id: subOrder.restaurantId },
            data: { isSuspended: false, isOpen: true },
          });
        });

        res.status(200).json({ success: true, message: 'SaaS subscription order paid' });
        return;
      }

      // Customer food orders legacy fallback
      const order = await prisma.order.findFirst({
        where: { razorpayOrderId },
        include: { restaurant: true, user: true },
      });

      if (!order) {
        res.status(200).json({ success: true, message: 'Order not found in database' });
        return;
      }

      if (order.paymentStatus === 'PAID') {
        res.status(200).json({ success: true, message: 'Order already marked as PAID' });
        return;
      }

      await prisma.$transaction(async (tx) => {
        await tx.order.update({
          where: { id: order.id },
          data: {
            paymentStatus: 'PAID',
            status: 'CONFIRMED',
            razorpayPaymentId,
          },
        });

        await tx.payment.updateMany({
          where: { orderId: order.id },
          data: {
            status: 'PAID',
            razorpayPaymentId,
          },
        });
      });

      const updatedOrder = await prisma.order.findUnique({
        where: { id: order.id },
        include: { items: { include: { menuItem: true } }, restaurant: true },
      });

      if (updatedOrder) {
        emitOrderStatusUpdate(order.id, order.restaurantId, {
          orderId: order.id,
          status: 'CONFIRMED',
          paymentStatus: 'PAID',
          updatedAt: new Date().toISOString(),
          items: updatedOrder.items,
        });
        emitNewOrder(order.restaurantId, updatedOrder);
      }

      if (order.userId) {
        emitNotification(order.userId, {
          type: 'ORDER_PLACED',
          title: 'Payment Verified via Webhook',
          message: `Your payment for the order at ${order.restaurant.name} was successfully received.`,
        });
      }

      res.status(200).json({ success: true });
      return;
    }

    res.status(200).json({ success: true });
  } catch (error: any) {
    logger.error('[Webhook Error] Processing failed:', error);
    next(error);
  }
}
