// Unit tests of real-user page timing (ADR-0015 Targets, page speed; lib/page-timing.ts and lib/page-timing-intake.ts):
// which pages report and under which template, the Web Vitals arithmetic, what one report holds, when it is sent, and
// how the web app checks it before passing it on. The collector runs against a fake window; test/page-timing.spec.ts
// runs the real one in Chromium against the built app.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PageTimingReport } from '@poii/contracts';
import { routeOfPage } from '../scripts/page-weight';
import { showsMenu } from '../src/lib/navigation';
import { isOfflinePage } from '../src/lib/offline';
import {
  DESKTOP_MEDIA_QUERY, Interactions, LayoutShifts, MAX_REPORT_BYTES, NOT_TIMED_PAGES, PAGE_ROUTES, PAGE_TIMING_ENDPOINT, REPORT_LIMITS,
  deviceClassNow, deviceClassOf, leavesByForm, leavesByLink, pageRouteOf, reportOf, sendReport, startPageTiming, type TimingHost,
} from '../src/lib/page-timing';
import { checkedReport, readLimited } from '../src/lib/page-timing-intake';

const ID = '0b6f3c2e-6d1a-4c55-9a52-1c2d3e4f5a6b';
/** A concrete address for a template: every dynamic segment becomes ID. */
const addressOf = (template: string) => template.replace(/\[[^\]]+\]/g, ID);

// The contracts package exports ESM only and these tests run as CommonJS, so it is loaded with import().
const contracts = () => import('@poii/contracts');

test('every page of the app is either timed (PAGE_ROUTES) or named as not timed, and the two lists follow the menu', async () => {
  const { PAGE_ROUTE_TEMPLATE } = await contracts();
  const appDir = join(__dirname, '..', 'src', 'app');
  const pages = readdirSync(appDir, { recursive: true, encoding: 'utf8' }).map(f => routeOfPage(join('src', 'app', f))).filter(r => r !== null);
  const listed = [...PAGE_ROUTES, ...NOT_TIMED_PAGES];
  assert.deepEqual([...pages].sort(), [...listed].sort(), 'a new page goes into PAGE_ROUTES (or NOT_TIMED_PAGES) in lib/page-timing.ts');
  assert.equal(new Set(listed).size, listed.length, 'no page is listed twice');
  // Timed pages are the pages with the menu: a signed-in person's. The others never send: the layout leaves the
  // collector out where there is no menu, and shows offline pages in OfflineFrame, before the menu and the collector.
  const collects = (route: string) => !isOfflinePage(addressOf(route)) && showsMenu(addressOf(route));
  for (const route of PAGE_ROUTES) assert.ok(collects(route), `${route} shows the menu`);
  for (const route of NOT_TIMED_PAGES) assert.ok(!collects(route), `${route} has no menu or is an offline page`);
  // Every template is one the API accepts.
  for (const route of PAGE_ROUTES) assert.ok(PAGE_ROUTE_TEMPLATE.test(route), `${route} fits the contract`);
});

test('the limits copied into the page script are the contract\'s', async () => {
  const { PAGE_TIMING_LIMITS, PAGE_TIMING_MAX_BYTES } = await contracts();
  assert.equal(MAX_REPORT_BYTES, PAGE_TIMING_MAX_BYTES);
  assert.deepEqual(REPORT_LIMITS, PAGE_TIMING_LIMITS);
  assert.equal(PAGE_TIMING_ENDPOINT, '/api/page-timing');
});

