import type { Metadata } from 'next';
import { LegalPageLayout } from '@/components/legal/LegalPageLayout';

export const metadata: Metadata = { title: 'Cancellation and Refunds' };

export default function CancellationRefundsPage() {
  return (
    <LegalPageLayout title="Cancellation & Refunds">
      <section>
        <h2>No automatic renewal</h2>
        <p>
          Each subscription payment covers only the period you select. We do not charge you again
          automatically, so there is nothing to cancel. To stop using a paid plan, simply do not pay
          for another period.
        </p>
      </section>
      <section>
        <h2>Current subscription period</h2>
        <p>
          Choosing not to renew does not end a period that has already been paid for. Access remains available until the current paid period expires. We do not
          provide prorated refunds for unused time in an active paid period.
        </p>
      </section>
      <section>
        <h2>Failed or duplicate payments</h2>
        <p>
          A failed checkout does not by itself confirm that EZ- Restaurant received payment. If
          your bank or UPI app shows a debit but the subscription was not activated, or you believe
          you were charged more than once, email{' '}
          <a href="mailto:ssharma636076@gmail.com">ssharma636076@gmail.com</a> with the payment
          reference and date. We will review the transaction with the payment provider and respond
          with the applicable resolution. Never send a UPI PIN, password or card security code.
        </p>
      </section>
    </LegalPageLayout>
  );
}
