// Unit tests of the web app's error counts (ADR-0015 Targets, errors): what the web server sends for one of its own
// errors (lib/error-tracking-counts.ts, through instrumentation.ts against a fake API), what a signed-in person's
// browser counts and sends (lib/error-tracking-counts-browser.ts against a fake window, lib/error-page-signal.ts), how
// the web app checks a browser's count before passing it on (lib/error-tracking-counts-intake.ts), and that none of
// them ever sends a message, a stack, an address, a query, a header or any text. test/error-counts.spec.ts runs it all
// in Chromium against the built app; the API side is apps/api/test/web-errors.api.test.ts.
import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ApiError } from '../src/lib/api';
import { errorPageShown, onErrorPage } from '../src/lib/error-page-signal';
import {
  MAX_COUNTS_PER_MINUTE, OTHER_ROUTE, ROUTE_HANDLERS, ServerErrorCounter, WEB_ERRORS_API_PATH, routeTemplateOf, serverErrorCount, sessionFromCookies,
  type ServerErrorCount,
} from '../src/lib/error-tracking-counts';
import {
  BROWSER_ERROR_KINDS, FORM_WINDOW_MS, MAX_COUNTS_PER_DOCUMENT, WEB_ERRORS_ENDPOINT, fromThisPage, startErrorCounts, type BrowserErrorCount, type ErrorCountHost,
} from '../src/lib/error-tracking-counts-browser';
import { MAX_COUNT_BYTES, checkedBrowserCount } from '../src/lib/error-tracking-counts-intake';
import { NOT_TIMED_PAGES, PAGE_ROUTES } from '../src/lib/page-timing';

const ID = '0b6f3c2e-6d1a-4c55-9a52-1c2d3e4f5a6b';
// The middle part is not hexadecimal on purpose: request, event and trace ids are hex, and a hex canary turns up in
// them by chance (one failed CI on 2026-12-13), which would fail the test with nothing leaked. As in #295.
const CANARY = 'CANARY-9r4y source text';
const CANARY_PARTS = ['CANARY', '9r4y', 'source text', 'source%20text', 'source+text', ID];
const ORIGIN = 'https://poii.example.test';

function assertNoCanary(text: string, where: string) {
  for (const part of CANARY_PARTS) assert.ok(!text.includes(part), `${where} must not contain ${JSON.stringify(part)}: ${text.slice(0, 400)}`);
}

// The contracts package exports ESM only and these tests run as CommonJS, so it is loaded with import().
const contracts = () => import('@poii/contracts');

// ----- the error page's signal (first: it holds what is shown before the counts start) -------------------------------

test('an error page shown before the counts start waits for them (four at most); a digest means the server raised it', () => {
  for (let i = 0; i < 6; i++) errorPageShown(i === 0 ? Object.assign(new Error(CANARY), { digest: '123' }) : new Error(CANARY));
  const heard: boolean[] = [];
  onErrorPage(fromServer => heard.push(fromServer));
  assert.deepEqual(heard, [true, false, false, false]);
  errorPageShown({ digest: '' });
  errorPageShown(null);
  errorPageShown(Object.defineProperty({}, 'digest', { get: () => { throw new Error('hostile'); } }));
  assert.deepEqual(heard, [true, false, false, false, false, false, false]);
});

// ----- the web server's own errors ------------------------------------------------------------------------------------

test('every route handler of the app is listed, and every template the server may send fits the contract', async () => {
  const { WEB_ROUTE_TEMPLATE } = await contracts();
  const appDir = join(__dirname, '..', 'src', 'app');
  const handlers = readdirSync(appDir, { recursive: true, encoding: 'utf8' })
    .map(f => f.replace(/\\/g, '/'))
    .filter(f => /(^|\/)route\.tsx?$/.test(f))
    .map(f => `/${f.replace(/(^|\/)route\.tsx?$/, '')}`.replace(/\/$/, '') || '/')
    .map(r => r.split('/').filter(s => !/^\(.*\)$/.test(s)).join('/'));
  assert.deepEqual([...handlers].sort(), [...ROUTE_HANDLERS].sort(), 'a new route handler goes into ROUTE_HANDLERS in lib/error-tracking-counts.ts');
  for (const route of [...PAGE_ROUTES, ...NOT_TIMED_PAGES, ...ROUTE_HANDLERS]) assert.ok(WEB_ROUTE_TEMPLATE.test(route), `${route} fits the contract`);
});