test('an address becomes its page\'s route template, never anything of the address itself', () => {
  assert.equal(pageRouteOf('/'), '/');
  assert.equal(pageRouteOf(`/sources/${ID}/read`), '/sources/[id]/read');
  assert.equal(pageRouteOf(`/sources/${ID}/read/`), '/sources/[id]/read');
  assert.equal(pageRouteOf(`/sources/${ID}`), '/sources/[id]');
  assert.equal(pageRouteOf('/sources/new'), '/sources/new', 'a fixed name wins over [id]');
  assert.equal(pageRouteOf('/imports/library/new'), '/imports/library/new');
  assert.equal(pageRouteOf(`/imports/library/${ID}`), '/imports/library/[batchId]');
  assert.equal(pageRouteOf(`/imports/library/${ID}/items/${ID}`), '/imports/library/[batchId]/items/[itemId]');
  assert.equal(pageRouteOf('/settings/people'), '/settings/people');
  for (const path of ['/signin', '/offline', '/s/a-secret', '/invitations/a-secret', '/no-such-page', `/sources/${ID}/nope`, '/sources//read', '/Start']) {
    assert.equal(pageRouteOf(path), null, path);
  }
});

test('the device class is the layout\'s: phone below 37.5em (600 px), desktop from it', () => {
  assert.equal(deviceClassOf(320), 'phone');
  assert.equal(deviceClassOf(599), 'phone');
  assert.equal(deviceClassOf(600), 'desktop');
  assert.equal(deviceClassOf(2560), 'desktop');
  assert.equal(DESKTOP_MEDIA_QUERY, '(min-width: 37.5em)');
  assert.equal(deviceClassNow({ innerWidth: 1000, matchMedia: () => ({ matches: false }) }), 'phone', 'the media query decides');
  assert.equal(deviceClassNow({ innerWidth: 390 }), 'phone');
  assert.equal(deviceClassNow({ innerWidth: 390, matchMedia: () => { throw new Error('no'); } }), 'phone');
});

test('CLS is the largest burst of shifts: less than 1 s apart, at most 5 s long, shifts after input left out', () => {
  const shifts = new LayoutShifts();
  assert.equal(shifts.value, 0);
  shifts.add({ startTime: 100, value: 0.05 });
  shifts.add({ startTime: 600, value: 0.04 }); // same burst
  shifts.add({ startTime: 700, value: 0.5, hadRecentInput: true }); // after input: not counted
  assert.ok(Math.abs(shifts.value - 0.09) < 1e-9);
  shifts.add({ startTime: 2000, value: 0.02 }); // more than 1 s later: a new burst
  assert.ok(Math.abs(shifts.value - 0.09) < 1e-9);
  for (let t = 2500; t <= 7500; t += 500) shifts.add({ startTime: t, value: 0.01 });
  // The burst from 2000 ends at 5 s: 2000..6500 is 0.02 + 9 x 0.01; 7000 and 7500 start a new one.
  assert.ok(Math.abs(shifts.value - 0.11) < 1e-9, String(shifts.value));
});

test('INP is the slowest interaction, leaving out one in fifty; an interaction counts once, at its longest', () => {
  const none = new Interactions();
  assert.equal(none.value(), null);
  const few = new Interactions();
  few.add({ interactionId: 1, duration: 80 });
  few.add({ interactionId: 1, duration: 260 });
  few.add({ interactionId: 2, duration: 120 });
  few.add({ interactionId: 0, duration: 900 }); // not an interaction (a hover)
  few.add({ duration: 900 });
  assert.equal(few.value(), 260);
  const many = new Interactions();
  for (let id = 1; id <= 120; id++) many.add({ interactionId: id, duration: id });
  assert.equal(many.value(), 118, 'with 120 interactions the two slowest are left out');
  assert.equal(many.value(10), 118, 'never fewer than were seen');
  const counted = new Interactions();
  for (let id = 1; id <= 5; id++) counted.add({ interactionId: id, duration: id * 100 });
  assert.equal(counted.value(160), 200, 'the browser counted 160 (fast ones too): the three slowest are left out');
});

