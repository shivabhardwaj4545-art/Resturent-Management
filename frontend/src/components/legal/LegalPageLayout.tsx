import Link from 'next/link';
import type { ReactNode } from 'react';

const legalLinks = [
  { href: '/privacy-policy', label: 'Privacy Policy' },
  { href: '/terms', label: 'Terms' },
  { href: '/cancellation-refunds', label: 'Cancellation & Refunds' },
  { href: '/service-delivery', label: 'Service Delivery' },
  { href: '/contact', label: 'Contact' },
];

export function LegalPageLayout({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <main className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border px-6 py-5">
        <div className="mx-auto flex max-w-4xl items-center justify-between">
          <Link href="/" className="font-display text-lg font-bold">
            EZ- Restaurant
          </Link>
          <Link href="/" className="text-sm text-muted-foreground hover:text-foreground">
            Back to home
          </Link>
        </div>
      </header>
      <article className="mx-auto max-w-3xl px-6 py-12">
        <p className="mb-3 text-sm text-muted-foreground">Last updated: December 27, 2026</p>
        <h1 className="mb-8 font-display text-3xl font-bold">{title}</h1>
        <div className="space-y-7 text-sm leading-7 text-muted-foreground [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-foreground [&_a]:text-orange-500 [&_a]:underline">
          {children}
        </div>
      </article>
      <footer className="border-t border-border px-6 py-6">
        <nav aria-label="Legal and support links" className="mx-auto flex max-w-4xl flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground">
          {legalLinks.map((item) => (
            <Link key={item.href} href={item.href} className="hover:text-foreground">
              {item.label}
            </Link>
          ))}
        </nav>
      </footer>
    </main>
  );
}
