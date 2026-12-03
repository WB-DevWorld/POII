// ADR-0015 §8 Monitoring: POII's own metrics in the Prometheus text format, for the monitoring agent on the internal
// Docker network (GET /metrics, see metrics.controller.ts and docs/runbooks/monitoring.md). Every label comes from a
// small fixed set: methods, route templates such as /v1/sources/:id, status classes, job kinds and states named in
// the code, error codes, AI providers. Never a raw path, an id, a title, a query, a request body or source text.
// The figures read from the database (jobs, backups, AI spend) are read again on each scrape, with cheap queries.
import { statfs } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Inject, Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from '@prometheus-io/client';
import { and, desc, eq, inArray, notExists, sql } from 'drizzle-orm';
import type { Observable } from 'rxjs';
import { currentMonth, installMonthlyCapMicro, monthTotals } from '../ai/caps.js';
import { microToUsd } from '../ai/pricing.js';
import { DB, SETTINGS } from '../common/tokens.js';
import type { Settings } from '../config.js';
import type { Db } from '../db/client.js';
import { exportRun, job, opsBackupRun } from '../db/schema/index.js';
import { diskUsedPercent } from '../health.controller.js';
import { JobRunner } from '../jobs/job-runner.js';
import { aiProviderNames } from '../ports/ai-execution.js';

/** Up to about 10 s; 1.5 s is a bucket edge because the slow-response alert compares the p95 with it. */
export const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 1.5, 2.5, 5, 10];
/** How long one part of a scrape may read before it is skipped (counted in poii_metrics_collect_errors_total). */
export const COLLECT_TIMEOUT_MS = 5_000;

/** A request no route answered (an unknown path, or a method a path does not have). */
export const UNMATCHED_ROUTE = 'unmatched';
/** Better Auth's own handler (local-signin), mounted at /v1/auth before Nest's routes. */
export const AUTH_ROUTE = '/v1/auth/*';
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const JOB_STATES = ['queued', 'running', 'failed'] as const;
const BACKUP_STATES = ['running', 'succeeded', 'failed'] as const;
/** Error codes are stable machine-readable words from the code; anything else is counted as `other`. */
const ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const VERSION = /^[0-9A-Za-z._-]{1,64}$/;

type CollectPart = 'jobs' | 'backups' | 'disk' | 'ai';

/** The parts of an Express request the labels are read from. */
export interface HttpRequestLike {
  method: string;
  url: string;
  originalUrl?: string;
  baseUrl?: string;
  route?: { path?: unknown };
  /** The template of the controller route that ran, set by RouteTemplateInterceptor. */
  metricsRoute?: string;
}

export interface HttpResponseLike {
  statusCode: number;
  writableFinished: boolean;
  once(event: 'close', listener: () => void): unknown;
}

/**
 * Remembers the template of the controller route that handles the request (`/v1/sources/:id`). Only a matched
 * controller runs interceptors; Express's own `req.route` is not enough, because Nest's catch-all middleware route
 * (`/{*path}`) is what it holds for a path no controller has.
 */
@Injectable()
export class RouteTemplateInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const req = context.switchToHttp().getRequest<HttpRequestLike>();
      const template = req.route?.path;
      if (typeof template === 'string' && template.startsWith('/') && template.length <= 200) req.metricsRoute = `${req.baseUrl ?? ''}${template}`;
    }
    return next.handle();
  }
}

/** The route template that handled the request, never the path that was asked for. */
export function routeLabel(req: HttpRequestLike): string {
  if (req.metricsRoute) return req.metricsRoute;
  const path = (req.originalUrl ?? req.url).split('?')[0]!.toLowerCase();
  return path === '/v1/auth' || path.startsWith('/v1/auth/') ? AUTH_ROUTE : UNMATCHED_ROUTE;
}

export const methodLabel = (method: string): string => (METHODS.has(method.toUpperCase()) ? method.toUpperCase() : 'OTHER');

export const statusClass = (status: number): string => (status >= 100 && status < 600 ? `${Math.trunc(status / 100)}xx` : 'other');

export const errorCodeLabel = (code: string): string => (ERROR_CODE.test(code) ? code : 'other');

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'timeout' })), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/** Only an error's code or name goes to the log: a query error's message can carry its parameters. */
function errorName(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[A-Za-z0-9_]{1,32}$/.test(code)) return code;
  return error instanceof Error ? error.name : 'unknown';
}

