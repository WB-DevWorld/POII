import type { Metadata } from 'next';
import { TechnicalDetails } from '@/components/TechnicalDetails';

// Shown for an address POII does not have. It replaces Next's built-in page, whose inline styles the
// Content-Security-Policy refuses (ADR-0015 §8), keeps that page's words, and offers the ways back in.
export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <section className="card" data-testid="not-found">
      <h1>This page could not be found.</h1>
      <p>
        The address may be mistyped, or what it pointed to was deleted. Nothing you saved is affected. Check the address, or start again
        from one of these:
      </p>
      <ul className="quick-links">
        <li>
          <a className="button" href="/home">Go to Home</a>
        </li>
        <li>
          <a className="button secondary" href="/files">All files and folders</a>
        </li>
        <li>
          <a className="button secondary" href="/search">Search or jump to</a>
        </li>
      </ul>
      <TechnicalDetails testId="not-found-details" rows={[['Status', '404 (not found)']]} />
    </section>
  );
}
