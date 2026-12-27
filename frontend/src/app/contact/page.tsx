import type { Metadata } from 'next';
import { LegalPageLayout } from '@/components/legal/LegalPageLayout';

export const metadata: Metadata = { title: 'Contact and Support' };

export default function ContactPage() {
  return (
    <LegalPageLayout title="Contact & Support">
      <p>
        For account, technical, subscription, cancellation or payment questions, email{' '}
        <a href="mailto:ssharma636076@gmail.com">ssharma636076@gmail.com</a>.
      </p>
      <p>
        For payment questions, include the registered account email, payment date and Razorpay
        payment reference when available. Do not email passwords, UPI PINs, card numbers or card
        security codes.
      </p>
    </LegalPageLayout>
  );
}
