import { prisma } from '../../../lib/prisma';
import { decryptSecret, redactLogPayload } from '../../crypto';
import { logger } from '../../../utils/logger';

export interface UrbanPiperClientConfig {
  bizId: string;
  apiUsername: string;
  apiKey: string;
  baseUrl: string;
  restaurantId?: string | null;
}

export interface UrbanPiperApiResponse<T = Record<string, unknown>> {
  ok: boolean;
  statusCode: number;
  data: T;
  errCode?: string;
  message?: string;
}

interface RateBucket {
  timestamps: number[];
  lockedUntil: number;
}

// Per-biz sliding window rate limiter to respect UrbanPiper throttles:
// - order status: 100 req/min (429 locks out for 60s)
// - stores / availability: 20 req/min
// - menu push: 1 req / 5s
// - webhook registration: 5 req/min
const rateBuckets = new Map<string, RateBucket>();

async function acquireRateSlot(bucketKey: string, maxRequests: number, windowMs: number): Promise<void> {
  const now = Date.now();
  let bucket = rateBuckets.get(bucketKey);
  if (!bucket) {
    bucket = { timestamps: [], lockedUntil: 0 };
    rateBuckets.set(bucketKey, bucket);
  }

  if (bucket.lockedUntil > now) {
    const waitMs = bucket.lockedUntil - now;
    await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 5000)));
  }

  bucket.timestamps = bucket.timestamps.filter((t) => now - t < windowMs);
  if (bucket.timestamps.length >= maxRequests) {
    const oldest = bucket.timestamps[0];
    const waitMs = Math.max(250, windowMs - (now - oldest) + 50);
    await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 6000)));
    bucket.timestamps = bucket.timestamps.filter((t) => Date.now() - t < windowMs);
  }
  bucket.timestamps.push(Date.now());
}

export function markRateLimitLockout(bucketKey: string, durationMs = 60_000): void {
  const bucket = rateBuckets.get(bucketKey) || { timestamps: [], lockedUntil: 0 };
  bucket.lockedUntil = Date.now() + durationMs;
  rateBuckets.set(bucketKey, bucket);
}

export function getUrbanPiperBaseUrl(env?: string): string {
  if (process.env.URBANPIPER_BASE_URL) {
    return process.env.URBANPIPER_BASE_URL.replace(/\/+$/, '');
  }
  return env === 'PRODUCTION' ? 'https://api.urbanpiper.com' : 'https://pos-int.urbanpiper.com';
}

export async function resolveAccountForRestaurant(restaurantId: string): Promise<UrbanPiperClientConfig> {
  // Prefer restaurant-specific account, fallback to partner-level account via store link
  // TODO(confirm with pos.support@urbanpiper.com): confirm partner-level vs per-restaurant biz_id credential model in production.
  const direct = await prisma.urbanPiperAccount.findFirst({
    where: { restaurantId, status: 'ACTIVE' },
    orderBy: { createdAt: 'desc' },
  });

  const viaStore = direct
    ? null
    : await prisma.urbanPiperStore.findFirst({
        where: { restaurantId },
        include: { account: true },
      });

  const account = direct || viaStore?.account;
  if (!account) {
    throw new Error(`No active UrbanPiper account configured for restaurant ${restaurantId}`);
  }

  return {
    bizId: account.bizId,
    apiUsername: account.apiUsername,
    apiKey: decryptSecret(account.apiKeyEncrypted),
    baseUrl: getUrbanPiperBaseUrl(account.env),
    restaurantId: account.restaurantId || restaurantId,
  };
}

export class UrbanPiperClient {
  private readonly maxRetries = 3;

