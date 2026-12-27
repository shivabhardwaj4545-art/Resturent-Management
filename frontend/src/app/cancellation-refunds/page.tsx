import type { Metadata } from 'next';
import { LegalPageLayout } from '@/components/legal/LegalPageLayout';

export const metadata: Metadata = { title: 'Cancellation and Refunds' };

export default function CancellationRefundsPage() {
  return (
    <LegalPageLayout title="Cancellation & Refunds">
      <section>
        <h2>Cancel recurring renewal</h2>
        <p>
          You can stop future renewals from your subscription controls or, where supported, from
          the UPI or bank app that manages your payment mandate. The cancellation takes effect after
          Razorpay and the relevant payment provider or bank process it. Keep the provider’s
          confirmation for your records.
        </p>
      </section>
      <section>
        <h2>Current subscription period</h2>
        <p>
          Cancellation stops future renewal; it does not automatically end a period that has already
          been paid for. Access remains available until the current paid period expires. We do not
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
