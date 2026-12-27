import type { Metadata } from 'next';
import { LegalPageLayout } from '@/components/legal/LegalPageLayout';

export const metadata: Metadata = { title: 'Service Delivery' };

export default function ServiceDeliveryPage() {
  return (
    <LegalPageLayout title="Service Delivery">
      <section>
        <h2>Digital service</h2>
        <p>
          EZ- Restaurant plans provide online software access; no physical product is shipped.
          After Razorpay confirms a successful subscription payment, the selected plan is activated
          for the restaurant account. The plan, billing period and price are shown during checkout.
        </p>
      </section>
      <section>
        <h2>Payment or activation issue</h2>
        <p>
          If payment appears successful but the plan is not active, contact{' '}
          <a href="mailto:ssharma636076@gmail.com">ssharma636076@gmail.com</a> with your registered
          account email and payment reference. Do not include passwords, UPI PINs or card security
          codes.
        </p>
      </section>
    </LegalPageLayout>
  );
}
