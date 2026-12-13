// ADR-0015 §8 error tracking on the web app's server side: instrumentation.ts's onRequestError with a request whose
// path, query and headers are full of a canary, sent to a fake ingest server on localhost; the DSN rules; the limits.
import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { ApiError, ApiTimeoutError } from '../src/lib/api';
import {
  buildEvent, envelope, framePath, parseDsn, REPORT_TIMEOUT_MS, ReportLimiter, requestTags, settingsFromEnv, stackFrames, webReporter,
  WebErrorReporter, type ErrorEvent,
} from '../src/lib/error-tracking';

// The middle part is not hexadecimal on purpose: random event, trace and span ids are hex, and a hex canary such as
// '7f3e' turns up in them by chance (CI on main, 2026-12-13), which would fail the test with nothing leaked.
const CANARY = 'CANARY-qz7x source text';
const CANARY_PARTS = ['CANARY', 'qz7x', 'source text', 'source%20text'];
const SHA = 'a'.repeat(40);

function assertNoCanary(text: string, where: string) {
  for (const part of CANARY_PARTS) assert.ok(!text.includes(part), `${where} must not contain ${JSON.stringify(part)}: ${text.slice(0, 400)}`);
}

function eventOf(body: string): ErrorEvent {
  const lines = body.trimEnd().split('\n');
  assert.equal(lines.length, 3);
  const item = JSON.parse(lines[1]!);
  assert.equal(item.type, 'event');
  assert.equal(item.length, Buffer.byteLength(lines[2]!, 'utf8'));
  return JSON.parse(lines[2]!) as ErrorEvent;
}

