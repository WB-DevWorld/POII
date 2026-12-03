import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import type { HealthReady } from '@poii/contracts';
import { BrandMark, Icon } from '@/components/Icon';
import { Nav } from '@/components/Nav';
import { apiTry } from '@/lib/api';
import { isOfflinePage } from '@/lib/offline';
import { ServiceWorkerRegistration } from '@/lib/service-worker';
import { PATH_HEADER } from '@/lib/session';
import { recordVisit } from '@/lib/visit';
import { OfflineFrame } from './offline/OfflineFrame';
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

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every page is rendered per request, never prerendered at build time: its scripts must carry the nonce of the
  // request's Content-Security-Policy (src/proxy.ts), or the browser refuses to run them.
  await connection();
  // The offline page is kept on the device by the service worker: it gets a frame that names no one (ADR-0015 §10).
  if (isOfflinePage((await headers()).get(PATH_HEADER))) return <OfflineFrame>{children}</OfflineFrame>;
  // Each page shown is part of the person's visit, so Start can say what changed since the last one (lib/visit).
  const [ready] = await Promise.all([apiTry<HealthReady>('/health/ready'), recordVisit()]);
  const aiOn = ready.ok && ready.data.aiEnabled === true;
  const pillTitle = !ready.ok
    ? 'API not reachable; AI state unknown, treated as off'
    : aiOn
      ? 'AI-assisted extraction is configured. AI output stays a candidate until a person confirms it.'
      : 'AI assistance is off until a provider is configured';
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
            {/* On a phone, Search sits here (the bottom bar keeps four ways in and More); from 600 px it is in the menu. */}
            <a className="header-action" href="/search" data-testid="header-search">
              <Icon name="search" />
              <span className="visually-hidden">Search</span>
            </a>
            <span className={`status-pill${aiOn ? ' on' : ''}`} title={pillTitle} data-testid="ai-pill">
              {aiOn ? 'AI on' : 'AI off'}
            </span>
          </header>
          <Nav />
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
