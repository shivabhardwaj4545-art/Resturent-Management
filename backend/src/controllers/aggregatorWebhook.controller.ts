import { Request, Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { AppError } from '../utils/AppError';
import {
  ingestAggregatorOrder,
  normalizeAggregatorProvider,
  verifyHmacSignature,
} from '../services/aggregator.service';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

export async function handleAggregatorWebhook(
  req: RawBodyRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const providerParam = String(req.params.provider || req.path.split('/').filter(Boolean)[0] || '');
    const provider = normalizeAggregatorProvider(providerParam);
    const restaurantId = String(req.params.restaurantId || req.body?.restaurantId || '').trim();

    if (!restaurantId) {
      throw new AppError('restaurantId is required in webhook URL or payload.', 400, 'MISSING_RESTAURANT_ID');
    }

    const config = await prisma.integrationConfig.findUnique({
      where: { restaurantId_provider: { restaurantId, provider } },
    });

    if (config && !config.isEnabled) {
      throw new AppError(`${provider} integration is currently disabled for this restaurant.`, 403, 'INTEGRATION_DISABLED');
    }

    const signature =
      (req.headers['x-webhook-signature'] as string | undefined) ||
      (req.headers['x-zomato-signature'] as string | undefined) ||
      (req.headers['x-swiggy-signature'] as string | undefined);

    const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body || {});
    if (config?.webhookSecret && !verifyHmacSignature(rawBody, signature, config.webhookSecret)) {
      await prisma.integrationLog.create({
        data: {
          restaurantId,
          provider,
          direction: 'INBOUND_WEBHOOK',
          endpoint: `webhooks/${provider.toLowerCase()}`,
          statusCode: 401,
          errorMessage: 'Invalid webhook signature',
        },
      });
      throw new AppError('Invalid webhook signature.', 401, 'INVALID_SIGNATURE');
    }

    const result = await ingestAggregatorOrder({
      restaurantId,
      provider,
      payload: req.body || {},
      isSimulated: false,
    });

    res.status(result.deduplicated ? 200 : 201).json({
      success: true,
      deduplicated: result.deduplicated,
      data: { order: result.order },
    });
  } catch (err) {
    next(err);
  }
}