test('Next\'s route path becomes one of the app\'s own templates, never anything of an address', () => {
  assert.equal(routeTemplateOf('/sources/[id]/page'), '/sources/[id]');
  assert.equal(routeTemplateOf('/sources/[id]'), '/sources/[id]');
  assert.equal(routeTemplateOf('/page'), '/');
  assert.equal(routeTemplateOf('/'), '/');
  assert.equal(routeTemplateOf('/api/jobs/[id]/route'), '/api/jobs/[id]');
  assert.equal(routeTemplateOf('/labels/topics.ttl/route'), '/labels/topics.ttl');
  assert.equal(routeTemplateOf('/(reading)/sources/[id]/read/page'), '/sources/[id]/read', 'a route group is not part of the address');
  assert.equal(routeTemplateOf('/@modal/sources/new/page'), '/sources/new');
  for (const odd of ['/proxy', '/_not-found/page', '/_error', `/sources/${ID}`, `/sources/${ID}/page`, `/search?q=${CANARY}`, '/no-such-page', '', 'x'.repeat(300), 42, null, undefined]) {
    assert.equal(routeTemplateOf(odd), OTHER_ROUTE, String(odd));
  }
  assert.deepEqual(serverErrorCount({ routeType: 'render', routePath: '/records/[id]/page' }), { side: 'server', kind: 'page', route: '/records/[id]' });
  assert.deepEqual(serverErrorCount({ routeType: 'action', routePath: '/sources/[id]' }), { side: 'server', kind: 'action', route: '/sources/[id]' });
  assert.deepEqual(serverErrorCount({ routeType: 'route', routePath: '/api/uploads/[id]/parts/[index]/route' }), { side: 'server', kind: 'route', route: '/api/uploads/[id]/parts/[index]' });
  assert.deepEqual(serverErrorCount({ routeType: 'proxy', routePath: '/proxy' }), { side: 'server', kind: 'proxy', route: 'other' });
  assert.equal(serverErrorCount({ routeType: 'prerender', routePath: '/' }), null, 'a route type Next adds later is not guessed at');
  assert.equal(serverErrorCount({ routeType: 'toString', routePath: '/' }), null);
});

test('the session is the POII session cookie of the failing request, and nothing else of the Cookie header', () => {
  assert.equal(sessionFromCookies('a=1; poii_session=tok.sig%2Bx; b=2'), 'tok.sig%2Bx');
  assert.equal(sessionFromCookies(['a=1', 'poii_session=s1']), 's1');
  assert.equal(sessionFromCookies('poii_session_other=x; xpoii_session=y'), undefined);
  assert.equal(sessionFromCookies(undefined), undefined);
  assert.equal(sessionFromCookies(42), undefined);
});

describe('onRequestError (instrumentation.ts) against a fake API', () => {
  const arrivals: Array<{ method: string; url: string; headers: IncomingHttpHeaders; body: string }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      arrivals.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(204);
      res.end();
    });
  });
  const saved: Record<string, string | undefined> = {};
  const env = (values: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(values)) {
      saved[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };

  before(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    // Error tracking off: only the count goes out.
    env({ API_INTERNAL_URL: `http://127.0.0.1:${port}`, WEB_BASE_URL: ORIGIN, NEXT_RUNTIME: 'nodejs', POII_ERROR_TRACKING_DSN: undefined });
  });
  after(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  test('only the side, the kind and the route template are sent, with the request\'s POII session and nothing else of it', async () => {
    const { onRequestError } = await import('../src/instrumentation');
    const { serverErrorCounter } = await import('../src/lib/error-tracking-counts');
    const encoded = encodeURIComponent(CANARY);
    const request = {
      path: `/sources/${ID}?q=${encoded}`,
      method: 'POST',
      headers: {
        cookie: `theme=${encoded}; poii_session=tok.sig; other=${encoded}`, 'user-agent': CANARY,
        referer: `${ORIGIN}/search?q=${encoded}`, 'x-forwarded-for': '203.0.113.9', 'next-action': CANARY, 'x-poii-path': `/sources/${ID}?q=${encoded}`,
        'x-request-id': CANARY,
      },
    };
    const context = { routerKind: 'App Router', routePath: '/sources/[id]/page', routeType: 'action', renderSource: undefined, revalidateReason: undefined } as const;
    const error = Object.assign(new Error(`Could not save ${CANARY}`), { digest: '2468013579', detail: CANARY });
    await onRequestError(error, request, context);
    await onRequestError(new ApiError(500, { error: 'internal', message: CANARY }), { ...request, headers: {} }, { ...context, routePath: `/sources/${ID}`, routeType: 'render' });
    await serverErrorCounter()!.flush();

    assert.equal(arrivals.length, 2);
    arrivals.sort((a, b) => a.body.localeCompare(b.body));
    for (const arrival of arrivals) {
      assertNoCanary(JSON.stringify(arrival), 'what reached the API (URL, headers, body)');
      assert.ok(!JSON.stringify(arrival).includes('203.0.113.9'));
      assert.equal(arrival.method, 'POST');
      assert.equal(arrival.url, WEB_ERRORS_API_PATH);
      assert.match(String(arrival.headers['x-request-id']), /^[0-9a-f-]{36}$/, 'a request id of its own');
      assert.equal(arrival.headers['x-poii-csrf'], '1');
      assert.equal(arrival.headers.origin, ORIGIN);
      assert.match(String(arrival.headers['content-type']), /^application\/json/);
    }
    assert.deepEqual(JSON.parse(arrivals[0]!.body), { side: 'server', kind: 'action', route: '/sources/[id]' });
    assert.equal(arrivals[0]!.headers.cookie, 'poii.session_token=tok.sig; __Secure-poii.session_token=tok.sig');
    assert.deepEqual(JSON.parse(arrivals[1]!.body), { side: 'server', kind: 'page', route: 'other' }, 'an address in place of a template is never passed on');
    assert.equal(arrivals[1]!.headers.cookie, undefined, 'no session: the API decides (it counts only for a person)');
  });
});