let processRegistry: Registry | undefined;
/** Node's default metrics (memory, CPU, event loop, GC, handles): once per process, whatever the number of apps. */
function processMetrics(): Registry {
  if (!processRegistry) {
    processRegistry = new Registry();
    collectDefaultMetrics({ register: processRegistry });
  }
  return processRegistry;
}

@Injectable()
export class ApiMetrics {
  /** True while POII_METRICS_TOKEN is set: only then are requests timed and GET /metrics answered. */
  readonly enabled: boolean;
  private readonly registry = new Registry();

  private readonly requests: Counter<'method' | 'route' | 'status_class'>;
  private readonly duration: Histogram<'route'>;
  private readonly serverErrors: Counter<'route'>;
  private readonly unhandled: Counter<'code'>;
  private readonly jobs: Gauge<'kind' | 'status'>;
  private readonly jobOldestQueued: Gauge<'kind'>;
  private readonly jobLastFailure: Gauge<'kind'>;
  private readonly backupLastSuccess: Gauge;
  private readonly backupLastRun: Gauge;
  private readonly backupLastRunStatus: Gauge<'status'>;
  private readonly backupPageLast: Gauge;
  private readonly diskUsed: Gauge;
  private readonly aiSpent: Gauge<'provider'>;
  private readonly aiReserved: Gauge<'provider'>;
  private readonly aiCap: Gauge<'provider'>;
  private readonly pool: Gauge<'state'>;
  private readonly poolMax: Gauge;
  private readonly collectErrors: Counter<'part'>;

