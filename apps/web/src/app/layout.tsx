import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import type { HealthReady } from '@poii/contracts';
import { BrandMark, Icon } from '@/components/Icon';
import { Nav } from '@/components/Nav';
import { ErrorCounts } from '@/components/ErrorCounts';
import { PageTiming } from '@/components/PageTiming';
import { apiTry, type Result } from '@/lib/api';
import { showsMenu } from '@/lib/navigation';
import { isOfflinePage } from '@/lib/offline';
import { offlinePerson } from '@/lib/offline-person';
import { PATH_HEADER } from '@/lib/session';
import { recordVisit } from '@/lib/visit';
import { OfflineFrame } from './offline/OfflineFrame';
import { ServiceWorkerRegistration } from './offline/ServiceWorkerRegistration';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'POII', template: '%s · POII' },
  description: 'Keep what was decided, who decided it and where it was said, quoted from your own conversations and documents.',
  manifest: '/manifest.webmanifest',
  applicationName: 'POII',
  // The installable app (ADR-0015 §10). scripts/make-icons.ts renders the PNG icons from icon.svg. Files under
  // /icons/ are outside the request proxy, so they load without a session. iOS "Add to Home Screen" takes the
  // apple-touch-icon and the title below; the manifest's `display: standalone` opens the app in its own window.
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  appleWebApp: { capable: true, title: 'POII', statusBarStyle: 'default' },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#1c1f23' },
  ],
  width: 'device-width',
  initialScale: 1,
  // Use the whole screen of a phone with a notch or rounded corners; globals.css keeps content inside the safe areas.
  viewportFit: 'cover',
};

/** The page's path without its query: the proxy passes both in PATH_HEADER. Unknown means a page with the menu. */
function pathOf(path: string | null): string {
  return path?.split(/[?#]/, 1)[0] || '/';
}

/** What the header's AI pill says, from the API's readiness answer. */
function aiPill(ready: Result<HealthReady>): { on: boolean; title: string } {
  const on = ready.ok && ready.data.aiEnabled === true;
  const title = !ready.ok
    ? 'API not reachable; AI state unknown, treated as off'
    : on
      ? 'AI-assisted extraction is configured. AI output stays a candidate until a person confirms it.'
      : 'AI assistance is off until a provider is configured';
  return { on, title };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every page is rendered per request, never prerendered at build time: its scripts must carry the nonce of the
  // request's Content-Security-Policy (src/proxy.ts), or the browser refuses to run them.
  await connection();
  const path = (await headers()).get(PATH_HEADER);
  // The offline page is kept on the device by the service worker: it gets a frame that names no one (ADR-0015 §10).
  if (isOfflinePage(path)) return <OfflineFrame>{children}</OfflineFrame>;
  // A page without the menu (lib/navigation showsMenu: signing in, an invitation, a shared page) is for someone who is
  // not in POII yet, or a guest with a share link. Its header keeps only the POII mark: no Search, which would only
  // lead to signing in, and no AI pill, which would tell a stranger whether AI is set up here. Nor does the frame ask
  // the API anything for it: no AI state, no menu, and no visit (a guest has none, and the owner opening one of their
  // own links is not a visit to POII).
  const withMenu = showsMenu(pathOf(path));
  // Each page with the menu is part of the person's visit, so Start can say what changed since the last one (lib/visit).
  const [ready] = withMenu ? await Promise.all([apiTry<HealthReady>('/health/ready'), recordVisit()]) : [null];
  const pill = ready ? aiPill(ready) : null;
  // The application shell (ADR-0015 §7): the same order at every screen size (skip link, header, navigation,
  // page, footer), laid out by globals.css as a bottom bar, an icon rail or a side menu.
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
            {pill ? (
              <>
                {/* On a phone, Search sits here (the bottom bar keeps four ways in and More); from 600 px it is in the menu. */}
                <a className="header-action" href="/search" data-testid="header-search">
                  <Icon name="search" />
                  <span className="visually-hidden">Search</span>
                </a>
                <span className={`status-pill${pill.on ? ' on' : ''}`} title={pill.title} data-testid="ai-pill">
                  {pill.on ? 'AI on' : 'AI off'}
                </span>
              </>
            ) : null}
          </header>
          {withMenu ? <Nav /> : null}
          <main className="page" id="main" tabIndex={-1}>{children}</main>
          <footer className="site-footer">
            <span>Version {process.env.GIT_SHA?.slice(0, 12) ?? 'dev'}</span>
            <span>Own the knowledge, rent the intelligence.</span>
          </footer>
        </div>
        {/* Who is signed in, for offline reading: the worker keeps one person's copies at a time (lib/offline-person).
            A page without the menu tells it no one, and asks the API nothing for it. */}
        <ServiceWorkerRegistration gitSha={process.env.GIT_SHA} person={withMenu ? await offlinePerson() : undefined} />
        {/* ADR-0015 Targets: how fast pages are for signed-in people, as route templates and numbers only. */}
        {withMenu ? <PageTiming /> : null}
        {/* ADR-0015 Targets: what failed in a signed-in person's browser, as route templates and a kind only. */}
        {withMenu ? <ErrorCounts /> : null}
      </body>
    </html>
  );
}
