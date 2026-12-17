import type { Metadata, Viewport } from 'next';
import { cookies, headers } from 'next/headers';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import type { HealthReady } from '@poii/contracts';
import { BrandMark, Icon } from '@/components/Icon';
import { Nav } from '@/components/Nav';
import { ErrorCounts } from '@/components/ErrorCounts';
import { PageTiming } from '@/components/PageTiming';
import { ThemeSwitch } from '@/components/ThemeSwitch';
import { TopTitle } from '@/components/TopTitle';
import { apiTry, type Result } from '@/lib/api';
import { currentMe } from '@/lib/me';
import { newChatNav, offered, searchNav, showsMenu } from '@/lib/navigation';
import { isOfflinePage } from '@/lib/offline';
import { offlinePerson } from '@/lib/offline-person';
import { PATH_HEADER } from '@/lib/session';
import { colorSchemeOf, THEME_COOKIE, themeAttribute, themeChoice, themeColors, type ThemeChoice } from '@/lib/theme';
import { recordVisit } from '@/lib/visit';
import { OfflineFrame } from './offline/OfflineFrame';
import { ServiceWorkerRegistration } from './offline/ServiceWorkerRegistration';
import './globals.css';
// POII's own font files, for every page (fonts.ts says what is preloaded and why). Imported for what it builds.
import './fonts';

export const metadata: Metadata = {
  title: { default: 'POII', template: '%s · POII' },
  description: 'POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped.',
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

/**
 * The theme this device chose (ADR-0023 §3, lib/theme.ts): read from its cookie on every request. The offline pages
 * are the exception: the service worker keeps them on the device and they have a frame of their own (OfflineFrame),
 * which follows the device's setting, so the browser's bars around them do too.
 */
async function chosenTheme(): Promise<ThemeChoice> {
  const [jar, incoming] = await Promise.all([cookies(), headers()]);
  if (isOfflinePage(incoming.get(PATH_HEADER))) return 'device';
  return themeChoice(jar.get(THEME_COOKIE)?.value);
}

export async function generateViewport(): Promise<Viewport> {
  const theme = await chosenTheme();
  return {
    // The browser's own bars follow the accent, in the theme the page is shown in (lib/theme.ts THEME_COLOR).
    themeColor: themeColors(theme),
    colorScheme: colorSchemeOf(theme),
    width: 'device-width',
    initialScale: 1,
    // Use the whole screen of a phone with a notch or rounded corners; globals.css keeps content inside the safe areas.
    viewportFit: 'cover',
  };
}

/** The page's path without its query: the proxy passes both in PATH_HEADER. Unknown means a page with the menu. */
function pathOf(path: string | null): string {
  return path?.split(/[?#]/, 1)[0] || '/';
}

/** Whether AI is on, said at the foot of the menu, from the API's readiness answer. */
function aiState(ready: Result<HealthReady>): { on: boolean; title: string } {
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
  // lead to signing in, and no word on AI, which would tell a stranger whether AI is set up here. Nor does the frame ask
  // the API anything for it: no AI state, no menu, and no visit (a guest has none, and the owner opening one of their
  // own links is not a visit to POII).
  const pathname = pathOf(path);
  const withMenu = showsMenu(pathname);
  // Without the menu, nothing would hold the theme switch, so a small one sits at the foot of the page (owner decision
  // 19): signing in, an invitation, a shared page, and "page not found" or an error at such an address. It names no one
  // and asks the API nothing; a choice goes back to the page, the sign-in page with its next (lib/theme
  // themeReturnPath). It is drawn here, not by the pages: a page that imports ThemeSwitch itself changes how the build
  // splits and orders the app's style sheets, and a page's own rules can then lose to globals.css (the Reader's "Marks"
  // link showed on a desktop). The offline page has its own frame, above.
  const themeAtFoot = !withMenu;
  // A page under a secret link (an invitation, a shared page) sends no referrer, so a form posted from it without
  // script reaches POII with no origin, and the request proxy refuses it as from another site. There the switch shows
  // only while scripting is on (its post is then a fetch, which names POII as its origin).
  const themeNeedsScript = pathname.startsWith('/s/') || pathname.startsWith('/invitations/');
  // Each page with the menu is part of the person's visit, so Start can say what changed since the last one (lib/visit).
  const [ready, , me] = withMenu ? await Promise.all([apiTry<HealthReady>('/health/ready'), recordVisit(), currentMe()]) : [null, null, null];
  const ai = ready ? aiState(ready) : null;
  // New chat in the phone's top bar, for whoever the menu offers it to (asking needs `propose`).
  const newChat = withMenu && offered(newChatNav, me?.allowed ?? []);
  // The theme: no attribute means "as the device is set" (the stylesheet's media query); a choice made with the
  // theme switch arrives in the first HTML, so the page never shows in the wrong colours first, script or no script.
  const theme = themeAttribute(await chosenTheme());
  // The application shell (ADR-0023 §2): the same order at every screen size (skip link, the menu, header, page),
  // laid out by globals.css as a menu button with a drawer, an icon rail or a side menu. With the menu, the mark is
  // the menu's own; the header is the phone's top bar (the page's title, search, New chat), and from the tablet's
  // width it is gone. Without the menu, the header shows the mark and the word. There is no footer (the New look has
  // none, owner decision 11): whether AI is on is one quiet line at the foot of the menu.
  return (
    <html lang="en" data-theme={theme}>
      <body>
        <a className="skip-link" href="#main">Skip to content</a>
        <div className="app-shell">
          {withMenu ? (
            <Nav
              status={
                ai ? (
                  <p className="menu-ai" title={ai.title} data-testid="ai-pill">
                    {ai.on ? 'AI on' : 'AI off'}
                  </p>
                ) : null
              }
            />
          ) : null}
          <header className="site-header">
            {withMenu ? (
              <TopTitle />
            ) : (
              <a className="brand" href="/">
                <BrandMark />
                <span>POII</span>
              </a>
            )}
            {ai ? (
              <>
                {/* On a phone the menu's search field is in the closed drawer, so the way to it stands here too. Whether AI
                    is on is said at the foot of the menu, beside what AI cost today (the New look has no bar over the page). */}
                <a className="icon-button" href={searchNav.href} data-testid="header-search">
                  <Icon name="search" />
                  <span className="visually-hidden">{searchNav.label}</span>
                </a>
                {newChat ? (
                  <a className="icon-button" href={newChatNav.href} data-testid="header-new-chat">
                    <Icon name={newChatNav.icon} />
                    <span className="visually-hidden">{newChatNav.label}</span>
                  </a>
                ) : null}
              </>
            ) : null}
          </header>
          <main className="page" id="main" tabIndex={-1}>{children}</main>
          {themeAtFoot ? (
            <div className={themeNeedsScript ? 'page-foot with-script' : 'page-foot'}>
              <ThemeSwitch onPage testId="page-theme" />
            </div>
          ) : null}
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
