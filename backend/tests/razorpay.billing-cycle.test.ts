import { getRazorpayBillingCycle } from '../src/services/payment.razorpay.service';

describe('Razorpay billing cycles', () => {
  it.each(['MONTHLY', 'HALF_YEARLY', 'YEARLY'])('limits the %s autopay mandate to 10 years', (cycle) => {
    const { months, totalCount } = getRazorpayBillingCycle(cycle);
    expect(months * totalCount).toBe(120);
  });
});
