// Real-user page timing (ADR-0015 Targets, "Page speed": LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 at p75, phones and
// desktops separately, "from real-user timing sent to POII's own API"). components/PageTiming.tsx starts the collector
// below on every page with the menu, that is for a signed-in person, after the page has hydrated: without JavaScript
// nothing is measured or sent. It never blocks the page: the browser hands the entries over when it is idle, and the
// report goes with navigator.sendBeacon (or a keepalive fetch) to POII's own origin, which the page policy's
// `connect-src 'self'` allows.
//
// What one report holds (PageTimingReport in @poii/contracts): the page's route template (`/sources/[id]/read`, from
// PAGE_ROUTES below; a page not listed sends nothing), the device class (phone under 600 px, desktop from 600 px)
// and up to three numbers. Never the address, an id, a query, the title, the user agent, the person or any text.
// The web app (app/api/page-timing) checks it again and passes it to the API, which adds it to histograms for
// /metrics and keeps nothing else.
//
// One report per page view. A view starts when a page loads (or is restored from the back/forward cache, or the
// address changes inside the app) and is reported when the person follows a link or sends a form that loads another
// page, or else the first time the page is hidden, left, or replaced by the next view; what happens after it was
// reported is not measured. The figures follow Web Vitals:
// - LCP: the largest image or text block's render time, for a page that was loaded in full and in view, final at the
//   first key press or click. Not for a view that started inside the app (no new paint of the whole page).
// - CLS: the largest burst of unexpected layout shifts (shifts less than 1 s apart, at most 5 s long); shifts right
//   after an input do not count. Only for a view that was in view at some point.
// - INP: the slowest interaction (input to the next paint), leaving out one in fifty, as the 98th percentile. Only
//   when there was an interaction.
// Browsers that lack an entry type (Safari has no layout shifts) send only what they can measure.
import type { DeviceClass, PageTimingReport } from '@poii/contracts';

/** POII's own route handler (app/api/page-timing/route.ts), which passes the report on to the API. */
export const PAGE_TIMING_ENDPOINT = '/api/page-timing';
/** The same as PAGE_TIMING_MAX_BYTES and PAGE_TIMING_LIMITS in @poii/contracts (a unit test keeps them equal). Copied, so the
 * page's script never loads the contracts package and its schemas. */
export const MAX_REPORT_BYTES = 1024;
export const REPORT_LIMITS = { lcpMs: 120_000, inpMs: 60_000, cls: 10 } as const;
/**
 * From this width a page has the rail or the side menu; below it, the phone layout with the bottom bar (globals.css,
 * `width >= 37.5em`: 600 px at the usual 16 px). Asked of the browser in the same unit, so a larger default font
 * size moves both alike.
 */
export const DESKTOP_MEDIA_QUERY = '(min-width: 37.5em)';
export const DESKTOP_MIN_WIDTH_PX = 600;
/** A document sends at most this many reports, whatever happens in it. */
export const MAX_REPORTS_PER_DOCUMENT = 50;

/**
 * Every page that sends timing, as its route template, the folder names under src/app. A new page adds itself here in
 * one line (test/page-timing.test.ts fails until it is here or in NOT_TIMED_PAGES).
 */
export const PAGE_ROUTES = [
  '/',
  '/account',
  '/backup',
  '/connector/authorize',
  '/decisions',
  '/export',
  '/export/agent-instructions',
  '/files',
  '/glossary',
  '/imports',
  '/imports/library',
  '/imports/library/[batchId]',
  '/imports/library/[batchId]/items/[itemId]',
  '/imports/library/[batchId]/review',
  '/imports/library/new',
  '/labels',
  '/labels/[id]',
  '/picture',
  '/records',
  '/records/[id]',
  '/records/[id]/supersede',
  '/rules',
  '/search',
  '/settings/ai',
  '/settings/ai/approvals/[id]',
  '/settings/people',
  '/sharing',
  '/sharing/[id]',
  '/sources',
  '/sources/[id]',
  '/sources/[id]/ai',
  '/sources/[id]/ai/sent/[previewId]',
  '/sources/[id]/read',
  '/sources/new',
  '/start',
  '/tokens',
] as const;
export type PageRoute = (typeof PAGE_ROUTES)[number];

/**
 * Pages that never send timing. Either they have no menu (lib/navigation showsMenu), because the person reading them
 * is not signed in (signing in, an invitation, a guest's shared page), or they are offline pages (lib/offline
 * isOfflinePage), which the layout shows in OfflineFrame, without the menu or the collector, as the device keeps a
 * copy of them.
 */
