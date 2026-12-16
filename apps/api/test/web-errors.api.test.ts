// POST /v1/web-errors (ADR-0015 Targets, errors): what the web app may count, who may send it, how often, and that it
// ends up only in the counters of GET /metrics. The web side (what its server and a browser send, and never send) is
// tested in apps/web/test/error-tracking-counts.test.ts and apps/web/test/error-counts.spec.ts.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { CreatedTokenResponse, WEB_ROUTE_TEMPLATE, WebErrorReport, type ApiError } from '@poii/contracts';
import { config, type Settings } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import type { JobRunner } from '../src/jobs/job-runner.js';
import { ApiMetrics, MAX_PAGE_ROUTES, routeKind } from '../src/metrics/metrics.js';
import { WEB_ERRORS_PER_MINUTE } from '../src/metrics/web-errors.controller.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type Reply, type TestApi } from './helpers.js';

const TOKEN = `metrics-${randomUUID()}-${randomUUID()}`;
const BASE_ENV = { DATABASE_URL: 'postgres://x', GIT_SHA: 'abc' };
const SERVER = { side: 'server', kind: 'page', route: '/sources/[id]/read' } as const;
const BROWSER = { side: 'browser', kind: 'rejection', route: '/start' } as const;
// The middle part is not hexadecimal on purpose: request, event and trace ids are hex, and a hex canary turns up in
// them by chance (one failed CI on 2026-12-13), which would fail the test with nothing leaked. As in #295.
const CANARY = 'CANARY-5w1x source text';

function sample(text: string, series: string): number | undefined {
  const line = text.split('\n').find(l => l.startsWith(`${series} `));
  return line === undefined ? undefined : Number(line.slice(series.length + 1));
}

function fakeMetrics(env: Record<string, string> = {}): ApiMetrics {
  const settings = { ...config({ ...BASE_ENV, ...env }) } as Settings;
  const db = { pool: { totalCount: 1, idleCount: 1, waitingCount: 0, options: { max: 4 } }, orm: {} } as unknown as Db;
  return new ApiMetrics(settings, db, { kinds: () => [] } as unknown as JobRunner);
}

async function quietRender(metrics: ApiMetrics): Promise<string> {
  const warn = console.warn;
  console.warn = () => undefined; // The fake database cannot be read; those parts are skipped and logged.
  try {
    return await metrics.render();
  } finally {
    console.warn = warn;
  }
}