test('the counter sends at most MAX_COUNTS_PER_MINUTE a minute, logs a drop and a failure once, never a refusal, and never throws', async () => {
  let now = 1_700_000_000_000;
  const sent: Array<{ count: ServerErrorCount; headers: Record<string, string> }> = [];
  const logs: string[] = [];
  let answer: () => Promise<unknown> = () => Promise.resolve();
  const counter = new ServerErrorCounter({ send: (count, headers) => { sent.push({ count, headers }); return answer(); }, now: () => now, log: line => logs.push(line) });
  const facts = { routeType: 'render', routePath: '/start/page' };
  for (let i = 0; i < MAX_COUNTS_PER_MINUTE + 10; i++) counter.count(facts, { cookie: 'poii_session=abc' });
  await counter.flush();
  assert.equal(sent.length, MAX_COUNTS_PER_MINUTE);
  assert.equal(sent[0]!.headers.cookie, 'poii.session_token=abc; __Secure-poii.session_token=abc');
  assert.deepEqual(logs.map(l => JSON.parse(l).event), ['web_error_counts.rate_limited']);
  now += 60_000;
  answer = () => Promise.reject(new ApiError(401, { error: 'unauthorized' }));
  counter.count(facts, {});
  await counter.flush();
  assert.equal(logs.length, 1, 'a request without a person is simply not counted');
  answer = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
  counter.count(facts, {});
  counter.count(facts, {});
  await counter.flush();
  assert.deepEqual(logs.slice(1).map(l => JSON.parse(l)), [{ event: 'web_error_counts.send_failed', reason: 'ECONNREFUSED' }], 'logged once while it fails');
  answer = () => Promise.resolve();
  counter.count(facts, {});
  await counter.flush();
  assert.equal(JSON.parse(logs.at(-1)!).event, 'web_error_counts.sending_again');
  const throwing = new ServerErrorCounter({ send: () => { throw new Error('boom'); } });
  assert.doesNotThrow(() => throwing.count(facts, {}));
  assert.doesNotThrow(() => counter.count({ routeType: 'render', routePath: '/start' }, undefined));
});

// ----- a signed-in person's browser -----------------------------------------------------------------------------------

type Handler = (event: Event) => void;
function fakeWindow(pathname = `/sources/${ID}/read`) {
  const handlers = new Map<string, Set<Handler>>();
  let clock = 1000;
  const host: ErrorCountHost & { fire(type: string, event?: object): void; tick(ms: number): void; listening(): number } = {
    addEventListener: (type, listener) => { if (!handlers.has(type)) handlers.set(type, new Set()); handlers.get(type)!.add(listener); },
    removeEventListener: (type, listener) => { handlers.get(type)?.delete(listener); },
    location: { pathname, origin: ORIGIN },
    performance: { now: () => clock },
    navigator: {},
    fire(type, event = {}) { for (const handler of handlers.get(type) ?? []) handler(event as Event); },
    tick(ms) { clock += ms; },
    listening() { return [...handlers.values()].reduce((n, set) => n + set.size, 0); },
  };
  return host;
}