  async request<T = Record<string, unknown>>(params: {
    config: UrbanPiperClientConfig;
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    path: string;
    body?: unknown;
    rateBucket?: { key: string; maxRequests: number; windowMs: number };
    correlationId?: string;
    noRetryOn400?: boolean;
  }): Promise<UrbanPiperApiResponse<T>> {
    const { config, method, path, body, rateBucket, correlationId, noRetryOn400 } = params;
    const url = `${config.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const bucketKey = rateBucket ? `${config.bizId}:${rateBucket.key}` : `${config.bizId}:default`;

    let attempt = 0;
    let lastStatus = 500;
    let lastData: Record<string, unknown> = {};

    while (attempt <= this.maxRetries) {
      if (rateBucket) {
        await acquireRateSlot(bucketKey, rateBucket.maxRequests, rateBucket.windowMs);
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);

      try {
        const res = await fetch(url, {
          method,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `apikey ${config.apiUsername}:${config.apiKey}`,
            'X-UPR-Biz-Id': config.bizId,
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
        clearTimeout(timeout);

        lastStatus = res.status;
        const text = await res.text();
        try {
          lastData = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        } catch {
          lastData = { raw: text.slice(0, 500) };
        }

        const errCode = typeof lastData.err_code === 'string' ? lastData.err_code : undefined;
        const message = typeof lastData.message === 'string' ? lastData.message : undefined;

        await this.writeLog({
          restaurantId: config.restaurantId || 'PARTNER',
          endpoint: path,
          statusCode: res.status,
          requestBody: body,
          responseBody: lastData,
          errorMessage: res.ok ? null : message || `HTTP ${res.status}`,
          correlationId,
        });

        if (res.status === 429) {
          markRateLimitLockout(bucketKey, 60_000);
          if (attempt < this.maxRetries) {
            const backoffMs = Math.min(60_000, 1500 * Math.pow(2, attempt));
            logger.warn(`[UrbanPiper] 429 rate limited on ${path}, backing off ${backoffMs}ms (correlationId=${correlationId || 'n/a'})`);
            await new Promise((r) => setTimeout(r, backoffMs));
            attempt += 1;
            continue;
          }
        }

        if (res.status === 400 && noRetryOn400) {
          return { ok: false, statusCode: res.status, data: lastData as T, errCode, message };
        }

        if (res.status >= 500 && attempt < this.maxRetries) {
          const backoffMs = 500 * Math.pow(2, attempt);
          await new Promise((r) => setTimeout(r, backoffMs));
          attempt += 1;
          continue;
        }

        return {
          ok: res.ok,
          statusCode: res.status,
          data: lastData as T,
          errCode,
          message,
        };
      } catch (err) {
        clearTimeout(timeout);
        const errMsg = err instanceof Error ? err.message : 'Network error';
        await this.writeLog({
          restaurantId: config.restaurantId || 'PARTNER',
          endpoint: path,
          statusCode: 0,
          requestBody: body,
          responseBody: { error: errMsg },
          errorMessage: errMsg,
          correlationId,
        });

        if (attempt < this.maxRetries) {
          await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt)));
          attempt += 1;
          continue;
        }
        return {
          ok: false,
          statusCode: 0,
          data: {} as T,
          message: errMsg,
        };
      }
    }

    return {
      ok: false,
      statusCode: lastStatus,
      data: lastData as T,
    };
  }

  private async writeLog(params: {
    restaurantId: string;
    endpoint: string;
    statusCode: number;
    requestBody: unknown;
    responseBody: unknown;
    errorMessage: string | null;
    correlationId?: string;
  }): Promise<void> {
    try {
      await prisma.integrationLog.create({
        data: {
          restaurantId: params.restaurantId,
          provider: 'URBANPIPER',
          direction: 'OUTBOUND_API',
          endpoint: params.endpoint,
          statusCode: params.statusCode,
          requestRedacted: {
            correlationId: params.correlationId || null,
            ...redactLogPayload(params.requestBody),
          } as object,
          responseRedacted: redactLogPayload(params.responseBody) as object,
          errorMessage: params.errorMessage,
        },
      });
    } catch (logErr) {
      logger.warn('[UrbanPiper] Failed to write IntegrationLog:', logErr);
    }
  }
}

export const urbanPiperClient = new UrbanPiperClient();
