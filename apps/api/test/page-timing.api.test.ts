// POST /v1/page-timing (ADR-0015 Targets, page speed): what a browser may report, who may report it, how often, and
// that it ends up only in the histograms of GET /metrics. Request kinds for the API speed target (metrics.ts
// ROUTE_KINDS) are checked against the real routes in metrics.api.test.ts.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { CreatedTokenResponse, PAGE_ROUTE_TEMPLATE, PageTimingReport, type ApiError } from '@poii/contracts';
import { config, type Settings } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import type { JobRunner } from '../src/jobs/job-runner.js';
import { ApiMetrics, MAX_PAGE_ROUTES, routeKind } from '../src/metrics/metrics.js';
import { MinuteLimiter, PAGE_TIMING_PER_MINUTE } from '../src/metrics/page-timing.controller.js';
import { startSigninApi } from './auth-helpers.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type Reply, type TestApi } from './helpers.js';

const TOKEN = `metrics-${randomUUID()}-${randomUUID()}`;
const BASE_ENV = { DATABASE_URL: 'postgres://x', GIT_SHA: 'abc' };
const REPORT = { route: '/sources/[id]/read', device: 'phone', lcpMs: 1800, inpMs: 120, cls: 0.02 } as const;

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

describe('page timing: the contract, the limiter and the histograms', () => {
  test('a report holds a page route template, a device class and up to three bounded numbers, nothing else', () => {
    assert.ok(PageTimingReport.safeParse(REPORT).success);
    assert.ok(PageTimingReport.safeParse({ route: '/', device: 'desktop', cls: 0 }).success);
    assert.ok(PageTimingReport.safeParse({ route: '/imports/library/[batchId]/items/[itemId]', device: 'desktop', inpMs: 0 }).success);
    assert.ok(PageTimingReport.safeParse({ route: '/export/agent-instructions', device: 'phone', lcpMs: 120_000 }).success);
    const refused: unknown[] = [
      { route: '/sources/[id]/read', device: 'phone' }, // no value
      { ...REPORT, url: 'https://poii.example/sources/1' }, // an extra field
      { ...REPORT, userAgent: 'Mozilla/5.0' },
      { ...REPORT, device: 'tablet' },
      { ...REPORT, lcpMs: -1 },
      { ...REPORT, lcpMs: 120_001 },
      { ...REPORT, inpMs: 12.5 },
      { ...REPORT, cls: 11 },
      { ...REPORT, cls: Number.NaN },
      { ...REPORT, route: `/sources/${randomUUID()}/read` }, // an id instead of the template
      { ...REPORT, route: '/sources/0f3c/read' },
      { ...REPORT, route: '/search?q=secret' },
      { ...REPORT, route: '/Sources' },
      { ...REPORT, route: '/a title with spaces' },
      { ...REPORT, route: 'sources' },
      { ...REPORT, route: '/sources/' },
      { ...REPORT, route: '//sources' },
      { ...REPORT, route: `/${'a/'.repeat(8)}a` }, // nine segments
      { ...REPORT, route: `/${'a'.repeat(33)}` },
      null,
      'route=/sources',
    ];
    for (const body of refused) assert.equal(PageTimingReport.safeParse(body).success, false, JSON.stringify(body));
    assert.ok(PAGE_ROUTE_TEMPLATE.test('/settings/people'));
    assert.ok(!PAGE_ROUTE_TEMPLATE.test('/settings/people/'));
  });

  test('the limiter allows PAGE_TIMING_PER_MINUTE a minute per key, and a new minute starts again', () => {
    let now = 1_700_000_020_000; // 40 s into a minute
    const limiter = new MinuteLimiter(3, () => now);
    assert.deepEqual([1, 2, 3, 4].map(() => limiter.take('a')), [true, true, true, false]);
    assert.equal(limiter.take('b'), true, 'each key has its own count');
    assert.equal(limiter.retryAfterSeconds(), 20);
    now += 20_000;
    assert.equal(limiter.take('a'), true, 'the next minute starts again');
    assert.equal(PAGE_TIMING_PER_MINUTE, 60);
  });

  test('reports become histograms by route and device, in seconds; nothing while metrics are off', async () => {
    const metrics = fakeMetrics({ POII_METRICS_TOKEN: TOKEN });
    metrics.recordPageTiming(PageTimingReport.parse(REPORT));
    metrics.recordPageTiming(PageTimingReport.parse({ route: '/sources/[id]/read', device: 'phone', lcpMs: 3100 }));
    metrics.recordPageTiming(PageTimingReport.parse({ route: '/start', device: 'desktop', cls: 0.3 }));
    metrics.pageTimingRateLimited();
    const text = await quietRender(metrics);
    const read = 'route="/sources/[id]/read",device="phone"';
    assert.equal(sample(text, `poii_web_vitals_lcp_seconds_bucket{le="2.5",${read}}`), 1);
    assert.equal(sample(text, `poii_web_vitals_lcp_seconds_bucket{le="4",${read}}`), 2);
    assert.equal(sample(text, `poii_web_vitals_lcp_seconds_sum{${read}}`), 4.9);
    assert.equal(sample(text, `poii_web_vitals_inp_seconds_bucket{le="0.2",${read}}`), 1);
    assert.equal(sample(text, `poii_web_vitals_inp_seconds_count{${read}}`), 1);
    assert.equal(sample(text, `poii_web_vitals_cls_bucket{le="0.025",${read}}`), 1);
    assert.equal(sample(text, 'poii_web_vitals_cls_bucket{le="0.25",route="/start",device="desktop"}'), 0);
    assert.equal(sample(text, 'poii_web_vitals_cls_count{route="/start",device="desktop"}'), 1);
    assert.equal(sample(text, 'poii_web_vitals_lcp_seconds_count{route="/start",device="desktop"}'), undefined, 'no LCP was sent for it');
    assert.equal(sample(text, 'poii_web_vitals_reports_total{outcome="recorded"}'), 3);
    assert.equal(sample(text, 'poii_web_vitals_reports_total{outcome="rate_limited"}'), 1);

    const off = fakeMetrics();
    off.recordPageTiming(PageTimingReport.parse(REPORT));
    off.pageTimingRateLimited();
    const none = await quietRender(off);
    assert.ok(!none.includes('route="/sources/[id]/read"'));
    assert.equal(sample(none, 'poii_web_vitals_reports_total{outcome="recorded"}'), undefined);
  });

  test(`at most ${MAX_PAGE_ROUTES} route templates are labels; later ones are counted as other`, async () => {
    const metrics = fakeMetrics({ POII_METRICS_TOKEN: TOKEN });
    const word = (n: number) => n.toString(26).split('').map(d => String.fromCharCode(97 + parseInt(d, 26))).join('');
    for (let i = 0; i < MAX_PAGE_ROUTES + 5; i++) metrics.recordPageTiming(PageTimingReport.parse({ route: `/p${word(i)}`, device: 'desktop', cls: 0 }));
    metrics.recordPageTiming(PageTimingReport.parse({ route: '/pa', device: 'desktop', cls: 0 }));
    const text = await quietRender(metrics);
    const routes = new Set([...text.matchAll(/^poii_web_vitals_cls_count\{route="([^"]*)"/gm)].map(m => m[1]));
    assert.equal(routes.size, MAX_PAGE_ROUTES + 1);
    assert.equal(sample(text, 'poii_web_vitals_cls_count{route="other",device="desktop"}'), 5);
    assert.equal(sample(text, 'poii_web_vitals_cls_count{route="/pa",device="desktop"}'), 2, 'a route seen before the cap keeps its label');
  });

  test('request kinds: AI and imports are named, the page timing itself is monitoring, everything else standard', () => {
    assert.equal(routeKind('POST', '/v1/ai/execute'), 'ai');
    assert.equal(routeKind('PUT', '/v1/uploads/:id/parts/:index'), 'import');
    assert.equal(routeKind('GET', '/v1/backups/:id/download'), 'transfer');
    assert.equal(routeKind('HEAD', '/health/ready'), 'monitoring');
    assert.equal(routeKind('POST', '/v1/page-timing'), 'monitoring');
    assert.equal(routeKind('GET', '/v1/ai/status'), 'standard');
    assert.equal(routeKind('GET', '/v1/uploads/:id'), 'standard');
    assert.equal(routeKind('POST', '/v1/sources'), 'standard');
    assert.equal(routeKind('GET', 'unmatched'), 'standard');
  });
});

describe('POST /v1/page-timing', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let signinDatabase: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi;
  let off: TestApi;
  let signin: TestApi;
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
    await signin?.close();
    await signinDatabase?.drop();
    await database?.drop();
  });

  const scrape = async () => (await fetch(`${api.base}/metrics`, { headers: { authorization: `Bearer ${TOKEN}` } })).text();

  test('a person\'s report is answered 204 and counted in the histograms; nothing about the person or a page appears', async () => {
    const sent = await c.post('/v1/page-timing', REPORT);
    assert.equal(sent.status, 204, JSON.stringify(sent.body));
    assert.equal(sent.body, null);
    const text = await scrape();
    const labels = 'route="/sources/[id]/read",device="phone"';
    assert.equal(sample(text, `poii_web_vitals_lcp_seconds_count{${labels}}`), 1);
    assert.equal(sample(text, `poii_web_vitals_inp_seconds_bucket{le="0.15",${labels}}`), 1);
    assert.equal(sample(text, `poii_web_vitals_cls_bucket{le="0.025",${labels}}`), 1);
    const me = (await c.get('/v1/me')).body;
    for (const secret of [me.actor.id, me.workspace.id]) assert.ok(!text.includes(secret));
    // The report itself is monitoring, not a request a person waits for.
    assert.ok((sample(text, 'poii_http_requests_total{method="POST",route="/v1/page-timing",status_class="2xx",kind="monitoring"}') ?? 0) >= 1);
  });

  test('anything the contract does not allow is refused with 400, and nothing is counted', async () => {
    const before = sample(await scrape(), 'poii_web_vitals_reports_total{outcome="recorded"}') ?? 0;
    for (const body of [
      { ...REPORT, route: `/sources/${randomUUID()}/read` },
      { ...REPORT, url: '/sources/1/read' },
      { route: '/start', device: 'phone' },
      { ...REPORT, device: 'tablet' },
      { ...REPORT, lcpMs: 'fast' },
    ]) {
      const refused = await c.post('/v1/page-timing', body);
      assert.equal(refused.status, 400, JSON.stringify(body));
      assert.equal(refused.body.error, 'validation_failed');
      assert.ok(refused.body.requestId);
    }
    assert.equal(sample(await scrape(), 'poii_web_vitals_reports_total{outcome="recorded"}') ?? 0, before);
  });

  test('without POII_METRICS_TOKEN a report is still checked, then dropped', async () => {
    const offClient = client(off.base);
    assert.equal((await offClient.post('/v1/page-timing', REPORT)).status, 204);
    assert.equal((await offClient.post('/v1/page-timing', { ...REPORT, url: 'x' })).status, 400);
  });

  test('only a signed-in person: a token gets 403 person_required, no session gets 401', async () => {
    const created = await c.post('/v1/tokens', { name: 'page timing test', scopes: ['read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { secret } = CreatedTokenResponse.parse(created.body);
    const byToken = await c.post('/v1/page-timing', REPORT, { authorization: `Bearer ${secret}` });
    assert.equal(byToken.status, 403);
    assert.equal(byToken.body.error, 'person_required');

    // Its own database: the sign-in adapter makes the owner a sign-in user there.
    signinDatabase = await createFreshDatabase();
    signin = await startSigninApi(signinDatabase.url);
    const anonymous = await client(signin.base).post('/v1/page-timing', REPORT);
    assert.equal(anonymous.status, 401);
  });

  // Last: it uses up this person's allowance for the current minute.
  test(`more than ${PAGE_TIMING_PER_MINUTE} reports a minute from one person get 429 rate_limited`, async () => {
    let limited: Reply<ApiError> | undefined;
    // 130 reports: however a minute boundary splits them, one minute holds more than 60.
    for (let i = 0; i < 130 && !limited; i++) {
      const reply = await c.post('/v1/page-timing', { route: '/start', device: 'desktop', cls: 0 });
      if (reply.status === 429) limited = reply;
      else assert.equal(reply.status, 204);
    }
    assert.ok(limited, 'the limit was reached');
    assert.equal(limited.body.error, 'rate_limited');
    const retryAfter = Number(limited.headers.get('retry-after'));
    assert.ok(retryAfter >= 1 && retryAfter <= 60, `retry-after ${retryAfter}`);
    assert.ok((sample(await scrape(), 'poii_web_vitals_reports_total{outcome="rate_limited"}') ?? 0) >= 1);
  });
});
