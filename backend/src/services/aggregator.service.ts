import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { AppError } from '../utils/AppError';
import { emitNewOrder } from './socket.service';
import { logger } from '../utils/logger';

export type AggregatorProvider = 'ZOMATO' | 'SWIGGY';

export interface AggregatorOrderItemInput {
  menuItemId?: string;
  name: string;
  quantity: number;
  unitPrice: number;
  notes?: string;
}

export interface AggregatorOrderPayload {
  externalOrderId?: string;
  customerName?: string;
  customerPhone?: string;
  deliveryAddress?: string;
  specialInstructions?: string;
  isCod?: boolean;
  gstAmount?: number;
  deliveryFee?: number;
  packagingFee?: number;
  discount?: number;
  items?: AggregatorOrderItemInput[];
}

export function normalizeAggregatorProvider(raw: string): AggregatorProvider {
  const upper = String(raw || '').trim().toUpperCase();
  if (upper === 'ZOMATO' || upper === 'SWIGGY') {
    return upper;
  }
  throw new AppError(`Unsupported aggregator provider: ${raw}`, 400, 'INVALID_PROVIDER');
}

export function verifyHmacSignature(
  rawBody: string,
  signature: string | undefined,
  secret: string | null | undefined,
): boolean {
  if (!secret) return true;
  if (!signature) return false;
  const cleanSig = signature.replace(/^sha256=/i, '').trim();
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const sigBuf = Buffer.from(cleanSig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

export async function ingestAggregatorOrder(params: {
  restaurantId: string;
  provider: AggregatorProvider;
  payload: AggregatorOrderPayload;
  isSimulated?: boolean;
}) {
  const { restaurantId, provider, payload, isSimulated = false } = params;

  const restaurant = await prisma.restaurant.findFirst({
    where: { id: restaurantId, deletedAt: null },
    select: { id: true, ownerId: true, name: true },
  });

  if (!restaurant) {
    throw new AppError('Restaurant not found.', 404, 'RESTAURANT_NOT_FOUND');
  }

  const externalOrderId =
    payload.externalOrderId?.trim() ||
    `${provider === 'ZOMATO' ? 'ZOM' : 'SWG'}-${Date.now().toString().slice(-6)}`;

  // Idempotency check so webhook retries never create duplicate orders
  const existing = await prisma.order.findFirst({
    where: {
      restaurantId,
      channel: provider,
      externalOrderId,
      deletedAt: null,
    },
    include: {
      items: {
        include: {
          menuItem: { select: { name: true, imageUrl: true } },
        },
      },
    },
  });

  if (existing) {
    return { order: existing, deduplicated: true };
  }

  // Load restaurant menu items to map incoming external items
  const menuItems = await prisma.menuItem.findMany({
    where: { restaurantId, deletedAt: null },
    orderBy: [{ isAvailable: 'desc' }, { createdAt: 'asc' }],
    select: { id: true, name: true, price: true },
  });

  if (menuItems.length === 0) {
    throw new AppError(
      'Restaurant has no menu items to map incoming aggregator orders. Please add at least one menu item first.',
      400,
      'NO_MENU_ITEMS',
    );
  }

  const incomingItems =
    Array.isArray(payload.items) && payload.items.length > 0
      ? payload.items
      : [
          {
            menuItemId: menuItems[0].id,
            name: menuItems[0].name,
            quantity: 1,
            unitPrice: menuItems[0].price,
          },
        ];

  const mappedItems = incomingItems.map((item) => {
    const qty = Math.max(1, Number(item.quantity) || 1);
    const matched =
      (item.menuItemId && menuItems.find((m) => m.id === item.menuItemId)) ||
      menuItems.find((m) => m.name.trim().toLowerCase() === String(item.name || '').trim().toLowerCase()) ||
      menuItems[0];

    const unitPrice = Number(item.unitPrice) > 0 ? Number(item.unitPrice) : matched.price;
    const subtotal = Math.round(unitPrice * qty * 100) / 100;

    return {
      menuItemId: matched.id,
      quantity: qty,
      unitPrice,
      subtotal,
      addOns: item.name && matched.name.toLowerCase() !== item.name.trim().toLowerCase()
        ? [{ name: `External: ${item.name}`, price: 0 }]
        : [],
    };
  });

  const subtotal = Math.round(mappedItems.reduce((sum, i) => sum + i.subtotal, 0) * 100) / 100;
  const gstAmount = payload.gstAmount !== undefined ? Number(payload.gstAmount) : Math.round(subtotal * 0.05 * 100) / 100;
  const deliveryFee = Number(payload.deliveryFee || 0);
  const packagingFee = Number(payload.packagingFee || 0);
  const discount = Number(payload.discount || 0);
  const total = Math.max(0, Math.round((subtotal + gstAmount + deliveryFee + packagingFee - discount) * 100) / 100);

  const prefix = provider === 'ZOMATO' ? 'ZOM' : 'SWG';
  const orderNumber = `${prefix}-${externalOrderId.slice(-6).toUpperCase()}`;

  const notesParts = [
    isSimulated ? `[SIMULATED ${provider} ORDER]` : `[${provider} LIVE ORDER]`,
    payload.deliveryAddress ? `Address: ${payload.deliveryAddress}` : null,
    payload.specialInstructions || null,
  ].filter(Boolean);

  const createdOrder = await prisma.order.create({
    data: {
      restaurantId,
      guestName: payload.customerName?.trim() || `${provider === 'ZOMATO' ? 'Zomato' : 'Swiggy'} Customer`,
      guestPhone: payload.customerPhone?.trim() || null,
      status: 'PENDING',
      paymentMethod: payload.isCod ? 'COD' : 'RAZORPAY',
      paymentStatus: payload.isCod ? 'PENDING' : 'PAID',
      subtotal,
      gstAmount,
      deliveryFee,
      packagingFee,
      discount,
      total,
      orderNumber,
      orderType: 'DELIVERY',
      channel: provider,
      externalOrderId,
      deliveryStatus: 'PENDING_ACCEPTANCE',
      specialInstructions: notesParts.join(' | '),
      items: {
        create: mappedItems,
      },
    },
    include: {
      items: {
        include: {
          menuItem: { select: { name: true, imageUrl: true } },
        },
      },
    },
  });

  await prisma.integrationLog.create({
    data: {
      restaurantId,
      provider,
      direction: 'INBOUND_WEBHOOK',
      endpoint: isSimulated ? 'simulate-order' : `webhooks/${provider.toLowerCase()}`,
      statusCode: 201,
      requestRedacted: {
        externalOrderId,
        itemCount: mappedItems.length,
        total,
        simulated: isSimulated,
      },
      responseRedacted: {
        orderId: createdOrder.id,
        orderNumber: createdOrder.orderNumber,
      },
    },
  });

  // Push real-time order event to Owner Orders & KDS via Socket.IO
  await emitNewOrder(restaurantId, createdOrder, restaurant.ownerId);
  logger.info(`[Aggregator] ${provider} order ${createdOrder.id} (${externalOrderId}) ingested for restaurant ${restaurantId}`);

  return { order: createdOrder, deduplicated: false };
}