const thrown = (filename: string) => ({ message: CANARY, filename, lineno: 1, colno: 2, error: new Error(CANARY) });

test('an uncaught error of POII\'s own scripts and an unhandled rejection are counted once per kind and view, as a template and a kind', () => {
  const host = fakeWindow();
  const sent: BrowserErrorCount[] = [];
  startErrorCounts(host, count => sent.push(count));
  host.fire('error', thrown(`${ORIGIN}/_next/static/chunks/app.js?q=${CANARY}`));
  host.fire('error', thrown(`${ORIGIN}/sources/${ID}/read`)); // the same kind again in this view
  host.fire('error', thrown('chrome-extension://abcdef/content.js')); // a browser extension's
  host.fire('error', { message: 'Script error.', filename: '', lineno: 0, colno: 0, error: null }); // muted: another origin's script
  host.fire('unhandledrejection', { reason: new Error(CANARY) });
  host.fire('unhandledrejection', { reason: CANARY });
  assert.deepEqual(sent, [{ kind: 'error', route: '/sources/[id]/read' }, { kind: 'rejection', route: '/sources/[id]/read' }]);
  for (const count of sent) assert.deepEqual(Object.keys(count).sort(), ['kind', 'route']);
  assertNoCanary(JSON.stringify(sent), 'what the browser sends');
  assert.ok(fromThisPage({ filename: `${ORIGIN}/x.js`, error: new Error(CANARY) }, ORIGIN));
  assert.ok(fromThisPage({ filename: '', error: new Error(CANARY) }, ORIGIN), 'an inline script has no address of its own');
  assert.ok(fromThisPage({ filename: '', error: CANARY }, ORIGIN), 'whatever was thrown');
  assert.ok(!fromThisPage({ filename: '', error: null }, ORIGIN), 'muted');
  assert.ok(!fromThisPage({ filename: 'https://other.example/x.js', error: new Error(CANARY) }, ORIGIN));
  assert.ok(!fromThisPage({ filename: 'moz-extension://abc/x.js', error: new Error(CANARY) }, ORIGIN));
  assert.ok(!fromThisPage({ filename: 'not a url', error: new Error(CANARY) }, ORIGIN));
  assert.ok(!fromThisPage({}, ORIGIN));
});

test('the error page counts what the server did not see: after a form within a minute as form, otherwise as page', () => {
  const host = fakeWindow('/labels');
  const sent: BrowserErrorCount[] = [];
  const counts = startErrorCounts(host, count => sent.push(count));
  errorPageShown(Object.assign(new Error(CANARY), { digest: '99' })); // raised on the server: counted there
  assert.deepEqual(sent, []);
  host.fire('submit', { target: { action: `${ORIGIN}/labels?q=${CANARY}` } });
  host.tick(FORM_WINDOW_MS - 1);
  errorPageShown(new Error('Server Action "abc" was not found on the server'));
  assert.deepEqual(sent, [{ kind: 'form', route: '/labels' }]);

  counts.navigated(`/labels/${ID}`); // a new view
  host.fire('submit', {});
  host.tick(FORM_WINDOW_MS + 1);
  errorPageShown(new Error(CANARY));
  assert.deepEqual(sent.at(-1), { kind: 'page', route: '/labels/[id]' }, 'a form sent long before is not the cause');
  counts.navigated(`/labels/${ID}`); // the same address: the same view
  errorPageShown(new Error(CANARY));
  assert.equal(sent.length, 2);
  assertNoCanary(JSON.stringify(sent), 'what the browser sends');
});

test('a page without a route template sends nothing; a document sends at most MAX_COUNTS_PER_DOCUMENT', () => {
  const host = fakeWindow('/no-such-page');
  const sent: BrowserErrorCount[] = [];
  const counts = startErrorCounts(host, count => sent.push(count));
  host.fire('error', thrown(`${ORIGIN}/a.js`));
  assert.deepEqual(sent, []);
  for (let i = 0; i < 30; i++) {
    counts.navigated(i % 2 ? '/start' : '/records');
    host.fire('unhandledrejection', {});
  }
  assert.equal(sent.length, MAX_COUNTS_PER_DOCUMENT);
});

