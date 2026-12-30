const mockPrisma = {
  subscriptionPlan: {
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  restaurantSubscription: { count: jest.fn() },
};

jest.mock('../src/lib/prisma', () => ({ prisma: mockPrisma }));

import { createSubscriptionPlan, deleteSubscriptionPlan, updateSubscriptionPlan } from '../src/controllers/admin.controller';

describe('Subscription plan management', () => {
  const paidPlan = { id: 'plan_paid', name: 'Hotel Luxury Suite', price: 1499 };

  beforeEach(() => {
    jest.resetAllMocks();
    mockPrisma.restaurantSubscription.count.mockResolvedValue(0);
  });

  async function call(handler: typeof deleteSubscriptionPlan, req: object) {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    await handler(req as never, res as never, next);
    return { res, next };
  }

  it('archives an unused plan so subscription history keeps its reference', async () => {
    mockPrisma.subscriptionPlan.findFirst.mockResolvedValue(paidPlan);
    const { res, next } = await call(deleteSubscriptionPlan, { params: { id: paidPlan.id } });

    expect(next).not.toHaveBeenCalled();
    expect(mockPrisma.subscriptionPlan.delete).not.toHaveBeenCalled();
    expect(mockPrisma.subscriptionPlan.update).toHaveBeenCalledWith({
      where: { id: paidPlan.id },
      data: { archivedAt: expect.any(Date) },
    });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  it('refuses while an existing restaurant is actively using the plan', async () => {
    mockPrisma.subscriptionPlan.findFirst.mockResolvedValue(paidPlan);
    mockPrisma.restaurantSubscription.count.mockResolvedValue(2);
    const { next } = await call(deleteSubscriptionPlan, { params: { id: paidPlan.id } });

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400, code: 'PLAN_IN_USE' }));
    expect(mockPrisma.subscriptionPlan.update).not.toHaveBeenCalled();
  });

  it('refuses to delete the trial plan assigned to new restaurants', async () => {
    mockPrisma.subscriptionPlan.findFirst.mockResolvedValue({ id: 'plan_trial', price: 0 });
    const { next } = await call(deleteSubscriptionPlan, { params: { id: 'plan_trial' } });

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400, code: 'DEFAULT_TRIAL_PLAN' }));
    expect(mockPrisma.subscriptionPlan.update).not.toHaveBeenCalled();
  });

  it('updates the plan name, price and features', async () => {
    mockPrisma.subscriptionPlan.findFirst.mockResolvedValue({ ...paidPlan, platformType: 'HOTEL' });
    const { next } = await call(updateSubscriptionPlan, {
      params: { id: paidPlan.id },
      body: { name: ' Hotel Plus ', price: 1999, features: { qrCodes: 40 } },
    });

    expect(next).not.toHaveBeenCalled();
    expect(mockPrisma.subscriptionPlan.update).toHaveBeenCalledWith({
      where: { id: paidPlan.id },
      data: { name: 'Hotel Plus', price: 1999, platformType: 'HOTEL', features: { qrCodes: 40 } },
    });
  });

  it.each([
    [0, 'PLAN_TYPE_CHANGE'],
    [-5, 'INVALID_PLAN_PRICE'],
    ['', 'INVALID_PLAN_PRICE'],
  ])('rejects price %p for a paid plan', async (price, code) => {
    mockPrisma.subscriptionPlan.findFirst.mockResolvedValue({ ...paidPlan, platformType: 'HOTEL' });
    const { next } = await call(updateSubscriptionPlan, { params: { id: paidPlan.id }, body: { price } });

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400, code }));
    expect(mockPrisma.subscriptionPlan.update).not.toHaveBeenCalled();
  });

  it('restores an archived plan when its name is reused', async () => {
    mockPrisma.subscriptionPlan.findFirst.mockResolvedValue({ id: paidPlan.id });
    const { next } = await call(createSubscriptionPlan, {
      body: { name: paidPlan.name, price: 1999, platformType: 'HOTEL', features: [] },
    });

    expect(next).not.toHaveBeenCalled();
    expect(mockPrisma.subscriptionPlan.create).not.toHaveBeenCalled();
    expect(mockPrisma.subscriptionPlan.update).toHaveBeenCalledWith({
      where: { id: paidPlan.id },
      data: expect.objectContaining({ price: 1999, archivedAt: null }),
    });
  });
});
