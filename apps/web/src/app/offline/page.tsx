import type { Metadata } from 'next';
import p from '../problem.module.css';
import { OfflineList } from './OfflineList';

// What the service worker (public/sw.js) shows when a page cannot be fetched (ADR-0015 §10). It keeps one copy of
// this page on the device, so the page is plain and names no one: no menu, no API call, nothing about the person
// (app/offline/OfflineFrame.tsx is its frame). It works without JavaScript like every page.
//
// Shown by the worker in place of the page that was asked for, the address stays that page's, so "Try again" (a link
// to the current address) asks for it again. Opened at /offline itself, "Go to Home" is the way back in (Home, code `start`:
// ADR-0023 §4). Each release installs a worker of its own, which stores that release's copy of this page.
//
// The page never contains the address it is shown under (the worker stores one copy, fetched from /offline), and it
// sends no referrer: that address may be a share link (/s/<secret>, ADR-0016), whose secret must not travel on.
//
// Under it, what this device keeps for reading offline (OfflineList), read from the device after the page loads: the
// stored HTML stays the same for everyone.
export const metadata: Metadata = { title: 'POII cannot be reached', referrer: 'no-referrer' };

export default function OfflinePage() {
  return (
    <>
      <section className={`card empty ${p.calm}`} data-testid="offline">
        <h1>POII cannot be reached right now.</h1>
        <p>This device may be offline, or POII may not be answering. Nothing was lost: what you saved is kept in POII.</p>
        <p>When the connection is back, try again.</p>
        <ul className="quick-links">
          <li>
            {/* An empty href is the current address: the page that could not be fetched. */}
            <a className="button" href="" data-testid="try-again">Try again</a>
          </li>
          <li>
            <a className="button secondary" href="/home">Go to Home</a>
          </li>
        </ul>
      </section>
      <OfflineList />
    </>
  );
}