test('a report holds the template, the device class and rounded values within the limits, and nothing else', () => {
  assert.deepEqual(reportOf({ route: '/sources/[id]/read', device: 'phone', lcpMs: 1834.6, cls: 0.123456, inpMs: 96.2 }), {
    route: '/sources/[id]/read', device: 'phone', lcpMs: 1835, inpMs: 96, cls: 0.1235,
  });
  assert.deepEqual(reportOf({ route: '/start', device: 'desktop', lcpMs: 200_000, cls: 0, inpMs: null }), { route: '/start', device: 'desktop', cls: 0 });
  assert.equal(reportOf({ route: '/start', device: 'desktop', lcpMs: null, cls: null, inpMs: null }), null);
  assert.equal(reportOf({ route: null, device: 'desktop', lcpMs: 100, cls: 0, inpMs: 10 }), null);
  assert.equal(reportOf({ route: '/start', device: 'desktop', lcpMs: Number.NaN, cls: -1, inpMs: Infinity }), null);
});

// ----- the collector against a fake window ----------------------------------------------------------------------------

type Listener = (event: Event) => void;
class FakeTarget {
  readonly listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, listener: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }
  fire(type: string, event: Record<string, unknown> = {}) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type, timeStamp: 0, ...event } as unknown as Event);
  }
  get count() {
    return [...this.listeners.values()].reduce((sum, set) => sum + set.size, 0);
  }
}

type Entry = { entryType: string; startTime: number; duration?: number; value?: number; hadRecentInput?: boolean; interactionId?: number };

function fakeWindow(options: { pathname?: string; visibility?: string; supported?: string[]; width?: number; interactionCount?: number } = {}) {
  const observers: Array<{ type?: string; callback: (list: { getEntries(): Entry[] }) => void; connected: boolean }> = [];
  const supported = options.supported ?? ['largest-contentful-paint', 'layout-shift', 'event', 'first-input'];
  class Observer {
    static readonly supportedEntryTypes = supported;
    private readonly record: (typeof observers)[number];
    constructor(callback: (list: { getEntries(): Entry[] }) => void) {
      this.record = { callback, connected: true };
      observers.push(this.record);
    }
    observe(init: Record<string, unknown>) {
      this.record.type = init.type as string;
    }
    disconnect() {
      this.record.connected = false;
    }
  }
  const document = Object.assign(new FakeTarget(), { visibilityState: options.visibility ?? 'visible' });
  let now = 0;
  const performance = {
    now: () => now,
    getEntriesByType: () => [{ startTime: 0, activationStart: 0 }],
    interactionCount: options.interactionCount,
  };
  const sent: PageTimingReport[] = [];
  const host = Object.assign(new FakeTarget(), {
    document,
    location: { pathname: options.pathname ?? `/sources/${ID}/read`, href: `http://127.0.0.1:4940${options.pathname ?? `/sources/${ID}/read`}` },
    performance,
    PerformanceObserver: Observer,
    innerWidth: options.width ?? 390,
    navigator: {},
  }) as unknown as TimingHost & FakeTarget;
  return {
    host,
    document,
    sent,
    start: () => startPageTiming(host, report => sent.push(report)),
    emit(type: string, ...entries: Array<Omit<Entry, 'entryType'>>) {
      for (const o of observers) if (o.type === type && o.connected) o.callback({ getEntries: () => entries.map(e => ({ entryType: type, duration: 0, ...e })) });
    },
    at(ms: number) {
      now = ms;
    },
    hide(timeStamp = now) {
      document.visibilityState = 'hidden';
      document.fire('visibilitychange', { timeStamp });
    },
    show() {
      document.visibilityState = 'visible';
      document.fire('visibilitychange', { timeStamp: now });
    },
    observing: () => observers.filter(o => o.connected).map(o => o.type),
  };
}

test('a page view is reported once, when the page is first hidden: LCP final at the first click, CLS and INP', () => {
  const page = fakeWindow();
  const collector = page.start();
  assert.ok(collector);
  assert.deepEqual(page.observing().sort(), ['event', 'first-input', 'largest-contentful-paint', 'layout-shift']);
  page.emit('largest-contentful-paint', { startTime: 900 }, { startTime: 1700 });
  page.emit('layout-shift', { startTime: 1000, value: 0.03 });
  page.host.fire('click');
  page.emit('largest-contentful-paint', { startTime: 4000 }); // after the first click: not the page loading
  page.emit('first-input', { startTime: 5000, duration: 24, interactionId: 7 });
  page.emit('event', { startTime: 6000, duration: 180, interactionId: 8 });
  assert.equal(page.sent.length, 0, 'nothing is sent while the page is in view');
  page.at(9000);
  page.hide();
  assert.deepEqual(page.sent, [{ route: '/sources/[id]/read', device: 'phone', lcpMs: 1700, inpMs: 180, cls: 0.03 }]);
  // Hidden again, or left: the view was reported already.
  page.show();
  page.emit('event', { startTime: 9500, duration: 400, interactionId: 9 });
  page.hide();
  page.host.fire('pagehide');
  assert.equal(page.sent.length, 1);
  assert.ok(!JSON.stringify(page.sent).includes(ID), 'the id in the address is never sent');
});