describe('onRequestError (instrumentation.ts) against a fake ingest server', () => {
  const arrivals: Array<{ url: string; headers: IncomingHttpHeaders; body: string }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      arrivals.push({ url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"id":"0"}');
    });
  });
  const saved: Record<string, string | undefined> = {};
  const env = (values: Record<string, string>) => {
    for (const [key, value] of Object.entries(values)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
  };

  before(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    env({
      POII_ERROR_TRACKING_DSN: `http://publickey@127.0.0.1:${port}/5`, POII_ERROR_TRACKING_ENVIRONMENT: 'test', GIT_SHA: SHA, NEXT_RUNTIME: 'nodejs',
    });
  });
  after(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  test('only the method, the route template and the digest are read from what Next hands over', async () => {
    const { onRequestError, register } = await import('../src/instrumentation');
    await register();
    const encoded = encodeURIComponent(CANARY);
    const request = {
      path: `/sources/${encoded}?q=${encoded}`,
      method: 'POST',
      headers: {
        cookie: `poii_session=${encoded}`, 'user-agent': CANARY, referer: `https://poii.example.test/search?q=${encoded}`,
        'x-forwarded-for': '203.0.113.9', 'next-action': CANARY, 'x-poii-path': `/sources/${encoded}`,
      },
    };
    const context = { routerKind: 'App Router', routePath: '/sources/[id]', routeType: 'action', renderSource: undefined, revalidateReason: undefined } as const;
    const error = Object.assign(new Error(`Could not save ${CANARY}`), { digest: '2468013579', detail: CANARY });
    await onRequestError(error, request, context);
    // An API failure carries the API's code and request id; a timeout its own name.
    const apiError = new ApiError(500, { error: 'internal', message: `about ${CANARY}`, requestId: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' });
    await onRequestError(apiError, { ...request, method: 'GET' }, { ...context, routePath: '/sources/[id]', routeType: 'render' });
    await onRequestError(new ApiTimeoutError(15_000, CANARY), request, { ...context, routePath: '/search', routeType: 'render' });
    await webReporter()!.flush();

    assert.equal(arrivals.length, 3);
    // The three were sent at once, so they may arrive in any order.
    // Not by exception type alone: ApiError sets no name of its own, so it reports as "Error", like the first one. The
    // API's code tag tells them apart.
    const rank = (body: string) => {
      const event = eventOf(body);
      if (event.exception.values[0].type === 'ApiTimeoutError') return 2;
      return event.tags.code === undefined ? 0 : 1;
    };
    arrivals.sort((a, b) => rank(a.body) - rank(b.body));
    for (const arrival of arrivals) {
      assertNoCanary(JSON.stringify(arrival), 'the arrival (URL, headers, envelope)');
      assert.ok(!arrival.body.includes('203.0.113.9') && !arrival.body.includes('poii_session'));
      assert.equal(arrival.url, '/api/5/envelope/');
      assert.match(String(arrival.headers['x-sentry-auth']), /sentry_key=publickey/);
    }
    const [first, second, third] = arrivals.map(a => eventOf(a.body)) as [ErrorEvent, ErrorEvent, ErrorEvent];
    assert.deepEqual(Object.keys(first).sort(), ['environment', 'event_id', 'exception', 'level', 'platform', 'release', 'server_name', 'tags', 'timestamp']);
    assert.equal(first.server_name, 'web');
    assert.equal(first.platform, 'node');
    assert.equal(first.level, 'error');
    assert.equal(first.release, SHA);
    assert.equal(first.environment, 'test');
    assert.deepEqual(first.tags, { route: '/sources/[id]', route_type: 'action', method: 'POST', digest: '2468013579' });
    assert.equal(first.exception.values[0].value, 'Unhandled Error');
    for (const frame of first.exception.values[0].stacktrace?.frames ?? []) {
      assert.deepEqual(Object.keys(frame).filter(k => !['function', 'filename', 'lineno', 'colno', 'in_app'].includes(k)), []);
      if (frame.filename) assert.ok(!/^([A-Za-z]:|\/)/.test(frame.filename), frame.filename);
    }
    assert.deepEqual(second.tags, { route: '/sources/[id]', route_type: 'render', method: 'GET', code: 'internal', request_id: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' });
    assert.equal(third.exception.values[0].type, 'ApiTimeoutError');
    assert.equal(third.tags.request_id, undefined, 'a request id that is not a UUID is left out');
  });
});

describe('the web reporter on its own', () => {
  test('DSN rules: https only (http to localhost), a public key and a numeric project id; the key never in a message', () => {
    assert.equal(parseDsn('https://publickey@errors.example.com/1').envelopeUrl, 'https://errors.example.com/api/1/envelope/');
    assert.equal(parseDsn('http://publickey@localhost:8000/12').envelopeUrl, 'http://localhost:8000/api/12/envelope/');
    for (const value of ['http://SECRETKEY9f8e@errors.example.com/1', 'https://SECRETKEY9f8e@errors.example.com/x', 'https://SECRETKEY9f8e:s@errors.example.com/1', 'SECRETKEY9f8e']) {
      assert.throws(() => parseDsn(value), e => e instanceof Error && /^POII_ERROR_TRACKING_DSN must look like/.test(e.message) && !e.message.includes('SECRETKEY9f8e'));
    }
    assert.equal(settingsFromEnv({}), null);
    assert.equal(settingsFromEnv({ POII_ERROR_TRACKING_DSN: '' }), null);
    assert.equal(settingsFromEnv({ POII_ERROR_TRACKING_DSN: 'https://k@errors.example.com/1', GIT_SHA: 'not a sha' })?.release, null);
    assert.throws(() => settingsFromEnv({ POII_ERROR_TRACKING_DSN: 'https://k@errors.example.com/1', POII_ERROR_TRACKING_ENVIRONMENT: 'a b' }), /ENVIRONMENT/);
  });

  test('a route path, digest or code of the wrong shape is left out', () => {
    const odd = Object.assign(new Error('x'), { digest: `NEXT_REDIRECT;replace;/sources/${CANARY};307;`, code: CANARY, requestId: CANARY });
    const event = buildEvent(odd, requestTags(odd, { method: 'PROPFIND', routePath: `/sources/${CANARY}`, routeType: 'other' }), { release: null, environment: null });
    assert.deepEqual(event.tags, { method: 'OTHER' });
    assertNoCanary(envelope(event), 'the envelope');
  });

  test('frame paths are relative to the web app; a message that looks like a frame is not read', () => {
    assert.equal(framePath('/app/apps/web/.next/server/chunks/ssr/[root-of-the-server]__0a1b._.js', '/app/apps/web'), '.next/server/chunks/ssr/[root-of-the-server]__0a1b._.js');
    assert.equal(framePath('/app/node_modules/.pnpm/next@16.4.6/node_modules/next/dist/server/base-server.js', '/app/apps/web'), 'node_modules/next/dist/server/base-server.js');
    assert.equal(framePath('/home/someone/x.js', '/app/apps/web'), undefined);
    const tricky = new Error(`x\n    at evil (${process.cwd()}/${'CANARY-qz7x'}.js:1:1)`);
    assert.ok(!stackFrames(tricky, process.cwd()).some(f => f.function === 'evil'));
  });

  test('limits: 30 a minute, one per fingerprint a minute; never throws; failures logged once without the DSN', async () => {
    assert.equal(REPORT_TIMEOUT_MS, 2_000, 'a report is given up after 2 s');
    let now = 0;
    const limiter = new ReportLimiter(undefined, undefined, () => now);
    assert.equal(Array.from({ length: 35 }, (_, i) => limiter.check(`k${i}`)).filter(o => o === 'send').length, 30);
    now += 60_000;
    assert.equal(limiter.check('k0'), 'send');
    assert.equal(limiter.check('k0'), 'duplicate');

    const logs: string[] = [];
    let calls = 0;
    const reporter = new WebErrorReporter(settingsFromEnv({ POII_ERROR_TRACKING_DSN: 'https://publickey@errors.example.com/1' })!, {
      fetch: async () => {
        calls++;
        throw Object.assign(new TypeError('fetch failed for https://publickey@errors.example.com'), { cause: { code: 'ECONNREFUSED' } });
      },
      log: line => logs.push(line),
    });
    const same = new Error('same');
    for (let i = 0; i < 3; i++) reporter.capture(same, { method: 'GET', routePath: '/x', routeType: 'render' });
    reporter.capture(new Error('other'), { method: 'GET', routePath: '/y', routeType: 'render' });
    await reporter.flush();
    assert.equal(calls, 2);
    assert.deepEqual(logs, ['{"event":"error_tracking.send_failed","reason":"ECONNREFUSED"}']);
    assert.doesNotThrow(() => reporter.capture(new Proxy(new Error('x'), { get() { throw new Error('trap'); } }), { method: 'GET' }));
  });
});
