// GET /metrics (ADR-0015 §8 Monitoring): the bearer token, the route templates as labels, and nothing private in the
// output. The integration part runs against its own fresh database, so the job and backup figures are exact.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { of } from 'rxjs';
import { config, type Settings } from '../src/config.js';
import { ApiExceptionFilter } from '../src/common/exception.filter.js';
import { AppError } from '../src/common/errors.js';
import type { Db } from '../src/db/client.js';
import { job, opsBackupRun } from '../src/db/schema/index.js';
import type { JobRunner } from '../src/jobs/job-runner.js';
import { bearerMatches } from '../src/metrics/metrics.controller.js';
import {
  ApiMetrics, NAMED_ROUTE_KINDS, RouteTemplateInterceptor, errorCodeLabel, methodLabel, routeLabel, statusClass, type HttpRequestLike,
} from '../src/metrics/metrics.js';
import { client, createFreshDatabase, nonce, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

const TOKEN = `metrics-${randomUUID()}-${randomUUID()}`;
const BASE_ENV = { DATABASE_URL: 'postgres://x', GIT_SHA: 'abc' };

/** The value of one sample line, e.g. `poii_jobs{kind="other",status="failed"}`; undefined when absent. */
function sample(text: string, series: string): number | undefined {
  const line = text.split('\n').find(l => l.startsWith(`${series} `));
  return line === undefined ? undefined : Number(line.slice(series.length + 1));
}

describe('metrics settings and labels', () => {
  test('POII_METRICS_TOKEN is off when unset or empty, and refused when too short or with spaces', () => {
    assert.equal(config(BASE_ENV).metricsToken, null);
    assert.equal(config({ ...BASE_ENV, POII_METRICS_TOKEN: '' }).metricsToken, null);
    assert.equal(config({ ...BASE_ENV, POII_METRICS_TOKEN: TOKEN }).metricsToken, TOKEN);
    assert.throws(() => config({ ...BASE_ENV, POII_METRICS_TOKEN: 'short' }), /POII_METRICS_TOKEN must be 32 to 512/);
    assert.throws(() => config({ ...BASE_ENV, POII_METRICS_TOKEN: `${TOKEN} x` }), /without spaces/);
    // The message never repeats the value.
    assert.throws(() => config({ ...BASE_ENV, POII_METRICS_TOKEN: 'short-secret-value' }), e => !String(e).includes('short-secret-value'));
  });

  test('only the exact bearer token matches', () => {
    assert.equal(bearerMatches(`Bearer ${TOKEN}`, TOKEN), true);
    assert.equal(bearerMatches(`bearer ${TOKEN}`, TOKEN), true);
    assert.equal(bearerMatches(undefined, TOKEN), false);
    assert.equal(bearerMatches('', TOKEN), false);
    assert.equal(bearerMatches('Bearer ', TOKEN), false);
    assert.equal(bearerMatches(TOKEN, TOKEN), false);
    assert.equal(bearerMatches(`Basic ${TOKEN}`, TOKEN), false);
    assert.equal(bearerMatches(`Bearer ${TOKEN}x`, TOKEN), false);
    assert.equal(bearerMatches(`Bearer ${TOKEN.slice(0, -1)}`, TOKEN), false);
    assert.equal(bearerMatches(`Bearer ${TOKEN} extra`, TOKEN), false);
  });

  test('labels come from a fixed set: route templates, never paths', () => {
    // The template is taken when a controller handles the request; Nest's catch-all middleware route never counts.
    const handled = (req: HttpRequestLike) => {
      const context = { getType: () => 'http', switchToHttp: () => ({ getRequest: () => req }) };
      new RouteTemplateInterceptor().intercept(context as never, { handle: () => of(null) });
      return routeLabel(req);
    };
    assert.equal(handled({ method: 'GET', url: '/v1/sources/abc', route: { path: '/v1/sources/:id' } }), '/v1/sources/:id');
    assert.equal(handled({ method: 'GET', url: '/x', route: { path: /regex/ } }), 'unmatched');
    assert.equal(routeLabel({ method: 'GET', url: '/v1/sources/abc', route: { path: '/{*path}' } }), 'unmatched');
    assert.equal(routeLabel({ method: 'GET', url: '/v1/sources/abc?q=secret' }), 'unmatched');
    assert.equal(routeLabel({ method: 'POST', url: '/v1/auth/sign-in/username', originalUrl: '/v1/auth/sign-in/username' }), '/v1/auth/*');
    assert.equal(methodLabel('get'), 'GET');
    assert.equal(methodLabel('PROPFIND'), 'OTHER');
    assert.equal(statusClass(204), '2xx');
    assert.equal(statusClass(503), '5xx');
    assert.equal(statusClass(42), 'other');
    assert.equal(errorCodeLabel('ai_disabled'), 'ai_disabled');
    assert.equal(errorCodeLabel('Some message with a title'), 'other');
  });

  test('the exception filter counts 5xx errors by code only', async () => {
    const settings = { ...config({ ...BASE_ENV, POII_METRICS_TOKEN: TOKEN }) } as Settings;
    const db = { pool: { totalCount: 1, idleCount: 1, waitingCount: 0, options: { max: 4 } }, orm: {} } as unknown as Db;
    const metrics = new ApiMetrics(settings, db, { kinds: () => [] } as unknown as JobRunner);
    const filter = new ApiExceptionFilter(metrics);
    const res = { setHeader: () => undefined, status() { return this; }, json: () => undefined };
    const host = { switchToHttp: () => ({ getRequest: () => ({ method: 'GET', url: '/v1/x', requestId: 'r1' }), getResponse: () => res }) };
    const errors = console.error;
    console.error = () => undefined;
    try {
      filter.catch(new Error('a secret title in a message'), host as never);
      filter.catch(new AppError(503, 'ai_disabled', 'off'), host as never);
      filter.catch(new AppError(404, 'not_found', 'nope'), host as never);
    } finally {
      console.error = errors;
    }
    const warn = console.warn;
    console.warn = () => undefined;
    let text: string;
    try {
      text = await metrics.render();
    } finally {
      console.warn = warn;
    }
    assert.equal(sample(text, 'poii_unhandled_errors_total{code="internal"}'), 1);
    assert.equal(sample(text, 'poii_unhandled_errors_total{code="ai_disabled"}'), 1);
    assert.equal(sample(text, 'poii_unhandled_errors_total{code="not_found"}'), undefined);
    assert.ok(!text.includes('secret title'));
    // The fake database cannot be read: those parts are left out and counted, the scrape still answers.
    assert.equal(sample(text, 'poii_metrics_collect_errors_total{part="jobs"}'), 1);
    assert.equal(sample(text, 'poii_db_pool_max_connections'), 4);
  });
});

describe('GET /metrics', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let off: TestApi;
  let api: TestApi;
  let c: Client;

  before(async () => {
    database = await createFreshDatabase();
    off = await startApi(database.url, { POII_AI_ENABLED: 'false' });
    api = await startApi(database.url, { POII_METRICS_TOKEN: TOKEN, POII_AI_ENABLED: 'false', POII_AI_MONTHLY_CAP_USD_OPENAI: '30' });
    c = client(api.base);
  });
  after(async () => {
    await off?.close();
    await api?.close();
    await database?.drop();
  });

  const scrape = (base: string, headers: Record<string, string> = {}) => fetch(`${base}/metrics`, { headers });

  test('404 without POII_METRICS_TOKEN, 401 without or with a wrong token, 200 with the right one', async () => {
    const unset = await scrape(off.base, { authorization: `Bearer ${TOKEN}` });
    assert.equal(unset.status, 404);
    assert.equal((await unset.json()).error, 'not_found');

    const missing = await scrape(api.base);
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.get('www-authenticate'), 'Bearer');
    const body = await missing.json();
    assert.equal(body.error, 'unauthorized');
    assert.ok(!JSON.stringify(body).includes(TOKEN));
    assert.equal((await scrape(api.base, { authorization: `Bearer ${TOKEN.slice(0, -1)}x` })).status, 401);
    assert.equal((await scrape(api.base, { authorization: 'Bearer short' })).status, 401);
    assert.equal((await scrape(api.base, { authorization: TOKEN })).status, 401);

    const ok = await scrape(api.base, { authorization: `Bearer ${TOKEN}` });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type') ?? '', /^text\/plain; version=0\.0\.4/);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    const text = await ok.text();
    for (const name of [
      'process_resident_memory_bytes', 'nodejs_eventloop_lag_seconds', 'nodejs_heap_size_used_bytes', 'poii_db_pool_connections{state="total"}',
      'poii_storage_disk_used_ratio', 'poii_backup_last_success_timestamp_seconds', 'poii_backup_page_last_timestamp_seconds',
      'poii_ai_month_cap_usd{provider="openai"}', 'poii_build_info{version="test"}',
    ]) assert.ok(text.includes(`\n${name}`), `${name} is in the output`);
    assert.equal(sample(text, 'poii_ai_month_cap_usd{provider="openai"}'), 30);
    assert.equal(sample(text, 'poii_ai_month_spent_usd{provider="anthropic"}'), 0);
    const disk = sample(text, 'poii_storage_disk_used_ratio')!;
    assert.ok(disk > 0 && disk < 1, `disk ratio ${disk}`);
    // Every job kind the code registers is listed, at 0.
    assert.equal(sample(text, 'poii_jobs{kind="upload.assemble",status="queued"}'), 0);
    assert.equal(sample(text, 'poii_job_oldest_queued_age_seconds{kind="backup.create"}'), 0);
    // No backup run yet.
    assert.equal(sample(text, 'poii_backup_last_success_timestamp_seconds'), 0);
    assert.equal(sample(text, 'poii_backup_last_run_status{status="failed"}'), 0);
    assert.ok(!text.includes('poii_metrics_collect_errors_total{'), 'every part was read');
    assert.ok(!text.includes(TOKEN));
    // Every POII metric the alert rules and the target figures use exists, so a renamed metric cannot silence an
    // alert or empty a figure. (Recorded names are `poii:…`, which the pattern leaves out.)
    for (const [file, least] of [['poii-alerts.yml', 10], ['poii-targets.yml', 5]] as const) {
      const rules = readFileSync(new URL(`../../../infra/monitoring/${file}`, import.meta.url), 'utf8');
      const used = new Set([...rules.matchAll(/\b(poii_[a-z0-9_]+)/g)].map(m => m[1]!.replace(/_(bucket|count|sum)$/, '')));
      assert.ok(used.size >= least, `${file} uses ${used.size} POII metrics`);
      for (const name of used) assert.ok(text.includes(`# HELP ${name} `), `${name}, used by ${file}, is exported`);
    }
  });

  test('requests are counted under their route template; no title, id, query or text appears', async () => {
    const mark = `Zebra-quartz ${nonce()}`;
    const content = `A distinctive sentence about ${mark} that must never reach the metrics.\n`;
    const created = await c.post('/v1/sources', { title: `Title ${mark}`, kind: 'paste', content });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id: string = created.body.id;
    assert.equal((await c.get(`/v1/sources/${id}`)).status, 200);
    const missingId = randomUUID();
    assert.equal((await c.get(`/v1/sources/${missingId}`)).status, 404);
    await c.get(`/v1/sources?q=${encodeURIComponent(mark)}`);
    await c.get(`/no-such-path-${encodeURIComponent(mark)}`);
    // Refused by the context interceptor (an Idempotency-Key that is too long): still counted under its template.
    assert.equal((await c.post('/v1/sources', { title: mark }, { 'idempotency-key': 'k'.repeat(201) })).status, 400);
    // A 5xx answer through the error handler: AI is off, so this is 503 ai_disabled.
    const previewId = randomUUID();
    assert.equal((await c.get(`/v1/ai/previews/${previewId}`)).status, 503);
    // A backup made from the Backup page (compatibility route; builds an export_run of kind backup).
    assert.equal((await c.post('/v1/backup', {})).status, 200);
    // A failed job whose kind is not one the code registers, and a scheduled backup run that failed after one that succeeded.
    const workspaceId = (await c.get('/v1/me')).body.workspace.id as string;
    await api.db.orm.insert(job).values({
      id: randomUUID(), workspaceId, createdByActorId: randomUUID(), kind: `kind ${mark}`, status: 'failed', finishedAt: new Date(),
    });
    const hourAgo = new Date(Date.now() - 3_600_000);
    await api.db.orm.insert(opsBackupRun).values([
      { id: randomUUID(), startedAt: hourAgo, finishedAt: new Date(hourAgo.getTime() + 60_000), target: 'local', status: 'succeeded', objectKey: `poii-backup-${mark}` },
      { id: randomUUID(), startedAt: new Date(), finishedAt: new Date(), target: 'local', status: 'failed', error: `failed for ${mark}` },
    ]);

    const response = await scrape(api.base, { authorization: `Bearer ${TOKEN}` });
    assert.equal(response.status, 200);
    const text = await response.text();

    assert.ok((sample(text, 'poii_http_requests_total{method="GET",route="/v1/sources/:id",status_class="2xx",kind="standard"}') ?? 0) >= 1);
    assert.ok((sample(text, 'poii_http_requests_total{method="GET",route="/v1/sources/:id",status_class="4xx",kind="standard"}') ?? 0) >= 1);
    assert.ok((sample(text, 'poii_http_requests_total{method="POST",route="/v1/sources",status_class="2xx",kind="standard"}') ?? 0) >= 1);
    assert.ok((sample(text, 'poii_http_requests_total{method="GET",route="unmatched",status_class="4xx",kind="standard"}') ?? 0) >= 1);
    assert.equal(sample(text, 'poii_http_requests_total{method="POST",route="/v1/sources",status_class="4xx",kind="standard"}'), 1);
    assert.equal(sample(text, 'poii_http_requests_total{method="POST",route="/v1/backup",status_class="2xx",kind="transfer"}'), 1);
    // The earlier scrapes are requests too, of no person: monitoring.
    assert.ok((sample(text, 'poii_http_requests_total{method="GET",route="/metrics",status_class="2xx",kind="monitoring"}') ?? 0) >= 1);
    // Timed by method, route, status class and kind; the targets' 0.3 s and 0.8 s are bucket edges.
    const read = 'method="GET",route="/v1/sources/:id"';
    assert.ok((sample(text, `poii_http_request_duration_seconds_bucket{le="10",${read},status_class="2xx",kind="standard"}`) ?? 0) >= 1);
    assert.ok((sample(text, `poii_http_request_duration_seconds_bucket{le="10",${read},status_class="4xx",kind="standard"}`) ?? 0) >= 1);
    for (const le of ['0.3', '0.8', '1.5']) {
      assert.ok(text.includes(`poii_http_request_duration_seconds_bucket{le="${le}",${read},status_class="2xx",kind="standard"}`), `bucket ${le}`);
    }
    assert.equal(sample(text, 'poii_http_server_errors_total{route="/v1/ai/previews/:id"}'), 1);
    assert.equal(sample(text, 'poii_unhandled_errors_total{code="ai_disabled"}'), 1);
    assert.equal(sample(text, 'poii_jobs{kind="other",status="failed"}'), 1);
    assert.ok((sample(text, 'poii_job_last_failure_timestamp_seconds{kind="other"}') ?? 0) > Date.now() / 1000 - 600);
    assert.equal(sample(text, 'poii_backup_last_run_status{status="failed"}'), 1);
    assert.equal(sample(text, 'poii_backup_last_run_status{status="succeeded"}'), 0);
    assert.equal(sample(text, 'poii_backup_last_success_timestamp_seconds'), (hourAgo.getTime() + 60_000) / 1000);
    assert.ok((sample(text, 'poii_backup_page_last_timestamp_seconds') ?? 0) > Date.now() / 1000 - 600);

    // Nothing from the requests themselves: not the title, the text, the ids, the query or the unknown path.
    for (const secret of [mark, 'Zebra', 'distinctive sentence', id, missingId, previewId, workspaceId, 'no-such-path', '?q=']) {
      assert.ok(!text.includes(secret), `the output must not contain ${JSON.stringify(secret)}`);
    }
    // Every route label is a template or one of the fixed words.
    for (const match of text.matchAll(/route="([^"]*)"/g)) {
      const route = match[1]!;
      assert.ok(route === 'unmatched' || route === '/v1/auth/*' || /^\/[a-z0-9/:._{}*-]*$/i.test(route), `route label ${route}`);
      assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/.test(route), `route label ${route} has no id`);
    }
  });

  test('every route named as ai, import, transfer or monitoring exists and is labelled so', async () => {
    const id = randomUUID();
    const errors = console.error;
    console.error = () => undefined; // Some of these answer 5xx with AI off; the error handler logs them.
    try {
      for (const { method, route } of NAMED_ROUTE_KINDS) {
        const path = route.replace(/:[a-z]+/gi, id);
        const reply = await fetch(`${api.base}${path}`, {
          method,
          headers: {
            accept: 'application/json', 'content-type': 'application/json', ...(route === '/metrics' ? { authorization: `Bearer ${TOKEN}` } : {}),
          },
          // An empty object: refused by the contract before anything is changed or sent.
          body: method === 'GET' ? undefined : '{}',
        });
        await reply.arrayBuffer();
      }
    } finally {
      console.error = errors;
    }
    const text = await (await scrape(api.base, { authorization: `Bearer ${TOKEN}` })).text();
    const lines = text.split('\n');
    for (const { method, route, kind } of NAMED_ROUTE_KINDS) {
      const series = lines.filter(line => line.startsWith(`poii_http_requests_total{method="${method}",route="${route}",`));
      assert.ok(series.length > 0, `${method} ${route} is a real route (a request to it was counted under its template)`);
      for (const line of series) assert.ok(line.includes(`,kind="${kind}"} `), `${line} is counted as ${kind}`);
    }
  });
});
