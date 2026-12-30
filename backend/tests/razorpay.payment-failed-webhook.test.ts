const mockPrisma = {
  restaurantSubscription: {
    findFirst: jest.fn(),
    updateMany: jest.fn(),
  },
  subscriptionTransaction: {
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  subscriptionAuditLog: {
    create: jest.fn(),
  },
  $transaction: jest.fn(),
};

jest.mock('../src/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('../src/services/payment.razorpay.service', () => ({
  verifyRazorpayWebhookSignature: jest.fn(() => true),
}));

import { handleRazorpayWebhook } from '../src/controllers/webhook.controller';

describe('Razorpay failed payment webhook', () => {
  const subscription = {
    id: 'local_subscription_1',
    restaurantId: 'restaurant_1',
    amount: 8994,
  };
  const paymentEntity = {
    id: 'pay_failed_1',
    subscription_id: 'sub_razorpay_1',
    order_id: null,
    amount: 899400,
    currency: 'INR',
    error_reason: 'payment_failed',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.restaurantSubscription.findFirst.mockResolvedValue(subscription);
    mockPrisma.subscriptionTransaction.findFirst.mockResolvedValue(null);
    mockPrisma.$transaction.mockImplementation((callback: (tx: typeof mockPrisma) => unknown) =>
      callback(mockPrisma)
    );
  });

  async function sendFailedPaymentWebhook() {
    const body = {
      event: 'payment.failed',
      payload: { payment: { entity: paymentEntity } },
    };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();

    await handleRazorpayWebhook({
      headers: { 'x-razorpay-signature': 'signed' },
      body,
      rawBody: Buffer.from(JSON.stringify(body)),
    } as never, res as never, next);

    expect(next).not.toHaveBeenCalled();
    return res;
  }

  it('records a failed payment transaction and audit entry', async () => {
    const res = await sendFailedPaymentWebhook();

    expect(mockPrisma.subscriptionTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subscriptionId: subscription.id,
        restaurantId: subscription.restaurantId,
        amount: 8994,
        currency: 'INR',
        razorpayPaymentId: paymentEntity.id,
        status: 'FAILED',
      }),
    });
    expect(mockPrisma.subscriptionAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subscriptionId: subscription.id,
        action: 'PAYMENT_FAILED',
      }),
    });
    expect(mockPrisma.restaurantSubscription.updateMany).toHaveBeenCalledWith({
      where: { id: subscription.id, paymentStatus: { not: 'PAID' } },
      data: { paymentStatus: 'FAILED' },
    });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('does not duplicate the failed transaction or audit entry on webhook retries', async () => {
    mockPrisma.subscriptionTransaction.findFirst.mockResolvedValue({
      id: 'transaction_1',
      subscriptionId: subscription.id,
      status: 'FAILED',
    });

    await sendFailedPaymentWebhook();

    expect(mockPrisma.subscriptionTransaction.create).not.toHaveBeenCalled();
    expect(mockPrisma.subscriptionTransaction.update).not.toHaveBeenCalled();
    expect(mockPrisma.subscriptionAuditLog.create).not.toHaveBeenCalled();
  });
});