test('stopping removes every listener; an error page shown after it (the whole layout failed) is still counted', () => {
  const host = fakeWindow('/start');
  const sent: BrowserErrorCount[] = [];
  const counts = startErrorCounts(host, count => sent.push(count));
  assert.equal(host.listening(), 3);
  counts.stop();
  assert.equal(host.listening(), 0);
  host.fire('error', thrown(`${ORIGIN}/a.js`));
  errorPageShown(new Error(CANARY));
  assert.deepEqual(sent, [{ kind: 'page', route: '/start' }]);
});

test('a count goes by sendBeacon as JSON to POII\'s own /api/web-errors', async () => {
  const host = fakeWindow('/start');
  const beacons: Array<{ url: string; type: string; body: string }> = [];
  const pending: Array<Promise<void>> = [];
  host.navigator = { sendBeacon: (url: string, data: Blob) => { pending.push(data.text().then(body => { beacons.push({ url, type: data.type, body }); })); return true; } };
  startErrorCounts(host);
  host.fire('unhandledrejection', { reason: new Error(CANARY) });
  await Promise.all(pending);
  assert.deepEqual(beacons, [{ url: '/api/web-errors', type: 'application/json', body: '{"kind":"rejection","route":"/start"}' }]);
  assert.equal(WEB_ERRORS_ENDPOINT, '/api/web-errors');
});

// ----- the web app's check before the API ----------------------------------------------------------------------------

const post = (body: string, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
  new Request('http://web.test/api/web-errors', { method: 'POST', body, headers });

test('the kinds and the size limit are the contract\'s', async () => {
  const { WEB_ERROR_MAX_BYTES, WebBrowserErrorKind, WebServerErrorKind } = await contracts();
  assert.equal(MAX_COUNT_BYTES, WEB_ERROR_MAX_BYTES);
  assert.deepEqual([...BROWSER_ERROR_KINDS].sort(), [...WebBrowserErrorKind.options].sort());
  assert.deepEqual(['action', 'page', 'proxy', 'route'], [...WebServerErrorKind.options].sort());
});

test('the web app passes on only a checked browser count of one of its pages with the menu, as side browser', async () => {
  assert.deepEqual(await checkedBrowserCount(post('{"kind":"error","route":"/sources/[id]/read"}')), { side: 'browser', kind: 'error', route: '/sources/[id]/read' });
  assert.deepEqual(await checkedBrowserCount(post('{"route":"/start","kind":"form"}', { 'content-type': 'application/json; charset=utf-8' })), {
    side: 'browser', kind: 'form', route: '/start',
  });
  const good = { kind: 'page', route: '/start' };
  const refusals: Array<[Request, number, string]> = [
    [post(JSON.stringify(good), { 'content-type': 'text/plain' }), 415, 'unsupported_media_type'],
    [post('not json'), 400, 'invalid_json'],
    [post(JSON.stringify({ ...good, message: CANARY })), 400, 'validation_failed'],
    [post(JSON.stringify({ ...good, stack: CANARY })), 400, 'validation_failed'],
    [post(JSON.stringify({ ...good, side: 'server' })), 400, 'validation_failed'], // a browser never counts a server error
    [post(JSON.stringify({ ...good, kind: 'action' })), 400, 'validation_failed'],
    [post(JSON.stringify({ ...good, kind: 'toString' })), 400, 'validation_failed'],
    [post(JSON.stringify({ ...good, route: '/signin' })), 400, 'validation_failed'], // a page without the menu
    [post(JSON.stringify({ ...good, route: `/sources/${ID}/read` })), 400, 'validation_failed'],
    [post(JSON.stringify({ ...good, route: 'other' })), 400, 'validation_failed'],
    [post(JSON.stringify({ kind: 'page' })), 400, 'validation_failed'],
    [post(JSON.stringify([good])), 400, 'validation_failed'],
    [post('null'), 400, 'validation_failed'],
    [post(JSON.stringify({ ...good, pad: 'x'.repeat(MAX_COUNT_BYTES) })), 413, 'payload_too_large'],
  ];
  for (const [request, status, error] of refusals) {
    const answer = await checkedBrowserCount(request);
    assert.ok(answer instanceof Response, error);
    assert.equal(answer.status, status, error);
    const body = await answer.json();
    assert.equal(body.error, error);
    assert.match(body.requestId, /^[0-9a-f-]{36}$/, 'every refusal carries a request id');
    assert.equal(answer.headers.get('cache-control'), 'no-store');
    assertNoCanary(JSON.stringify(body), 'a refusal');
  }
});
