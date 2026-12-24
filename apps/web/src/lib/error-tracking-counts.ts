// ADR-0015 Targets, "Errors": under 0.5% of requests fail on POII's side. The web app has no /metrics of its own, so it
// counts its own server errors in the API's (POST /v1/web-errors, the way page timing reaches the API): Next hands every
// server-side error of a page render, server action, route handler or the proxy to onRequestError in
// src/instrumentation.ts, which passes on Next's route type and route template and the request's headers; this module
// sends `{ side: 'server', kind, route }` and nothing else. The route is one of the web app's own templates
// (`/sources/[id]`), from Next's build, never the address that was asked for; `other` for one it does not list.
// Never the path, query, body, the error's message, digest or stack, or any header but the person's session.
//
// The session is the failing request's own POII session cookie, passed on as every call to the API passes it
// (lib/session sessionHeaders): the API counts only for a signed-in person, as it does page timing. A request without
// one (signing in, a guest's shared page) is not counted. No answer waits for the count: it is sent in the background,
// and lost if the API cannot take it. Counts are sent only where API_INTERNAL_URL names the API (every deployment and
// the browser tests set it), so a unit test or a bare `next dev` sends none.
// No node: imports: Next compiles instrumentation for each runtime.
import { ApiError, apiJson } from './api';
import { NOT_TIMED_PAGES, PAGE_ROUTES } from './page-timing';
import { SESSION_COOKIE, sessionHeaders } from './session';

/** The API's route for error counts. */
export const WEB_ERRORS_API_PATH = '/v1/web-errors';
/** Counts one server process sends per minute; more are dropped and logged once that minute. */
export const MAX_COUNTS_PER_MINUTE = 60;
const WINDOW_MS = 60_000;

/**
 * Every route handler of the app, as its route template (the folder names under src/app). A new one adds itself here
 * in one line (test/error-tracking-counts.test.ts fails until it is here).
 */
export const ROUTE_HANDLERS = [
  '/api/import-batches',
  '/api/jobs/[id]',
  '/api/meetings/[id]/proposals',
  '/api/meetings/parts',
  '/api/page-timing',
  '/api/restore',
  '/api/uploads',
  '/api/uploads/[id]',
  '/api/uploads/[id]/complete',
  '/api/uploads/[id]/parts/[index]',
  '/api/web-errors',
  '/backup/files/[id]',
  '/export/[id]/[format]',
  '/export/[id]/files/[name]',
  '/labels/topics.ttl',
  '/offline/check',
  '/sources/[id]/original',
  '/settings/audit/export',
  '/signin/accesslobby/backchannel-logout',
  '/signin/accesslobby/callback',
  '/signin/accesslobby/signed-out',
] as const;

const KNOWN_ROUTES = new Set<string>([...PAGE_ROUTES, ...NOT_TIMED_PAGES, ...ROUTE_HANDLERS]);
export const OTHER_ROUTE = 'other';

/** Next's route types and the kind each one is counted as. */
const KINDS = { render: 'page', action: 'action', route: 'route', proxy: 'proxy' } as const;
export type ServerErrorKind = (typeof KINDS)[keyof typeof KINDS];
export type ServerErrorCount = { side: 'server'; kind: ServerErrorKind; route: string };

/** The only parts of Next's context that are read. */
export interface CountFacts {
  routePath?: unknown;
  routeType?: unknown;
}

/**
 * The app's own route template for Next's route path, or `other`. Next names a page or route handler by its file
 * (`/sources/[id]/page`, `/api/jobs/[id]/route`) or by its folder (`/sources/[id]`); route groups (`(name)`) and
 * parallel slots (`@name`) are not part of the address. Only a template in this app's lists is ever passed on.
 */
export function routeTemplateOf(routePath: unknown): string {
  if (typeof routePath !== 'string' || !routePath.startsWith('/') || routePath.length > 200) return OTHER_ROUTE;
  const segments = routePath.split('/').filter(s => s !== '' && !/^\(.*\)$/.test(s) && !s.startsWith('@'));
  if (segments.at(-1) === 'page' || segments.at(-1) === 'route') segments.pop();
  const template = `/${segments.join('/')}`;
  return KNOWN_ROUTES.has(template) ? template : OTHER_ROUTE;
}

