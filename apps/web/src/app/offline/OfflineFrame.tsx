import type { ReactNode } from 'react';
import { BrandMark } from '@/components/Icon';
import { ServiceWorkerRegistration } from './ServiceWorkerRegistration';

/**
 * The page frame of the offline page (ADR-0015 §10), in place of the root layout's. The service worker keeps a copy
 * of the offline page on the device, so its frame holds nothing that depends on who is signed in or on the API: no
 * menu (the menu asks GET /v1/me what the person may do), no AI status, no visit noted. The skip link, the POII mark
 * and the footer stay, so it looks like POII and reads like the other pages.
 */
export function OfflineFrame({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main">Skip to content</a>
        <div className="app-shell">
          <header className="site-header">
            <a className="brand" href="/">
              <BrandMark />
              <span>POII</span>
            </a>
          </header>
          <main className="page" id="main" tabIndex={-1}>{children}</main>
          <footer className="site-footer">
            <span>Version {process.env.GIT_SHA?.slice(0, 12) ?? 'dev'}</span>
            <span>Own the knowledge, rent the intelligence.</span>
          </footer>
        </div>
        <ServiceWorkerRegistration gitSha={process.env.GIT_SHA} />
      </body>
    </html>
  );
}