test('leaving the page reports it; a page with nothing measured sends nothing', () => {
  const left = fakeWindow({ width: 1280 });
  left.start();
  left.emit('largest-contentful-paint', { startTime: 2600 });
  left.host.fire('pagehide');
  assert.deepEqual(left.sent, [{ route: '/sources/[id]/read', device: 'desktop', lcpMs: 2600, cls: 0 }]);

  const unsupported = fakeWindow({ supported: [] });
  unsupported.start();
  unsupported.hide();
  assert.deepEqual(unsupported.sent, [], 'a browser that measures nothing sends nothing');
});

/** A clicked element inside a link (or none), as leavesByLink sees it. */
function clickOn(href: string | null, link: { target?: string; download?: boolean } = {}, event: Record<string, unknown> = {}) {
  const a = href === null ? null : { href: new URL(href, 'http://127.0.0.1:4940/start').href, target: link.target ?? '', hasAttribute: (name: string) => name === 'download' && !!link.download };
  return { button: 0, defaultPrevented: false, target: { closest: (selector: string) => (selector === 'a[href]' ? a : null) }, ...event };
}

test('a plain click on a link to another page in this tab is leaving; anything else is not', () => {
  const here = 'http://127.0.0.1:4940/start?show=all';
  assert.equal(leavesByLink(clickOn('/files'), here), true);
  assert.equal(leavesByLink(clickOn('/start?show=open'), here), true, 'another query is another page');
  assert.equal(leavesByLink(clickOn('/start?show=all'), here), true, 'the same address loads the page again');
  assert.equal(leavesByLink(clickOn('https://example.org/'), here), true, 'another site loads in this tab too');
  assert.equal(leavesByLink(clickOn('/start?show=all#notes'), here), false, 'a jump within the page');
  assert.equal(leavesByLink(clickOn('/files', { target: '_blank' }), here), false, 'opens in another tab');
  assert.equal(leavesByLink(clickOn('/files', { download: true }), here), false, 'a download');
  assert.equal(leavesByLink(clickOn('mailto:someone@example.org'), here), false);
  assert.equal(leavesByLink(clickOn(null), here), false, 'not on a link');
  assert.equal(leavesByLink({ button: 0 }, here), false, 'no element');
  for (const event of [{ defaultPrevented: true }, { button: 1 }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }]) {
    assert.equal(leavesByLink(clickOn('/files', {}, event), here), false, JSON.stringify(event));
  }
  assert.equal(leavesByForm({ target: { target: '', method: 'post' } }), true);
  assert.equal(leavesByForm({ target: { target: '_self', method: 'get' } }), true);
  assert.equal(leavesByForm({ defaultPrevented: true, target: { target: '', method: 'post' } }), false, "the page's script took it");
  assert.equal(leavesByForm({ target: { target: '_blank', method: 'post' } }), false);
  assert.equal(leavesByForm({ target: { target: '', method: 'dialog' } }), false);
  assert.equal(leavesByForm({}), false);
});

