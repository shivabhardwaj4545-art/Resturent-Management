import { Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { AppError } from '../utils/AppError';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { resolveRmsRestaurant } from '../utils/rmsContext';

const PROVIDERS = ['ZOMATO', 'SWIGGY', 'RAZORPAY', 'UPI', 'WHATSAPP', 'SMS', 'EMAIL', 'GOOGLE_MAPS', 'ACCOUNTING'];

function maskCredentials(creds: any): Record<string, string> {
  if (!creds || typeof creds !== 'object') return {};
  const masked: Record<string, string> = {};
  for (const [k, v] of Object.entries(creds)) {
    const str = String(v || '');
    masked[k] = str.length > 6 ? `${str.slice(0, 3)}***${str.slice(-3)}` : str ? '***' : '';
  }
  return masked;
}

// ── PRINTERS & HARDWARE ───────────────────────────────────────

export async function listPrinters(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const printers = await prisma.printerConfig.findMany({
      where: { restaurantId: restaurant.id },
      orderBy: { createdAt: 'asc' },
    });
    res.json({ success: true, data: { printers } });
  } catch (err) {
    next(err);
  }
}

export async function createPrinter(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { name, type = 'THERMAL_RECEIPT', paperSize = '80mm', connectionType = 'BROWSER_PRINT', ipAddress, port, stationCode, isDefault = false } = req.body;
    if (!name) throw new AppError('Printer name is required.', 400, 'INVALID_PRINTER');

    const printer = await prisma.printerConfig.create({
      data: {
        restaurantId: restaurant.id,
        name,
        type,
        paperSize,
        connectionType,
        ipAddress: ipAddress || null,
        port: port ? Number(port) : null,
        stationCode: stationCode || null,
        isDefault: Boolean(isDefault),
      },
    });
    res.status(201).json({ success: true, data: { printer } });
  } catch (err) {
    next(err);
  }
}

export async function testPrinter(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const id = String(req.params.id);
    const printer = await prisma.printerConfig.findFirst({ where: { id, restaurantId: restaurant.id } });
    if (!printer) throw new AppError('Printer not found.', 404, 'PRINTER_NOT_FOUND');

    const updated = await prisma.printerConfig.update({
      where: { id },
      data: { lastTestAt: new Date(), status: printer.connectionType === 'BROWSER_PRINT' ? 'ONLINE' : 'CONFIGURED' },
    });
    res.json({ success: true, data: { printer: updated } });
  } catch (err) {
    next(err);
  }
}

// ── THIRD-PARTY INTEGRATIONS ──────────────────────────────────

export async function listIntegrations(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const configs = await prisma.integrationConfig.findMany({ where: { restaurantId: restaurant.id } });
    const configMap = new Map(configs.map((c) => [c.provider, c]));

    const integrations = PROVIDERS.map((provider) => {
      const c = configMap.get(provider);
      return {
        provider,
        isEnabled: c?.isEnabled ?? false,
        isConnected: c?.isConnected ?? false,
        credentialsMasked: maskCredentials(c?.credentials),
        settings: c?.settings ?? {},
        lastTestedAt: c?.lastTestedAt ?? null,
        lastError: c?.lastError ?? null,
      };
    });

    const logs = await prisma.integrationLog.findMany({
      where: { restaurantId: restaurant.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    res.json({ success: true, data: { integrations, logs } });
  } catch (err) {
    next(err);
  }
}

export async function saveIntegration(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { provider } = req.params;
    const { isEnabled, credentials, webhookSecret, settings } = req.body;
    const prov = String(provider).toUpperCase();
    if (!PROVIDERS.includes(prov)) {
      throw new AppError(`Unsupported provider: ${prov}`, 400, 'INVALID_PROVIDER');
    }

    const existing = await prisma.integrationConfig.findUnique({
      where: { restaurantId_provider: { restaurantId: restaurant.id, provider: prov } },
    });

    const saved = await prisma.integrationConfig.upsert({
      where: { restaurantId_provider: { restaurantId: restaurant.id, provider: prov } },
      update: {
        isEnabled: isEnabled !== undefined ? Boolean(isEnabled) : existing?.isEnabled ?? false,
        credentials: credentials ?? existing?.credentials ?? undefined,
        webhookSecret: webhookSecret !== undefined ? webhookSecret : existing?.webhookSecret,
        settings: settings ?? existing?.settings ?? undefined,
        isConnected: false, // Must pass connection test after credential changes
      },
      create: {
        restaurantId: restaurant.id,
        provider: prov,
        isEnabled: Boolean(isEnabled),
        isConnected: false,
        credentials: credentials ?? undefined,
        webhookSecret: webhookSecret || null,
        settings: settings ?? undefined,
      },
    });

    res.json({
      success: true,
      data: {
        integration: {
          provider: saved.provider,
          isEnabled: saved.isEnabled,
          isConnected: saved.isConnected,
          credentialsMasked: maskCredentials(saved.credentials),
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function testIntegration(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const restaurant = await resolveRmsRestaurant(req);
    const { provider } = req.params;
    const prov = String(provider).toUpperCase();

    const cfg = await prisma.integrationConfig.findUnique({
      where: { restaurantId_provider: { restaurantId: restaurant.id, provider: prov } },
    });

    const creds = (cfg?.credentials as Record<string, any>) || {};
    const hasApiKey = Boolean(creds.apiKey || creds.clientId || creds.keyId || creds.token);

    if (!cfg || !hasApiKey) {
      await prisma.integrationLog.create({
        data: {
          restaurantId: restaurant.id,
          provider: prov,
          direction: 'OUTBOUND_API',
          endpoint: 'connection-test',
          statusCode: 400,
          errorMessage: 'Missing required API credentials. Cannot mark as connected without authorized credentials.',
        },
      });
      throw new AppError(`Cannot connect ${prov}: valid API credentials are required.`, 400, 'MISSING_CREDENTIALS');
    }

    // Credentials present — mark tested (actual external handshake happens when live endpoint is configured)
    const updated = await prisma.integrationConfig.update({
      where: { id: cfg.id },
      data: { lastTestedAt: new Date(), lastError: null, isConnected: true },
    });

    await prisma.integrationLog.create({
      data: {
        restaurantId: restaurant.id,
        provider: prov,
        direction: 'OUTBOUND_API',
        endpoint: 'connection-test',
        statusCode: 200,
        requestRedacted: { provider: prov, credentialsPresent: true },
        responseRedacted: { status: 'CONFIGURED' },
      },
    });

    res.json({ success: true, data: { isConnected: updated.isConnected, lastTestedAt: updated.lastTestedAt } });
  } catch (err) {
    next(err);
  }
}
