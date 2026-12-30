import type { Prisma } from '@prisma/client';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * End date for a plan paid now. Renewing the same paid plan early keeps the days that are left on it.
 */
export async function getPaidPeriodEnd(
  tx: Pick<Prisma.TransactionClient, 'restaurantSubscription'>,
  params: { subscriptionId: string; restaurantId: string; planId: string; days: number; now: Date }
): Promise<Date> {
  const current = await tx.restaurantSubscription.findFirst({
    where: {
      id: { not: params.subscriptionId },
      restaurantId: params.restaurantId,
      planId: params.planId,
      isActive: true,
      paymentStatus: 'PAID',
      expiresAt: { gt: params.now },
    },
    orderBy: { expiresAt: 'desc' },
    select: { expiresAt: true },
  });
  const from = current ? current.expiresAt : params.now;
  return new Date(from.getTime() + params.days * DAY_MS);
}