export const NOT_TIMED_PAGES = [
  '/signin',
  '/invitations/[secret]',
  '/s/[secret]',
  '/offline',
  '/offline/record/[id]',
  '/offline/source/[id]',
] as const;

const compiled = PAGE_ROUTES.map(route => ({
  route,
  segments: route === '/' ? [] : route.slice(1).split('/'),
  fixed: route.split('/').filter(s => s && !s.startsWith('[')).length,
}));

/**
 * The route template of an address's path, or null when no page in PAGE_ROUTES has it. A fixed name wins over a
 * dynamic segment (`/imports/library/new` is not `/imports/library/[batchId]`).
 */
export function pageRouteOf(pathname: string): PageRoute | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const parts = path === '/' || path === '' ? [] : path.slice(1).split('/');
  let best: (typeof compiled)[number] | null = null;
  for (const candidate of compiled) {
    if (candidate.segments.length !== parts.length) continue;
    const fits = candidate.segments.every((segment, i) => (segment.startsWith('[') ? parts[i]!.length > 0 : segment === parts[i]));
    if (fits && (!best || candidate.fixed > best.fixed)) best = candidate;
  }
  return best?.route ?? null;
}

/** The device class from the viewport width in CSS pixels, for a browser that cannot answer DESKTOP_MEDIA_QUERY. */
export function deviceClassOf(width: number): DeviceClass {
  return width >= DESKTOP_MIN_WIDTH_PX ? 'desktop' : 'phone';
}

/** The device class of the layout the page has now. */
export function deviceClassNow(host: Pick<TimingHost, 'matchMedia' | 'innerWidth'>): DeviceClass {
  try {
    if (host.matchMedia) return host.matchMedia(DESKTOP_MEDIA_QUERY).matches ? 'desktop' : 'phone';
  } catch {
    // Fall back to the width.
  }
  return deviceClassOf(host.innerWidth);
}

type Shift = { startTime: number; value: number; hadRecentInput?: boolean };

/** Cumulative Layout Shift as Web Vitals counts it: the largest session window of shifts not caused by input. */
export class LayoutShifts {
  private best = 0;
  private window = 0;
  private first = -Infinity;
  private last = -Infinity;

  add(shift: Shift): void {
    if (shift.hadRecentInput || !(shift.value >= 0)) return;
    if (shift.startTime - this.last < 1000 && shift.startTime - this.first < 5000) {
      this.window += shift.value;
    } else {
      this.window = shift.value;
      this.first = shift.startTime;
    }
    this.last = shift.startTime;
    this.best = Math.max(this.best, this.window);
  }

  get value(): number {
    return this.best;
  }
}

/** Interaction to Next Paint: the longest interactions seen, and the 98th percentile of all of them. */
export class Interactions {
  private readonly longest: Array<{ id: number; duration: number }> = [];
  private readonly seen = new Set<number>();

  add(entry: { interactionId?: number; duration: number }): void {
    const id = entry.interactionId;
    if (!id || !(entry.duration >= 0)) return;
    this.seen.add(id);
    const known = this.longest.find(i => i.id === id);
    if (known) known.duration = Math.max(known.duration, entry.duration);
    else this.longest.push({ id, duration: entry.duration });
    this.longest.sort((a, b) => b.duration - a.duration);
    this.longest.length = Math.min(this.longest.length, 10);
  }

  /**
   * One interaction in fifty is left out (the slowest of each fifty). `count` is how many interactions there were,
   * when the browser says (performance.interactionCount counts the fast ones it never reports); else those seen.
   */
  value(count?: number): number | null {
    if (!this.longest.length) return null;
    const total = Math.max(count ?? 0, this.seen.size);
    return this.longest[Math.min(this.longest.length - 1, Math.floor(total / 50))]!.duration;
  }
}

/** What a view measured. */
export type ViewTiming = { route: PageRoute | null; device: DeviceClass; lcpMs: number | null; cls: number | null; inpMs: number | null };

/** The report for a view, or null when it has nothing to send. Values outside the contract's limits are left out. */
export function reportOf(view: ViewTiming): PageTimingReport | null {
  if (!view.route) return null;
  const report: PageTimingReport = { route: view.route, device: view.device };
  const within = (value: number | null, max: number) => value !== null && Number.isFinite(value) && value >= 0 && value <= max;
  if (within(view.lcpMs, REPORT_LIMITS.lcpMs)) report.lcpMs = Math.round(view.lcpMs!);
  if (within(view.inpMs, REPORT_LIMITS.inpMs)) report.inpMs = Math.round(view.inpMs!);
  if (within(view.cls, REPORT_LIMITS.cls)) report.cls = Math.round(view.cls! * 10_000) / 10_000;
  return report.lcpMs === undefined && report.inpMs === undefined && report.cls === undefined ? null : report;
}

