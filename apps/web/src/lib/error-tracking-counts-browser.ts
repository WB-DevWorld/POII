// ADR-0015 Targets, "Errors", in a signed-in person's browser: failures only the browser sees are counted, as page
// timing is reported (lib/page-timing.ts). components/ErrorCounts.tsx starts this on every page with the menu, after the
// page has hydrated; without JavaScript nothing is counted or sent. The kinds:
// - `error`: an uncaught error of the page's own scripts (not one from a script of another origin, such as a browser
//   extension's, nor one the browser muted);
// - `rejection`: a promise rejection nothing handled;
// - `page`: the error page (app/error.tsx, app/global-error.tsx) for an error raised in the browser;
// - `form`: the error page within a minute of the person sending a form in this view, for an error raised in the
//   browser: the post never reached POII, or its action no longer exists after an update (lib/update-error.ts).
// The error page for an error the server raised is not counted here: the web server has counted it
// (lib/error-tracking-counts.ts).
//
// What one count holds: `{ kind, route }`, the kind above and the page's route template from PAGE_ROUTES
// (`/sources/[id]/read`); a page not listed sends nothing. Never the error's message or stack, the address or its
// query, the title, the user agent, the device, the person or any text of the page: the error itself is never read.
// It goes by sendBeacon (or a keepalive fetch) to POII's own POST /api/web-errors, which checks it and passes it on to
// the API, which adds one to a counter on /metrics and keeps nothing else.
//
// At most one count of each kind per page view (a view ends when the address changes inside the app), and at most
// MAX_COUNTS_PER_DOCUMENT per document, so an error that repeats in a loop is counted once.
import { onErrorPage } from './error-page-signal';
import { pageRouteOf, sendReport, type PageRoute, type TimingHost } from './page-timing';

/** POII's own route handler (app/api/web-errors/route.ts), which passes the count on to the API. */
export const WEB_ERRORS_ENDPOINT = '/api/web-errors';
export const BROWSER_ERROR_KINDS = ['error', 'rejection', 'page', 'form'] as const;
export type BrowserErrorKind = (typeof BROWSER_ERROR_KINDS)[number];
export type BrowserErrorCount = { kind: BrowserErrorKind; route: PageRoute };
/** An error page this soon after a form was sent is counted as that form's failure. */
export const FORM_WINDOW_MS = 60_000;
/** A document sends at most this many counts, whatever happens in it. */
export const MAX_COUNTS_PER_DOCUMENT = 20;

type Listener = (event: Event) => void;

/** The parts of `window` the counts use, so tests can hand them a fake one. */
export interface ErrorCountHost extends Pick<TimingHost, 'navigator' | 'fetch'> {
  addEventListener(type: string, listener: Listener, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: string, listener: Listener, options?: boolean | EventListenerOptions): void;
  location: { pathname: string; origin: string };
  performance: { now(): number };
}

export interface ErrorCounts {
  /** The address changed inside the app: a new view. */
  navigated(pathname: string): void;
  /** Stops listening for errors. An error page shown after this (the whole layout failed) is still counted. */
  stop(): void;
}

/**
 * Whether an error event comes from the page's own scripts: its script's address is of this origin, or it has none (an
 * inline script) and the browser did not mute it. A browser mutes the error of another origin's script: no address
 * and no error object. Only whether these are there is looked at, never what they hold.
 */
export function fromThisPage(event: { filename?: unknown; error?: unknown }, origin: string): boolean {
  const filename = event.filename;
  if (typeof filename !== 'string' || filename === '') return event.error !== null && event.error !== undefined;
  try {
    return new URL(filename).origin === origin;
  } catch {
    return false;
  }
}

/** Starts counting the failures of the page now shown. */
export function startErrorCounts(
  host: ErrorCountHost,
  send: (count: BrowserErrorCount) => void = count => sendReport(host, count, WEB_ERRORS_ENDPOINT),
): ErrorCounts {
  let pathname = host.location.pathname;
  let sentInView = new Set<BrowserErrorKind>();
  let lastSubmit = Number.NEGATIVE_INFINITY;
  let sent = 0;

  const count = (kind: BrowserErrorKind) => {
    const route = pageRouteOf(pathname);
    if (!route || sentInView.has(kind) || sent >= MAX_COUNTS_PER_DOCUMENT) return;
    sentInView.add(kind);
    sent++;
    send({ kind, route });
  };

  const listeners: Array<[string, Listener, AddEventListenerOptions]> = [
    ['error', event => { if (fromThisPage(event as ErrorEvent, host.location.origin)) count('error'); }, {}],
    ['unhandledrejection', () => count('rejection'), {}],
    // Before the page's own handlers, which may stop the event: only the moment is kept, never the form.
    ['submit', () => { lastSubmit = host.performance.now(); }, { capture: true }],
  ];
  for (const [type, listener, options] of listeners) host.addEventListener(type, listener, options);
  onErrorPage(fromServer => {
    if (!fromServer) count(host.performance.now() - lastSubmit <= FORM_WINDOW_MS ? 'form' : 'page');
  });

  return {
    navigated(next) {
      if (next === pathname) return;
      pathname = next;
      sentInView = new Set();
      lastSubmit = Number.NEGATIVE_INFINITY;
    },
    stop() {
      for (const [type, listener, options] of listeners) host.removeEventListener(type, listener, options);
    },
  };
}