  constructor(
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(DB) private readonly db: Db,
    @Inject(JobRunner) private readonly runner: JobRunner,
  ) {
    this.enabled = settings.metricsToken !== null;
    const registers = [this.registry];
    this.requests = new Counter({
      name: 'poii_http_requests_total', help: 'HTTP requests answered, by method, route template and status class (aborted: the client left first).',
      labelNames: ['method', 'route', 'status_class'] as const, registers,
    });
    this.duration = new Histogram({
      name: 'poii_http_request_duration_seconds', help: 'Time from the request arriving to the last byte of the answer, by route template.',
      labelNames: ['route'] as const, buckets: DURATION_BUCKETS, registers,
    });
    this.serverErrors = new Counter({
      name: 'poii_http_server_errors_total', help: 'HTTP answers with a 5xx status, by route template.', labelNames: ['route'] as const, registers,
    });
    this.unhandled = new Counter({
      name: 'poii_unhandled_errors_total', help: 'Errors that ended a request with a 5xx status in the API\'s error handler, by error code.',
      labelNames: ['code'] as const, registers,
    });
    this.jobs = new Gauge({
      name: 'poii_jobs', help: 'Background jobs (ADR-0017) now queued, running or failed, by kind.', labelNames: ['kind', 'status'] as const, registers,
    });
    this.jobOldestQueued = new Gauge({
      name: 'poii_job_oldest_queued_age_seconds',
      help: 'How long the oldest queued job of this kind has been due (a job waiting out a retry back-off counts from when it is due again); 0 when none is due.',
      labelNames: ['kind'] as const, registers,
    });
    this.jobLastFailure = new Gauge({
      name: 'poii_job_last_failure_timestamp_seconds', help: 'When a job of this kind last failed for good (Unix time); 0 when none has.',
      labelNames: ['kind'] as const, registers,
    });
    this.backupLastSuccess = new Gauge({
      name: 'poii_backup_last_success_timestamp_seconds',
      help: 'When the newest successful scheduled backup run finished (Unix time, from ops_backup_run); 0 when none has succeeded.', registers,
    });
    this.backupLastRun = new Gauge({
      name: 'poii_backup_last_run_timestamp_seconds', help: 'When the newest scheduled backup run started (Unix time); 0 when none is recorded.', registers,
    });
    this.backupLastRunStatus = new Gauge({
      name: 'poii_backup_last_run_status', help: '1 for the status of the newest scheduled backup run (running, succeeded or failed), 0 for the others.',
      labelNames: ['status'] as const, registers,
    });
    this.backupPageLast = new Gauge({
      name: 'poii_backup_page_last_timestamp_seconds',
      help: 'When the newest backup made from the Backup page was made (Unix time, export_run of kind backup); 0 when none.', registers,
    });
    this.diskUsed = new Gauge({
      name: 'poii_storage_disk_used_ratio',
      help: 'How full the filesystem holding the stored originals is, from 0 to 1, counted as /health/disk and df count it.', registers,
    });
    this.aiSpent = new Gauge({
      name: 'poii_ai_month_spent_usd', help: 'AI spend settled this calendar month (UTC), in USD, by provider.', labelNames: ['provider'] as const, registers,
    });
    this.aiReserved = new Gauge({
      name: 'poii_ai_month_reserved_usd', help: 'AI spend reserved for calls not yet settled this month, in USD, by provider; it counts against the cap.',
      labelNames: ['provider'] as const, registers,
    });
    this.aiCap = new Gauge({
      name: 'poii_ai_month_cap_usd', help: 'The monthly AI cap in force in USD, by provider (stored by the owner, else POII_AI_MONTHLY_CAP_USD_*).', labelNames: ['provider'] as const, registers,
    });
    this.pool = new Gauge({
      name: 'poii_db_pool_connections', help: 'Database pool connections: total open, idle, and queries waiting for one.',
      labelNames: ['state'] as const, registers,
    });
    this.poolMax = new Gauge({ name: 'poii_db_pool_max_connections', help: 'The most connections the database pool opens.', registers });
    this.collectErrors = new Counter({
      name: 'poii_metrics_collect_errors_total', help: 'Scrapes in which one part of these metrics could not be read (its series are left out of that scrape).',
      labelNames: ['part'] as const, registers,
    });
    const build = new Gauge({ name: 'poii_build_info', help: 'The running commit (GIT_SHA); always 1.', labelNames: ['version'] as const, registers });
    build.set({ version: VERSION.test(settings.version) ? settings.version : 'unknown' }, 1);
    if (this.enabled) processMetrics();
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  /** Express middleware, mounted before every other handler: counts and times each request when it ends. */
  middleware(): (req: HttpRequestLike, res: HttpResponseLike, next: () => void) => void {
    return (req, res, next) => {
      const started = performance.now();
      res.once('close', () => this.observe(req, res, (performance.now() - started) / 1000));
      next();
    };
  }

  observe(req: HttpRequestLike, res: HttpResponseLike, seconds: number): void {
    const route = routeLabel(req);
    const finished = res.writableFinished;
    this.requests.inc({ method: methodLabel(req.method), route, status_class: finished ? statusClass(res.statusCode) : 'aborted' });
    if (!finished) return;
    this.duration.observe({ route }, seconds);
    if (res.statusCode >= 500) this.serverErrors.inc({ route });
  }

  /** Called by the API's exception filter for every error that becomes a 5xx answer. */
  unhandledError(code: string): void {
    this.unhandled.inc({ code: errorCodeLabel(code) });
  }

  /** The text Prometheus scrapes: Node's default metrics, then POII's own, read fresh. */
  async render(): Promise<string> {
    await this.refresh();
    const [own, node] = await Promise.all([this.registry.metrics(), this.enabled ? processMetrics().metrics() : Promise.resolve('')]);
    return node && !node.endsWith('\n') ? `${node}\n${own}` : `${node}${own}`;
  }

  /** Reads jobs, backups, disk and AI spend again. A part that fails or takes too long is left out of this scrape. */
  async refresh(): Promise<void> {
    await Promise.all([
      this.collect('jobs', () => this.readJobs(), () => { this.jobs.reset(); this.jobOldestQueued.reset(); this.jobLastFailure.reset(); }),
      this.collect('backups', () => this.readBackups(), () => {
        this.backupLastSuccess.reset(); this.backupLastRun.reset(); this.backupLastRunStatus.reset(); this.backupPageLast.reset();
      }),
      this.collect('disk', () => this.readDisk(), () => this.diskUsed.reset()),
      this.collect('ai', () => this.readAi(), () => { this.aiSpent.reset(); this.aiReserved.reset(); this.aiCap.reset(); }),
    ]);
    const pool = this.db.pool;
    this.pool.set({ state: 'total' }, pool.totalCount);
    this.pool.set({ state: 'idle' }, pool.idleCount);
    this.pool.set({ state: 'waiting' }, pool.waitingCount);
    if (typeof pool.options.max === 'number') this.poolMax.set(pool.options.max);
  }

  private async collect(part: CollectPart, read: () => Promise<() => void>, clear: () => void): Promise<void> {
    try {
      const apply = await withTimeout(read(), COLLECT_TIMEOUT_MS);
      apply();
    } catch (error) {
      clear();
      this.collectErrors.inc({ part });
      console.warn(JSON.stringify({ event: 'metrics.collect_failed', part, error: errorName(error) }));
    }
  }

  /** One grouped query over the job states that matter (the claim index covers `status`). */
  private async readJobs(): Promise<() => void> {
    const rows = await this.db.orm.select({
      kind: job.kind,
      status: job.status,
      count: sql<number>`count(*)::int`,
      oldestDue: sql<number | null>`extract(epoch from now() - min(${job.runAfter}) filter (where ${job.runAfter} <= now()))::float8`,
      lastFinished: sql<number | null>`extract(epoch from max(${job.finishedAt}))::float8`,
    }).from(job).where(inArray(job.status, [...JOB_STATES])).groupBy(job.kind, job.status);
    const known = new Set(this.runner.kinds());
    const kindOf = (kind: string) => (known.has(kind) ? kind : 'other');
    const counts = new Map<string, number>();
    const oldest = new Map<string, number>();
    const lastFailure = new Map<string, number>();
    for (const kind of known) {
      for (const status of JOB_STATES) counts.set(`${kind}\n${status}`, 0);
      oldest.set(kind, 0);
      lastFailure.set(kind, 0);
    }
    for (const row of rows) {
      const kind = kindOf(row.kind);
      const key = `${kind}\n${row.status}`;
      counts.set(key, (counts.get(key) ?? 0) + Number(row.count));
      if (row.status === 'queued') oldest.set(kind, Math.max(oldest.get(kind) ?? 0, Math.max(0, Number(row.oldestDue ?? 0))));
      if (row.status === 'failed') lastFailure.set(kind, Math.max(lastFailure.get(kind) ?? 0, Number(row.lastFinished ?? 0)));
    }
    return () => {
      this.jobs.reset();
      this.jobOldestQueued.reset();
      this.jobLastFailure.reset();
      for (const [key, value] of counts) {
        const [kind, status] = key.split('\n') as [string, string];
        this.jobs.set({ kind, status }, value);
      }
      for (const [kind, value] of oldest) this.jobOldestQueued.set({ kind }, value);
      for (const [kind, value] of lastFailure) this.jobLastFailure.set({ kind }, value);
    };
  }

  /**
   * Scheduled runs from ops_backup_run (the backup runner, apps/api/src/backup-cli.ts), and the newest backup made from
   * the Backup page: an export_run of kind backup that no scheduled run wrote.
   */
  private async readBackups(): Promise<() => void> {
    const orm = this.db.orm;
    const [last, success, page] = await Promise.all([
      orm.select({ startedAt: opsBackupRun.startedAt, status: opsBackupRun.status }).from(opsBackupRun)
        .orderBy(desc(opsBackupRun.startedAt), desc(opsBackupRun.id)).limit(1),
      orm.select({ at: sql<number | null>`extract(epoch from max(coalesce(${opsBackupRun.finishedAt}, ${opsBackupRun.startedAt})))::float8` })
        .from(opsBackupRun).where(eq(opsBackupRun.status, 'succeeded')),
      orm.select({ at: sql<number | null>`extract(epoch from max(${exportRun.createdAt}))::float8` }).from(exportRun).where(and(
        eq(exportRun.kind, 'backup'),
        notExists(orm.select({ one: sql`1` }).from(opsBackupRun).where(eq(opsBackupRun.exportRunId, exportRun.id))),
      )),
    ]);
    const run = last[0];
    return () => {
      this.backupLastSuccess.set(Number(success[0]?.at ?? 0));
      this.backupLastRun.set(run ? run.startedAt.getTime() / 1000 : 0);
      for (const status of BACKUP_STATES) this.backupLastRunStatus.set({ status }, run?.status === status ? 1 : 0);
      this.backupPageLast.set(Number(page[0]?.at ?? 0));
    };
  }

  /** The same figure GET /health/disk compares with POII_DISK_ALERT_PERCENT. */
  private async readDisk(): Promise<() => void> {
    const used = diskUsedPercent(await statfs(resolve(this.settings.storageLocalDir)));
    if (used === null) throw Object.assign(new Error('no blocks'), { code: 'no_blocks' });
    return () => this.diskUsed.set(used / 100);
  }

  /** This month's ledger per provider (amounts only) against the monthly cap in force (ADR-0015 §11). */
  private async readAi(): Promise<() => void> {
    const month = currentMonth(new Date());
    const totals = await Promise.all(aiProviderNames.map(provider => monthTotals(this.db.orm, provider, month)));
    const caps = await Promise.all(aiProviderNames.map(provider => installMonthlyCapMicro(this.db.orm, this.settings, provider)));
    return () => {
      aiProviderNames.forEach((provider, index) => {
        const total = totals[index]!;
        this.aiSpent.set({ provider }, microToUsd(total.spentMicro));
        this.aiReserved.set({ provider }, microToUsd(total.reservedMicro));
        this.aiCap.set({ provider }, microToUsd(caps[index]!));
      });
    };
  }
}
