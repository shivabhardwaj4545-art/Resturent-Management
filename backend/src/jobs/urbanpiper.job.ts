import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { urbanPiperService } from '../integrations/providers/urbanpiper/service';

let workerTimer: NodeJS.Timeout | null = null;
let reconcileTimer: NodeJS.Timeout | null = null;
let isDraining = false;

export async function drainUrbanPiperJobs(limit = 10): Promise<number> {
  if (isDraining) return 0;
  isDraining = true;
  let processed = 0;

  try {
    const jobs = await prisma.urbanPiperJob.findMany({
      where: {
        status: 'PENDING',
        runAfter: { lte: new Date() },
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });

    for (const job of jobs) {
      const claimed = await prisma.urbanPiperJob.updateMany({
        where: { id: job.id, status: 'PENDING' },
        data: { status: 'PROCESSING' },
      });
      if (claimed.count === 0) continue;

      try {
        await urbanPiperService.processEvent(job.eventId);
        await prisma.urbanPiperJob.update({
          where: { id: job.id },
          data: { status: 'COMPLETED', lastError: null },
        });
        processed += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Job failed';
        const nextAttempt = job.attempts + 1;
        const exhausted = nextAttempt >= job.maxAttempts;
        const backoffSec = Math.min(300, Math.pow(2, nextAttempt) * 5);

        await prisma.urbanPiperJob.update({
          where: { id: job.id },
          data: {
            status: exhausted ? 'FAILED' : 'PENDING',
            attempts: nextAttempt,
            runAfter: new Date(Date.now() + backoffSec * 1000),
            lastError: msg,
          },
        });
        logger.error(`[UrbanPiperWorker] Job ${job.id} (${job.eventType}) failed (attempt ${nextAttempt}/${job.maxAttempts}): ${msg}`);
      }
    }
  } finally {
    isDraining = false;
  }

  return processed;
}

export function triggerUrbanPiperWorker(): void {
  setImmediate(() => {
    drainUrbanPiperJobs().catch((err) => {
      logger.warn('[UrbanPiperWorker] Immediate drain error:', err);
    });
  });
}

export function startUrbanPiperJobs(): void {
  if (!workerTimer) {
    workerTimer = setInterval(() => {
      drainUrbanPiperJobs().catch((err) => {
        logger.warn('[UrbanPiperWorker] Scheduled drain error:', err);
      });
    }, 3000);
    workerTimer.unref();
  }

  // Run reconciliation shortly after startup and every 5 minutes
  setTimeout(() => {
    urbanPiperService.reconcileMissedOrders(2).catch((err) => {
      logger.warn('[UrbanPiperReconcile] Startup reconciliation error:', err);
    });
  }, 15_000).unref();

  if (!reconcileTimer) {
    reconcileTimer = setInterval(() => {
      urbanPiperService.reconcileMissedOrders(2).catch((err) => {
        logger.warn('[UrbanPiperReconcile] Periodic reconciliation error:', err);
      });
    }, 5 * 60 * 1000);
    reconcileTimer.unref();
  }
}
