import type { Metadata } from 'next';
import { LegalPageLayout } from '@/components/legal/LegalPageLayout';

export const metadata: Metadata = { title: 'Privacy Policy' };

export default function PrivacyPolicyPage() {
  return (
    <LegalPageLayout title="Privacy Policy">
      <section>
        <h2>Information we handle</h2>
        <p>
          EZ- Restaurant provides software for restaurant discovery, QR menus, ordering, restaurant
          operations, and subscription management. Depending on how you use the service, we handle
          account details such as name, email address and phone number; restaurant profile, menu,
          staff and order information; and subscription, payment status and transaction references.
          Information you enter into an order or restaurant account may also be processed to provide
          that requested service.
        </p>
      </section>
      <section>
        <h2>Payments</h2>
        <p>
          Payments are processed through Razorpay or the payment method shown at checkout. Payment
          credentials such as UPI PINs and card security codes must be entered only in the payment
          provider’s secure checkout and are not requested by EZ- Restaurant. We receive payment
          references, amounts and status information needed to verify payments, activate
          subscriptions, provide support and maintain transaction records.
        </p>
      </section>
      <section>
        <h2>How information is used and shared</h2>
        <p>
          We use information to provide and secure accounts, menus, orders and subscriptions; process
          payments; respond to support requests; prevent fraud and abuse; and meet legal and
          accounting obligations. Information is shared with service providers, including payment,
          hosting and integrations, only as needed to provide the features you use or comply with
          applicable requirements. Restaurant owners are responsible for the information they collect
          from their own customers and staff.
        </p>
      </section>
      <section>
        <h2>Retention and your requests</h2>
        <p>
          We retain information while it is needed to operate the service and for legitimate
          security, payment, accounting and legal purposes. You may request access to or correction
          of your account information, or ask about deletion, by emailing{' '}
          <a href="mailto:ssharma636076@gmail.com">ssharma636076@gmail.com</a>. Some transaction
          records may need to be retained where required by law or to resolve a payment dispute.
        </p>
      </section>
      <section>
        <h2>Security and changes</h2>
        <p>
          We use safeguards intended to protect information, but no online service can guarantee
          absolute security. We may update this policy when the service or applicable requirements
          change. The latest version will be published on this page.
        </p>
      </section>
      <p>
        For privacy questions, contact{' '}
        <a href="mailto:ssharma636076@gmail.com">ssharma636076@gmail.com</a>.
      </p>
    </LegalPageLayout>
  );
}
