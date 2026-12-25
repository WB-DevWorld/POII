// ADR-0017: background jobs on PostgreSQL. No new service: jobs are rows, claimed with FOR UPDATE SKIP LOCKED,
// held under a lease that a heartbeat renews, retried with backoff, and handed back when the API stops. A job runs
// as the actor who asked for it; its handler checks that actor's capabilities again, as a request would.
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { requireCapability, type Capability } from '../authorization/authorization.js';
import { backgroundFailed, unexpectedFailure, type BackgroundFailure } from '../common/background-failure.js';
import { AppError } from '../common/errors.js';
import { withMembership } from '../common/membership.js';
import type { RequestContext } from '../common/request-context.js';
import { DB, SETTINGS } from '../common/tokens.js';
import { newId } from '../common/util.js';
import type { Settings } from '../config.js';
import type { Db } from '../db/client.js';
import { longDatabaseWork } from '../db/long-work.js';
import { actor, job, workspace } from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import { ErrorReporter } from '../error-tracking/reporter.js';

export type JobRow = typeof job.$inferSelect;

/** What a handler can do while it runs. */
export interface JobRun {
  job: JobRow;
  /** The asking actor in its workspace, as a request context. */
  ctx: RequestContext;
  /** Records progress (`done` of `total`, and a plain message); renews the lease too. */
  progress(done: number, total: number | null, message?: string): Promise<void>;
  /** True once someone asked to cancel. A handler checks between steps and stops cleanly (throw JobCancelled). */
  cancelled(): Promise<boolean>;
}

export type JobHandler = (run: JobRun) => Promise<Record<string, unknown>>;

/** Thrown by a handler that stopped because the job was cancelled. Never retried. */
export class JobCancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

/** A failure that a retry cannot fix (bad input, a missing upload). Never retried. */
export class JobFailed extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const OWN_CODE = /^[A-Za-z0-9_]{1,64}$/;

/**
 * A job's `error`, as its row stores it and `GET /v1/jobs/:id` returns it; an upload's and an import's own error reuse
 * its message. A failure POII raises on purpose for people keeps its code and wording: JobFailed, AppError (a refusal or
 * a validation code) and JobCancelled. Anything else is unexpected and says only its class and code (unexpectedFailure):
 * its message can hold a query and its parameters (a failed passage or source insert holds source text), a file path or
 * a piece of the data being read. Its code is the error's own when it has one of a plain shape, otherwise `job_error`.
 */
export function jobFailure(error: unknown): { code: string; message: string } {
  if (error instanceof JobFailed || error instanceof AppError) return { code: error.code, message: error.message };
  if (error instanceof JobCancelled) return { code: 'cancelled', message: error.message };
  const own = (error as { code?: unknown } | null | undefined)?.code;
  return { code: typeof own === 'string' && OWN_CODE.test(own) ? own : 'job_error', message: unexpectedFailure(error) };
}

const LEASE_SECONDS = 60;
const HEARTBEAT_MS = 20_000;

/** Seconds to wait before attempt `n + 1` after `n` failed attempts: 5, 10, 20 … capped at 10 minutes. */
export const backoffSeconds = (attempts: number) => Math.min(600, 5 * 2 ** Math.max(0, attempts - 1));

/** Adds a job. Pass the caller's transaction so the job exists only if the rest of the change does. */
export async function enqueueJob(
  exec: Exec,
  ctx: RequestContext,
  kind: string,
  payload: Record<string, unknown>,
  options: { maxAttempts?: number } = {},
): Promise<JobRow> {
  const row = (await exec.insert(job).values({
    id: newId(), workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, kind, payload, maxAttempts: options.maxAttempts ?? 3,
  }).returning())[0]!;
  return row;
}