describe('web error counts: the contract and the counters', () => {
  test('a report holds a side, a kind of that side and a route template, nothing else', () => {
    for (const ok of [
      SERVER, BROWSER,
      { side: 'server', kind: 'action', route: '/records/[id]' },
      { side: 'server', kind: 'route', route: '/api/uploads/[id]/parts/[index]' },
      { side: 'server', kind: 'route', route: '/labels/topics.ttl' },
      { side: 'server', kind: 'proxy', route: 'other' },
      { side: 'browser', kind: 'error', route: '/' },
      { side: 'browser', kind: 'page', route: '/imports/library/[batchId]/items/[itemId]' },
      { side: 'browser', kind: 'form', route: '/export/agent-instructions' },
    ]) assert.ok(WebErrorReport.safeParse(ok).success, JSON.stringify(ok));
    const refused: unknown[] = [
      { ...SERVER, message: CANARY }, // never a message
      { ...BROWSER, stack: `Error: ${CANARY}\n    at x (https://poii.example/_next/a.js:1:1)` },
      { ...BROWSER, url: '/sources/1/read?q=x' },
      { ...BROWSER, userAgent: 'Mozilla/5.0' },
      { ...BROWSER, device: 'phone' },
      { ...BROWSER, count: 3 },
      { side: 'server', kind: 'rejection', route: '/start' }, // a browser kind on the server side
      { side: 'browser', kind: 'action', route: '/start' }, // and the other way round
      { side: 'both', kind: 'page', route: '/start' },
      { kind: 'page', route: '/start' },
      { ...SERVER, route: `/sources/${randomUUID()}/read` }, // an id instead of the template
      { ...SERVER, route: '/sources/0f3c/read' },
      { ...SERVER, route: '/search?q=secret' },
      { ...SERVER, route: '/Sources' },
      { ...SERVER, route: '/a title with spaces' },
      { ...SERVER, route: 'sources' },
      { ...SERVER, route: '/sources/' },
      { ...SERVER, route: '/labels/topics..ttl' },
      { ...SERVER, route: `/${'a/'.repeat(8)}a` }, // nine segments
      { ...SERVER, route: 'Other' },
      null,
      'side=server',
    ];
    for (const body of refused) assert.equal(WebErrorReport.safeParse(body).success, false, JSON.stringify(body));
    assert.ok(WEB_ROUTE_TEMPLATE.test('/settings/people'));
    assert.ok(!WEB_ROUTE_TEMPLATE.test('/settings/people/'));
  });

  test('reports become counters by kind and route template, server and browser apart; nothing while metrics are off', async () => {
    const metrics = fakeMetrics({ POII_METRICS_TOKEN: TOKEN });
    metrics.recordWebError(WebErrorReport.parse(SERVER));
    metrics.recordWebError(WebErrorReport.parse(SERVER));
    metrics.recordWebError(WebErrorReport.parse({ side: 'server', kind: 'action', route: '/records/[id]' }));
    metrics.recordWebError(WebErrorReport.parse(BROWSER));
    metrics.recordWebError(WebErrorReport.parse({ side: 'browser', kind: 'page', route: '/sources/[id]/read' }));
    metrics.webErrorRateLimited('browser');
    const text = await quietRender(metrics);
    assert.equal(sample(text, 'poii_web_server_errors_total{kind="page",route="/sources/[id]/read"}'), 2);
    assert.equal(sample(text, 'poii_web_server_errors_total{kind="action",route="/records/[id]"}'), 1);
    assert.equal(sample(text, 'poii_web_browser_errors_total{kind="rejection",route="/start"}'), 1);
    assert.equal(sample(text, 'poii_web_browser_errors_total{kind="page",route="/sources/[id]/read"}'), 1);
    assert.equal(sample(text, 'poii_web_server_errors_total{kind="rejection",route="/start"}'), undefined);
    assert.equal(sample(text, 'poii_web_error_reports_total{side="server",outcome="recorded"}'), 3);
    assert.equal(sample(text, 'poii_web_error_reports_total{side="browser",outcome="recorded"}'), 2);
    assert.equal(sample(text, 'poii_web_error_reports_total{side="browser",outcome="rate_limited"}'), 1);

    const off = fakeMetrics();
    off.recordWebError(WebErrorReport.parse(SERVER));
    off.webErrorRateLimited('server');
    const none = await quietRender(off);
    assert.ok(!none.includes('poii_web_server_errors_total{'));
    assert.equal(sample(none, 'poii_web_error_reports_total{side="server",outcome="recorded"}'), undefined);
  });

  test(`at most ${MAX_PAGE_ROUTES} route templates are labels; later ones are counted as other`, async () => {
    const metrics = fakeMetrics({ POII_METRICS_TOKEN: TOKEN });
    const word = (n: number) => n.toString(26).split('').map(d => String.fromCharCode(97 + parseInt(d, 26))).join('');
    for (let i = 0; i < MAX_PAGE_ROUTES + 5; i++) metrics.recordWebError(WebErrorReport.parse({ side: 'server', kind: 'route', route: `/p${word(i)}` }));
    metrics.recordWebError(WebErrorReport.parse({ side: 'browser', kind: 'error', route: '/pa' }));
    const text = await quietRender(metrics);
    const routes = new Set([...text.matchAll(/^poii_web_server_errors_total\{kind="route",route="([^"]*)"/gm)].map(m => m[1]));
    assert.equal(routes.size, MAX_PAGE_ROUTES + 1);
    assert.equal(sample(text, 'poii_web_server_errors_total{kind="route",route="other"}'), 5);
    assert.equal(sample(text, 'poii_web_browser_errors_total{kind="error",route="/pa"}'), 1, 'a route seen before the cap keeps its label');
  });

  test('the report itself is monitoring, like page timing: it counts towards no target', () => {
    assert.equal(routeKind('POST', '/v1/web-errors'), 'monitoring');
  });
});

describe('POST /v1/web-errors', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let off: TestApi;
  let c: Client;

  before(async () => {
    database = await createFreshDatabase();
    api = await startApi(database.url, { POII_METRICS_TOKEN: TOKEN, POII_AI_ENABLED: 'false' });
    off = await startApi(database.url, { POII_AI_ENABLED: 'false' });
    c = client(api.base);
  });
  after(async () => {
    await api?.close();
    await off?.close();
    await database?.drop();
  });

  const scrape = async () => (await fetch(`${api.base}/metrics`, { headers: { authorization: `Bearer ${TOKEN}` } })).text();

  test('a person\'s count is answered 204 and added to its counter; nothing about the person appears', async () => {
    for (const body of [SERVER, BROWSER]) {
      const sent = await c.post('/v1/web-errors', body);
      assert.equal(sent.status, 204, JSON.stringify(sent.body));
      assert.equal(sent.body, null);
    }
    const text = await scrape();
    assert.equal(sample(text, 'poii_web_server_errors_total{kind="page",route="/sources/[id]/read"}'), 1);
    assert.equal(sample(text, 'poii_web_browser_errors_total{kind="rejection",route="/start"}'), 1);
    const me = (await c.get('/v1/me')).body;
    for (const secret of [me.actor.id, me.workspace.id]) assert.ok(!text.includes(secret));
    // The count itself is monitoring, not a request a person waits for, and not a server error of the API.
    assert.ok((sample(text, 'poii_http_requests_total{method="POST",route="/v1/web-errors",status_class="2xx",kind="monitoring"}') ?? 0) >= 2);
  });

  test('anything the contract does not allow is refused with 400 and a request id, and nothing of it is counted', async () => {
    const before = await scrape();
    for (const body of [
      { ...SERVER, message: CANARY },
      { ...BROWSER, stack: CANARY },
      { ...BROWSER, url: `/sources/${randomUUID()}/read?q=${encodeURIComponent(CANARY)}` },
      { ...SERVER, route: `/sources/${randomUUID()}/read` },
      { side: 'browser', kind: 'action', route: '/start' },
      { side: 'server', kind: 'page' },
    ]) {
      const refused = await c.post('/v1/web-errors', body);
      assert.equal(refused.status, 400, JSON.stringify(body));
      assert.equal(refused.body.error, 'validation_failed');
      assert.match(refused.body.requestId, /^[0-9a-f-]{36}$/);
    }
    const text = await scrape();
    for (const series of ['poii_web_error_reports_total{side="server",outcome="recorded"}', 'poii_web_error_reports_total{side="browser",outcome="recorded"}']) {
      assert.equal(sample(text, series), sample(before, series), series);
    }
    for (const part of ['CANARY', '5w1x', 'source text']) assert.ok(!text.includes(part), part);
  });

  test('without POII_METRICS_TOKEN a count is still checked, then dropped', async () => {
    const offClient = client(off.base);
    assert.equal((await offClient.post('/v1/web-errors', SERVER)).status, 204);
    assert.equal((await offClient.post('/v1/web-errors', { ...SERVER, message: 'x' })).status, 400);
  });

  test('only for a signed-in person: a token gets 403 person_required', async () => {
    const created = await c.post('/v1/tokens', { name: 'web errors test', scopes: ['read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { secret } = CreatedTokenResponse.parse(created.body);
    const byToken = await c.post('/v1/web-errors', BROWSER, { authorization: `Bearer ${secret}` });
    assert.equal(byToken.status, 403);
    assert.equal(byToken.body.error, 'person_required');
  });

  // Last: it uses up this person's allowance for the current minute.
  test(`more than ${WEB_ERRORS_PER_MINUTE} counts a minute from one person get 429 rate_limited, counted by side`, async () => {
    let limited: Reply<ApiError> | undefined;
    // 130 counts: however a minute boundary splits them, one minute holds more than 60.
    for (let i = 0; i < 130 && !limited; i++) {
      const reply = await c.post('/v1/web-errors', { side: 'server', kind: 'route', route: '/api/jobs/[id]' });
      if (reply.status === 429) limited = reply;
      else assert.equal(reply.status, 204);
    }
    assert.ok(limited, 'the limit was reached');
    assert.equal(limited.body.error, 'rate_limited');
    assert.match(limited.body.requestId, /^[0-9a-f-]{36}$/);
    const retryAfter = Number(limited.headers.get('retry-after'));
    assert.ok(retryAfter >= 1 && retryAfter <= 60, `retry-after ${retryAfter}`);
    assert.ok((sample(await scrape(), 'poii_web_error_reports_total{side="server",outcome="rate_limited"}') ?? 0) >= 1);
  });
});