type LinkLike = { href: string; target?: string; hasAttribute?(name: string): boolean };
type FormLike = { target?: string; method?: string };
type DepartureEvent = {
  defaultPrevented?: boolean; button?: number; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean;
  target?: unknown;
};
const inThisTab = (target: string | undefined) => !target || target === '_self';

/**
 * Whether this click loads another document in this tab: a plain click (or Enter) on a link that nothing else took,
 * to a web address that is not only a jump within this page. The page is still whole at that moment, so the report
 * goes out reliably; once it unloads, a report can be lost (in Chromium, under POII's service worker, the browser
 * tests lost most of them). The click that leaves is not in INP: its next paint is the next page's.
 */
export function leavesByLink(event: DepartureEvent, here: string): boolean {
  if (event.defaultPrevented || (event.button ?? 0) !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return false;
  const link = (event.target as { closest?: (selector: string) => LinkLike | null } | null)?.closest?.('a[href]') ?? null;
  if (!link || !inThisTab(link.target) || link.hasAttribute?.('download')) return false;
  let to: URL;
  let from: URL;
  try {
    to = new URL(link.href);
    from = new URL(here);
  } catch {
    return false;
  }
  if (to.protocol !== 'http:' && to.protocol !== 'https:') return false;
  return !(to.hash && to.origin === from.origin && to.pathname === from.pathname && to.search === from.search);
}

/** Whether this form submission loads another document in this tab (one the page's script did not take over). */
export function leavesByForm(event: DepartureEvent): boolean {
  if (event.defaultPrevented) return false;
  const form = event.target as FormLike | null;
  return !!form && inThisTab(form.target) && form.method !== 'dialog';
}

type Listener = (event: Event) => void;
type Target = {
  addEventListener(type: string, listener: Listener, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: string, listener: Listener, options?: boolean | EventListenerOptions): void;
};
type Observer = { observe(options: Record<string, unknown>): void; disconnect(): void };
type TimedEntry = { entryType: string; startTime: number; duration: number; value?: number; hadRecentInput?: boolean; interactionId?: number };

/** The parts of `window` the collector uses, so tests can hand it a fake one. */
export interface TimingHost extends Target {
  document: Target & { visibilityState: string };
  location: { pathname: string; href: string };
  /** `interactionCount` (Chrome) counts every interaction, also the fast ones no entry reports. */
  performance: { now(): number; getEntriesByType(type: string): ReadonlyArray<{ startTime: number; activationStart?: number }>; interactionCount?: number };
  PerformanceObserver?: {
    new (callback: (list: { getEntries(): ReadonlyArray<unknown> }) => void): Observer;
    readonly supportedEntryTypes?: ReadonlyArray<string>;
  };
  innerWidth: number;
  matchMedia?: (query: string) => { matches: boolean };
  navigator: { sendBeacon?: (url: string, data: Blob) => boolean };
  fetch?: (url: string, init: RequestInit) => Promise<unknown>;
}

export interface PageTimingCollector {
  /** The address changed inside the app (a client-side navigation): the view so far is reported, a new one starts. */
  navigated(pathname: string): void;
  /** Stops measuring without sending anything. */
  stop(): void;
}

/** Sends a report without waiting for an answer, and never throws. */
export function sendReport(host: TimingHost, report: PageTimingReport): void {
  const body = JSON.stringify(report);
  if (body.length > MAX_REPORT_BYTES) return;
  try {
    if (host.navigator.sendBeacon?.(PAGE_TIMING_ENDPOINT, new Blob([body], { type: 'application/json' }))) return;
  } catch {
    // Fall back to fetch.
  }
  try {
    void host.fetch?.(PAGE_TIMING_ENDPOINT, {
      method: 'POST', body, keepalive: true, credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' },
    }).catch(() => undefined);
  } catch {
    // Nothing to do: timing is never worth an error on the page.
  }
}

/** Starts measuring the page now shown. Null when the browser has no PerformanceObserver. */
export function startPageTiming(host: TimingHost, send: (report: PageTimingReport) => void = report => sendReport(host, report)): PageTimingCollector | null {
  const Observer = host.PerformanceObserver;
  if (!Observer) return null;
  const supported = new Set(Observer.supportedEntryTypes ?? []);
  const activationStart = host.performance.getEntriesByType('navigation')[0]?.activationStart ?? 0;
  let firstHidden = host.document.visibilityState === 'hidden' ? 0 : Infinity;
  let reports = 0;

  type View = {
    pathname: string; device: DeviceClass; startTime: number; loaded: boolean; lcpFinal: boolean; lcpMs: number | null;
    visible: boolean; shifts: LayoutShifts; interactions: Interactions; interactionsBefore: number | null; sent: boolean;
  };
  const interactionCount = () => (typeof host.performance.interactionCount === 'number' ? host.performance.interactionCount : null);
  const newView = (pathname: string, loaded: boolean): View => ({
    pathname, device: deviceClassNow(host), startTime: loaded ? 0 : host.performance.now(), loaded, lcpFinal: !loaded, lcpMs: null,
    visible: host.document.visibilityState === 'visible', shifts: new LayoutShifts(), interactions: new Interactions(),
    interactionsBefore: loaded ? 0 : interactionCount(), sent: false,
  });
  let view = newView(host.location.pathname, true);

  const finish = (current: View) => {
    if (current.sent) return;
    current.sent = true;
    current.lcpFinal = true;
    const report = reportOf({
      route: pageRouteOf(current.pathname),
      device: current.device,
      lcpMs: current.loaded ? current.lcpMs : null,
      cls: current.visible && supported.has('layout-shift') ? current.shifts.value : null,
      inpMs: current.interactions.value(interactionsIn(current)),
    });
    if (report && reports < MAX_REPORTS_PER_DOCUMENT) {
      reports++;
      send(report);
    }
  };

  /** How many interactions the view had, when the browser counts them. */
  const interactionsIn = (current: View): number | undefined => {
    const now = interactionCount();
    return now === null || current.interactionsBefore === null ? undefined : Math.max(0, now - current.interactionsBefore);
  };

  const onEntry = (entry: TimedEntry) => {
    const current = view;
    if (current.sent || entry.startTime < current.startTime) return;
    if (entry.entryType === 'largest-contentful-paint') {
      if (!current.lcpFinal && entry.startTime < firstHidden) current.lcpMs = Math.max(entry.startTime - activationStart, 0);
    } else if (entry.entryType === 'layout-shift') {
      current.shifts.add({ startTime: entry.startTime, value: entry.value ?? 0, hadRecentInput: entry.hadRecentInput });
    } else if (entry.entryType === 'event' || entry.entryType === 'first-input') {
      current.interactions.add(entry);
    }
  };

  const observers: Observer[] = [];
  const watch = (type: string, extra: Record<string, unknown> = {}) => {
    if (!supported.has(type)) return;
    try {
      const observer = new Observer(list => {
        for (const entry of list.getEntries()) onEntry(entry as TimedEntry);
      });
      observer.observe({ type, buffered: true, ...extra });
      observers.push(observer);
    } catch {
      // An entry type the browser lists but refuses: measured without it.
    }
  };
  watch('largest-contentful-paint');
  watch('layout-shift');
  // 40 ms as Web Vitals uses: shorter interactions cannot move the 98th percentile above the target.
  watch('event', { durationThreshold: 40 });
  watch('first-input');

  const listeners: Array<[Target, string, Listener, AddEventListenerOptions]> = [];
  const on = (target: Target, type: string, listener: Listener, options: AddEventListenerOptions = { capture: true }) => {
    target.addEventListener(type, listener, options);
    listeners.push([target, type, listener, options]);
  };
  // LCP is final at the first key press or click: what paints after it answers the person, not the page loading.
  const input = () => { view.lcpFinal = true; };
  on(host, 'keydown', input);
  on(host, 'click', input);
  on(host.document, 'visibilitychange', event => {
    if (host.document.visibilityState === 'hidden') {
      firstHidden = Math.min(firstHidden, event.timeStamp);
      finish(view);
    } else {
      view.visible = true;
    }
  });
  on(host, 'pagehide', () => finish(view));
  // Leaving by a link or a form: reported at once (leavesByLink says why). After the page's own handlers, so a click
  // or submission the page takes over is not taken for leaving.
  on(host, 'click', event => { if (leavesByLink(event, host.location.href)) finish(view); }, { capture: false });
  on(host, 'submit', event => { if (leavesByForm(event)) finish(view); }, { capture: false });
  on(host, 'pageshow', event => {
    if ((event as PageTransitionEvent).persisted) view = newView(host.location.pathname, false);
  });

  return {
    navigated(pathname) {
      if (pathname === view.pathname) return;
      finish(view);
      view = newView(pathname, false);
    },
    stop() {
      for (const observer of observers) observer.disconnect();
      for (const [target, type, listener, options] of listeners) target.removeEventListener(type, listener, options);
      view.sent = true;
    },
  };
}