test('following a link or sending a form reports the view at once, and only once', () => {
  const page = fakeWindow({ width: 1280 });
  page.start();
  page.emit('largest-contentful-paint', { startTime: 1200 });
  page.host.fire('click', clickOn(`/sources/${ID}/read#top`));
  assert.deepEqual(page.sent, [], 'a jump within the page is not leaving');
  page.host.fire('click', clickOn('/files'));
  assert.deepEqual(page.sent, [{ route: '/sources/[id]/read', device: 'desktop', lcpMs: 1200, cls: 0 }]);
  page.host.fire('pagehide');
  page.hide();
  assert.equal(page.sent.length, 1, 'the unload after it sends nothing more');

  const form = fakeWindow({ pathname: '/records', width: 1280 });
  form.start();
  form.emit('largest-contentful-paint', { startTime: 800 });
  form.host.fire('submit', { defaultPrevented: true, target: { target: '', method: 'post' } });
  assert.deepEqual(form.sent, [], 'a form the page sends by script stays on the page');
  form.host.fire('submit', { target: { target: '', method: 'post' } });
  assert.deepEqual(form.sent, [{ route: '/records', device: 'desktop', lcpMs: 800, cls: 0 }]);
});

test('a page opened in the background has no LCP, and no CLS until it has been in view', () => {
  const background = fakeWindow({ visibility: 'hidden' });
  background.start();
  background.emit('largest-contentful-paint', { startTime: 300 });
  background.host.fire('pagehide');
  assert.deepEqual(background.sent, []);

  const later = fakeWindow({ visibility: 'hidden' });
  later.start();
  later.emit('largest-contentful-paint', { startTime: 300 });
  later.show();
  later.emit('layout-shift', { startTime: 5000, value: 0.2 });
  later.hide();
  assert.deepEqual(later.sent, [{ route: '/sources/[id]/read', device: 'phone', cls: 0.2 }]);
});

test('a change of address inside the app reports the view so far and starts a new one without LCP', () => {
  const page = fakeWindow({ pathname: '/start' });
  const collector = page.start()!;
  page.emit('largest-contentful-paint', { startTime: 800 });
  page.at(3000);
  collector.navigated('/start'); // the same address: nothing happens
  assert.equal(page.sent.length, 0);
  collector.navigated(`/records/${ID}`);
  assert.deepEqual(page.sent, [{ route: '/start', device: 'phone', lcpMs: 800, cls: 0 }]);
  page.emit('layout-shift', { startTime: 2500, value: 0.4 }); // before the new view started: the old view's
  page.emit('largest-contentful-paint', { startTime: 3200 }); // no LCP for a view inside the app
  page.emit('event', { startTime: 3500, duration: 64, interactionId: 3 });
  page.hide();
  assert.deepEqual(page.sent[1], { route: '/records/[id]', device: 'phone', inpMs: 64, cls: 0 });
  collector.navigated('/no-such-page');
  page.show();
  page.hide();
  assert.equal(page.sent.length, 2, 'a page not in PAGE_ROUTES sends nothing');
});

test('a page restored from the back/forward cache is a new view; stopping removes every observer and listener', () => {
  const page = fakeWindow({ interactionCount: 0 });
  const collector = page.start()!;
  page.host.fire('pagehide');
  assert.equal(page.sent.length, 1);
  page.at(60_000);
  page.host.fire('pageshow', { persisted: true });
  page.emit('event', { startTime: 61_000, duration: 300, interactionId: 40 });
  page.hide();
  assert.deepEqual(page.sent[1], { route: '/sources/[id]/read', device: 'phone', inpMs: 300, cls: 0 });

  const before = page.host.count + page.document.count;
  assert.ok(before >= 5);
  collector.stop();
  assert.equal(page.host.count + page.document.count, 0);
  assert.deepEqual(page.observing(), []);
  page.hide();
  assert.equal(page.sent.length, 2, 'nothing is sent after stopping');
});

