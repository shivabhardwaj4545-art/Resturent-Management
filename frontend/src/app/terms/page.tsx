import type { Metadata } from 'next';
import { LegalPageLayout } from '@/components/legal/LegalPageLayout';

export const metadata: Metadata = { title: 'Terms of Service' };

export default function TermsPage() {
  return (
    <LegalPageLayout title="Terms of Service">
      <section>
        <h2>About the service</h2>
        <p>
          EZ- Restaurant provides online software for restaurant owners and their customers,
          including QR menus, ordering, restaurant-management tools and subscription plans.
          Restaurants remain responsible for their menus, prices, taxes, food preparation,
          availability, delivery and customer service.
        </p>
      </section>
      <section>
        <h2>Accounts and acceptable use</h2>
        <p>
          Provide accurate account information and keep your sign-in credentials private. You are
          responsible for activity under your account and for having the rights and permissions
          needed to submit restaurant, staff and customer information. Do not misuse the service,
          interfere with its security, or use it unlawfully.
        </p>
      </section>
      <section>
        <h2>Plans, payment and renewal</h2>
        <p>
          Plan prices, billing periods and included features are shown before checkout. Paid
          subscriptions are processed through Razorpay and may use a recurring payment mandate.
          Activation follows successful payment verification. Renewal can be stopped through the
          subscription controls or, where supported, through the customer’s UPI or bank app.
          Provider or bank processing may take time; access to a paid period continues until its
          expiry unless the account is otherwise suspended. See{' '}
          <a href="/cancellation-refunds">Cancellation &amp; Refunds</a> for details.
        </p>
      </section>
      <section>
        <h2>Availability and changes</h2>
        <p>
          We work to keep the service available but do not promise uninterrupted operation. Features
          may change to improve or maintain the service. We may restrict access for serious misuse,
          security concerns or non-payment, subject to applicable law.
        </p>
      </section>
      <section>
        <h2>Contact</h2>
        <p>
          Questions about these terms can be sent to{' '}
          <a href="mailto:ssharma636076@gmail.com">ssharma636076@gmail.com</a>.
        </p>
      </section>
    </LegalPageLayout>
  );
}