@Injectable()
export class JobRunner implements OnModuleDestroy {
  private readonly handlers = new Map<string, { handler: JobHandler; capability: Capability }>();
  private readonly owner = `runner-${randomUUID()}`;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private current: string | null = null;
  private stopping = false;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Optional() @Inject(ErrorReporter) private readonly reporter?: ErrorReporter,
  ) {}

  /** Each kind of job has one handler and the capability its actor must still hold when it runs. */
  register(kind: string, capability: Capability, handler: JobHandler): void {
    if (this.handlers.has(kind)) throw new Error(`A handler for job kind ${kind} is already registered`);
    this.handlers.set(kind, { handler, capability });
  }

  /** The kinds that have a handler: a fixed set from the code, which the metrics use as labels (ADR-0015 §8). */
  kinds(): string[] {
    return [...this.handlers.keys()].sort();
  }

  /**
   * Starts polling. Called by main.ts (and by tests that want a runner); command-line tools never start one.
   * A tick never rejects: a failure (the database out of reach for a moment, above all) is logged and reported, and the
   * next tick tries again. A job claimed before the failure keeps its lease and is taken over once the lease lapses.
   */
  start(): void {
    if (this.timer || this.stopping) return;
    const tick = () => {
      if (this.stopping || this.running) return;
      this.running = this.drain()
        .catch((error: unknown) => this.failed(error, { event: 'job.runner.tick_failed', kind: 'job.runner', code: 'tick_failed' }))
        .finally(() => (this.running = null));
    };
    this.timer = setInterval(tick, this.settings.jobs.pollMs);
    this.timer.unref();
    tick();
  }

  /** Runs every job that is due now, one after another, then returns. */
  async drain(): Promise<void> {
    while (!this.stopping && (await this.runOnce())) {
      // keep going while there is work
    }
  }

  /** Claims and runs one due job. False when there was nothing to do. */
  runOnce(): Promise<boolean> {
    // A job may keep the database busy as long as it needs: the request limits are not for it (db/long-work.ts).
    return longDatabaseWork(async () => {
      const claimed = await this.claim();
      if (!claimed) return false;
      await this.execute(claimed);
      return true;
    });
  }

  private async claim(): Promise<JobRow | null> {
    const kinds = [...this.handlers.keys()];
    if (!kinds.length) return null;
    const result = await this.db.orm.execute(sql`
      UPDATE job SET status = 'running', lease_owner = ${this.owner},
        lease_until = now() + make_interval(secs => ${LEASE_SECONDS}), attempts = attempts + 1,
        started_at = coalesce(started_at, now()), updated_at = now()
      WHERE id = (
        SELECT id FROM job
        WHERE kind IN (${sql.join(kinds.map(k => sql`${k}`), sql`, `)})
          AND ((status = 'queued' AND run_after <= now()) OR (status = 'running' AND lease_until < now()))
        ORDER BY run_after, created_at
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING id`);
    const id = (result.rows[0] as { id?: string } | undefined)?.id;
    if (!id) return null;
    return (await this.db.orm.select().from(job).where(eq(job.id, id)))[0] ?? null;
  }

  private async contextFor(row: JobRow): Promise<RequestContext> {
    const who = (await this.db.orm.select().from(actor).where(eq(actor.id, row.createdByActorId)))[0];
    const where = (await this.db.orm.select().from(workspace).where(eq(workspace.id, row.workspaceId)))[0];
    if (!who || !where || who.workspaceId !== where.id) throw new JobFailed('actor_gone', 'The person or token that asked for this job no longer exists');
    if (who.revokedAt) throw new JobFailed('actor_revoked', 'The access that asked for this job was revoked');
    // ADR-0016: a person's membership is checked again, as on every request; a removed person's jobs stop.
    const acting = await withMembership(this.db.orm, who, where.id).catch((error: unknown) => {
      if (error instanceof AppError) throw new JobFailed(error.code, 'The person who asked for this job is no longer a member of this workspace');
      throw error;
    });
    return { actor: acting, workspace: { id: where.id, name: where.name }, requestId: `job-${row.id}` };
  }

  private async execute(row: JobRow): Promise<void> {
    this.current = row.id;
    const heartbeat = setInterval(() => void this.renew(row), HEARTBEAT_MS);
    heartbeat.unref();
    try {
      const entry = this.handlers.get(row.kind);
      if (!entry) throw new JobFailed('unknown_kind', `No handler for job kind ${row.kind}`);
      const ctx = await this.contextFor(row);
      requireCapability(ctx.actor, entry.capability);
      if (await this.cancelRequested(row.id)) throw new JobCancelled();
      const result = await entry.handler({
        job: row,
        ctx,
        progress: async (done, total, message) => {
          await this.db.orm.update(job).set({
            progress: { done, total, ...(message ? { message } : {}) },
            leaseUntil: sql`now() + make_interval(secs => ${LEASE_SECONDS})`, updatedAt: new Date(),
          }).where(and(eq(job.id, row.id), eq(job.leaseOwner, this.owner)));
        },
        cancelled: () => this.cancelRequested(row.id),
      });
      // An earlier attempt's failure (kept while the job waited for its retry) no longer describes it.
      await this.finish(row.id, { status: 'succeeded', result, error: null });
      console.info(JSON.stringify({ event: 'job.succeeded', jobId: row.id, kind: row.kind, attempts: row.attempts }));
    } catch (error) {
      await this.fail(row, error);
    } finally {
      clearInterval(heartbeat);
      this.current = null;
    }
  }

  /** The heartbeat. Never rejects: a failed renewal is reported, and the next one (or a progress update) tries again. */
  private async renew(row: JobRow): Promise<void> {
    try {
      await this.db.orm.update(job).set({ leaseUntil: sql`now() + make_interval(secs => ${LEASE_SECONDS})` })
        .where(and(eq(job.id, row.id), eq(job.leaseOwner, this.owner)));
    } catch (error) {
      const kind = this.handlers.has(row.kind) ? row.kind : 'other';
      this.failed(error, { event: 'job.lease.renew_failed', kind, code: 'lease_renew_failed', fields: { jobId: row.id, kind } });
    }
  }

  /** Logs and reports a failure outside a job's own run (never its message), through error tracking. Never throws. */
  private failed(error: unknown, failure: BackgroundFailure): void {
    backgroundFailed(error, failure, this.reporter);
  }

  private async cancelRequested(id: string): Promise<boolean> {
    return (await this.db.orm.select({ c: job.cancelRequested }).from(job).where(eq(job.id, id)))[0]?.c ?? false;
  }

  private async finish(id: string, patch: Partial<typeof job.$inferInsert>): Promise<void> {
    await this.db.orm.update(job).set({ ...patch, finishedAt: new Date(), updatedAt: new Date(), leaseOwner: null, leaseUntil: null })
      .where(and(eq(job.id, id), eq(job.leaseOwner, this.owner)));
  }

  private async fail(row: JobRow, error: unknown): Promise<void> {
    if (error instanceof JobCancelled) {
      // Stopped because someone asked, not because of an earlier attempt's failure: that failure is not shown with it.
      await this.finish(row.id, { status: 'cancelled', error: null });
      console.info(JSON.stringify({ event: 'job.cancelled', jobId: row.id, kind: row.kind }));
      return;
    }
    const { code, message } = jobFailure(error);
    const final = error instanceof JobFailed || (error as { status?: number }).status === 403 || row.attempts >= row.maxAttempts;
    console.warn(JSON.stringify({ event: final ? 'job.failed' : 'job.retry', jobId: row.id, kind: row.kind, attempts: row.attempts, code }));
    if (final) {
      // ADR-0015 §8 error tracking: only an unexpected failure is reported (kind and code; never the message or payload).
      // A JobFailed (bad input, a missing upload, a damaged backup …) or a 4xx AppError is a refusal, not a bug.
      if (!(error instanceof JobFailed) && !(error instanceof AppError && error.status < 500)) {
        this.reporter?.captureJob(error, { kind: this.handlers.has(row.kind) ? row.kind : 'other', code });
      }
      await this.finish(row.id, { status: 'failed', error: { code, message } });
      return;
    }
    await this.db.orm.update(job).set({
      status: 'queued', error: { code, message }, leaseOwner: null, leaseUntil: null, updatedAt: new Date(),
      runAfter: sql`now() + make_interval(secs => ${backoffSeconds(row.attempts)})`,
    }).where(and(eq(job.id, row.id), eq(job.leaseOwner, this.owner)));
  }

  /** Stops polling. A job still running after a short wait is handed back (queued again, same attempt count). */
  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    const running = this.running;
    if (running) await Promise.race([running, new Promise(resolve => setTimeout(resolve, 5_000))]);
    const current = this.current;
    if (current) {
      try {
        await this.db.orm.update(job).set({
          status: 'queued', leaseOwner: null, leaseUntil: null, attempts: sql`greatest(${job.attempts} - 1, 0)`, updatedAt: new Date(),
        }).where(and(eq(job.id, current), eq(job.leaseOwner, this.owner)));
      } catch (error) {
        // Not handed back: the job keeps its lease, and a runner takes it over once the lease lapses.
        this.failed(error, { event: 'job.lease.release_failed', kind: 'job.runner', code: 'lease_release_failed', fields: { jobId: current } });
      }
    }
  }
}
