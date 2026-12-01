import type { Metadata } from 'next';

// Shown for an address POII does not have. It replaces Next's built-in page, whose inline styles the
// Content-Security-Policy refuses (ADR-0015 §8), and keeps that page's words.
export const metadata: Metadata = { title: '404: This page could not be found.' };

export default function NotFound() {
  return (
    <section className="card" data-testid="not-found">
      <h1>This page could not be found.</h1>
      <p className="hint mono">404</p>
    </section>
  );
}
