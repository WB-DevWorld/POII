import type { Metadata } from 'next';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { primaryNav, searchNav } from '@/lib/navigation';
import s from './problem.module.css';

// Shown for an address POII does not have. It replaces Next's built-in page, whose inline styles the
// Content-Security-Policy refuses (ADR-0015 §8), keeps that page's words, and offers the ways back in, under the
// menu's own words (lib/navigation). Drawn as an empty state (.card.empty): centred, one button, the other ways in
// as links.
export const metadata: Metadata = { title: 'Page not found' };

const home = primaryNav[0]!;
const files = primaryNav[3]!;

export default function NotFound() {
  return (
    <section className={`card empty ${s.calm}`} data-testid="not-found">
      <h1>This page could not be found.</h1>
      <p>
        The address may be mistyped, or what it pointed to was deleted. Nothing you saved is affected. Check the address, or start again
        from one of these:
      </p>
      <ul className="quick-links">
        <li>
          <a className="button" href={home.href}>Go to {home.label}</a>
        </li>
        <li>
          <a className="link" href={files.href}>{files.label}</a>
        </li>
        <li>
          <a className="link" href={searchNav.href}>{searchNav.label}</a>
        </li>
      </ul>
      <TechnicalDetails testId="not-found-details" rows={[['Status', '404 (not found)']]} />
    </section>
  );
}