/** What is sent for one server error, or null for a route type Next may add later. */
export function serverErrorCount(facts: CountFacts): ServerErrorCount | null {
  const type = facts.routeType;
  const kind = typeof type === 'string' && Object.hasOwn(KINDS, type) ? KINDS[type as keyof typeof KINDS] : undefined;
  return kind ? { side: 'server', kind, route: routeTemplateOf(facts.routePath) } : null;
}

/** The value of the POII session cookie in a Cookie header (one string, or several), or undefined. */
export function sessionFromCookies(header: unknown): string | undefined {
  const lines = typeof header === 'string' ? [header] : Array.isArray(header) ? header.filter(h => typeof h === 'string') : [];
  for (const line of lines) {
    for (const pair of line.split(';')) {
      const eq = pair.indexOf('=');
      if (eq !== -1 && pair.slice(0, eq).trim() === SESSION_COOKIE) return pair.slice(eq + 1).trim();
    }
  }
  return undefined;
}

export interface CounterOptions {
  /** Sends one count with the given headers; apiJson by default. */
  send?: (count: ServerErrorCount, headers: Record<string, string>) => Promise<unknown>;
  now?: () => number;
  log?: (line: string) => void;
}

const sendToApi = (count: ServerErrorCount, headers: Record<string, string>) =>
  apiJson(WEB_ERRORS_API_PATH, { method: 'POST', body: count, anonymous: true, headers });

/** Why a count was not taken, for the log: a status or an error's code or name, never a message. */
function failureReason(error: unknown): string {
  if (error instanceof ApiError) return `status_${error.status}`;
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  if (typeof cause === 'string' && /^[A-Z0-9_]{1,40}$/.test(cause)) return cause;
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && /^[A-Za-z]{1,40}$/.test(name) ? name : 'unknown';
}

export class ServerErrorCounter {
  private readonly send: NonNullable<CounterOptions['send']>;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private windowStart = Number.NEGATIVE_INFINITY;
  private inWindow = 0;
  private dropped = 0;
  private failing = false;
  private readonly inflight = new Set<Promise<void>>();

  constructor(options: CounterOptions = {}) {
    this.send = options.send ?? sendToApi;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (line => console.warn(line));
  }

  /** Counts one server error in the background. Never throws, never waits. */
  count(facts: CountFacts, requestHeaders: Readonly<Record<string, unknown>> | undefined): void {
    try {
      const count = serverErrorCount(facts);
      if (!count) return;
      const t = this.now();
      if (t - this.windowStart >= WINDOW_MS) {
        this.windowStart = t;
        this.inWindow = 0;
      }
      if (this.inWindow >= MAX_COUNTS_PER_MINUTE) {
        if (this.dropped++ === 0) this.log(JSON.stringify({ event: 'web_error_counts.rate_limited', limitPerMinute: MAX_COUNTS_PER_MINUTE }));
        return;
      }
      this.inWindow++;
      this.dropped = 0;
      const headers = sessionHeaders(sessionFromCookies(requestHeaders?.cookie));
      const sending: Promise<void> = this.send(count, headers).then(
        () => {
          if (this.failing) this.log(JSON.stringify({ event: 'web_error_counts.sending_again' }));
          this.failing = false;
        },
        error => {
          // A request without a person's session is not counted: that is the API's answer, not a failure.
          if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return;
          if (this.failing) return;
          this.failing = true;
          this.log(JSON.stringify({ event: 'web_error_counts.send_failed', reason: failureReason(error) }));
        },
      ).finally(() => this.inflight.delete(sending));
      this.inflight.add(sending);
    } catch {
      // Counting must never break what it counts.
    }
  }

  /** Waits for the counts in flight (tests). */
  async flush(): Promise<void> {
    await Promise.allSettled([...this.inflight]);
  }
}

let current: ServerErrorCounter | null | undefined;

/** The counter of this server process; null where API_INTERNAL_URL is not set. */
export function serverErrorCounter(): ServerErrorCounter | null {
  if (current === undefined) current = process.env.API_INTERNAL_URL ? new ServerErrorCounter() : null;
  return current;
}

/** What instrumentation.ts's onRequestError calls: Next's route type and route path, and the request's headers. */
export function countRequestError(facts: CountFacts, requestHeaders: Readonly<Record<string, unknown>> | undefined): void {
  serverErrorCounter()?.count(facts, requestHeaders);
}
