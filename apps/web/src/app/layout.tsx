import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import type { HealthReady } from '@poii/contracts';
import { BrandMark, Icon } from '@/components/Icon';
import { Nav } from '@/components/Nav';
import { apiTry } from '@/lib/api';
import { recordVisit } from '@/lib/visit';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'POII', template: '%s · POII' },
  description: 'Owner-controlled record of evidence, decisions, authority, change history and current state.',
  manifest: '/manifest.webmanifest',
  applicationName: 'POII',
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
      </body>
    </html>
  );
}