test('a report goes by sendBeacon as JSON to POII\'s own origin, by a keepalive fetch otherwise, and never throws', async () => {
  const report: PageTimingReport = { route: '/start', device: 'phone', cls: 0.01 };
  const beacons: Array<{ url: string; type: string; body: string }> = [];
  const pending: Array<Promise<void>> = [];
  const withBeacon = {
    navigator: { sendBeacon: (url: string, data: Blob) => { pending.push(data.text().then(body => { beacons.push({ url, type: data.type, body }); })); return true; } },
  } as unknown as TimingHost;
  sendReport(withBeacon, report);
  await Promise.all(pending);
  assert.deepEqual(beacons, [{ url: '/api/page-timing', type: 'application/json', body: JSON.stringify(report) }]);

  const fetches: Array<{ url: string; init: RequestInit }> = [];
  const queueFull = {
    navigator: { sendBeacon: () => false },
    fetch: (url: string, init: RequestInit) => { fetches.push({ url, init }); return Promise.reject(new Error('offline')); },
  } as unknown as TimingHost;
  sendReport(queueFull, report);
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0]!.url, '/api/page-timing');
  assert.equal(fetches[0]!.init.keepalive, true);
  assert.equal(fetches[0]!.init.credentials, 'same-origin');
  assert.equal(fetches[0]!.init.method, 'POST');

  const broken = {
    navigator: { sendBeacon: () => { throw new Error('refused'); } },
    fetch: () => { throw new Error('refused'); },
  } as unknown as TimingHost;
  assert.doesNotThrow(() => sendReport(broken, report));
  assert.doesNotThrow(() => sendReport({ navigator: {} } as unknown as TimingHost, report));
  assert.equal(startPageTiming({ navigator: {} } as unknown as TimingHost), null, 'no PerformanceObserver: nothing starts');
});

// ----- the web app's check before the API ----------------------------------------------------------------------------

const post = (body: string, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
  new Request('http://web.test/api/page-timing', { method: 'POST', body, headers });

test('the web app passes on only a checked report of one of its own pages', async () => {
  const good = { route: '/sources/[id]/read', device: 'desktop', lcpMs: 1200, inpMs: 40, cls: 0.01 };
  assert.deepEqual(await checkedReport(post(JSON.stringify(good))), good);
  assert.deepEqual(await checkedReport(post(JSON.stringify({ route: '/start', device: 'phone', cls: 0 }), { 'content-type': 'application/json; charset=utf-8' })), {
    route: '/start', device: 'phone', cls: 0,
  });

  const refusals: Array<[Request, number, string]> = [
    [post(JSON.stringify(good), { 'content-type': 'text/plain' }), 415, 'unsupported_media_type'],
    [post('not json'), 400, 'invalid_json'],
    [post(JSON.stringify({ ...good, route: '/signin' })), 400, 'validation_failed'], // fits the contract, but no timed page
    [post(JSON.stringify({ ...good, route: '/made-up-page' })), 400, 'validation_failed'],
    [post(JSON.stringify({ ...good, route: `/sources/${ID}/read` })), 400, 'validation_failed'],
    [post(JSON.stringify({ ...good, title: 'A source title' })), 400, 'validation_failed'],
    [post(JSON.stringify({ ...good, pad: 'x'.repeat(MAX_REPORT_BYTES) })), 413, 'payload_too_large'],
  ];
  for (const [request, status, error] of refusals) {
    const answer = await checkedReport(request);
    assert.ok(answer instanceof Response);
    assert.equal(answer.status, status, error);
    const body = await answer.json();
    assert.equal(body.error, error);
    assert.match(body.requestId, /^[0-9a-f-]{36}$/, 'every refusal carries a request id');
    assert.equal(answer.headers.get('cache-control'), 'no-store');
  }
});

test('a body is read only up to the limit, also when its length is not declared', async () => {
  assert.equal(await readLimited(post('{"a":1}'), 10), '{"a":1}');
  assert.equal(await readLimited(post('x'.repeat(11)), 10), null);
  let pulled = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++;
      controller.enqueue(new Uint8Array(400));
    },
  });
  const streamed = new Request('http://web.test/api/page-timing', { method: 'POST', body: endless, headers: { 'content-type': 'application/json' }, duplex: 'half' } as RequestInit);
  assert.equal(await readLimited(streamed, MAX_REPORT_BYTES), null);
  assert.ok(pulled <= 5, `stopped reading after ${pulled} parts`);
});
