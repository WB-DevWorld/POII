import { Inject, Injectable } from '@nestjs/common';
import { ORGANISE_RUN_JOB_KIND, type JobView, type ListJobsQuery } from '@poii/contracts';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { can, requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { iso } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { job } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import type { JobRow } from '../../jobs/job-runner.js';
import { endRunApproval } from '../ai/organise-run.service.js';
import { RESTORE_BACKUP } from '../backup/job-kinds.js';

/**
 * The payload key under which a restore job keeps the workspace it replaced. Written only by moveRestoreJob, and read
 * (JobsService.get) only for a job of the restore kind, so no other job's payload can widen where it is readable.
 */
const REPLACED_WORKSPACE = 'replacedWorkspaceId';

/**
 * A restore replaces the workspace that asked for it (modules/backup). Its job moves to the restored workspace and its
 * owner inside the restore's own transaction, so the move commits together with the restore: no request sees the restored
 * workspace without its restore job. The job keeps the workspace it replaced (JobsService.get). Call it after the
 * transaction's last progress report, since the job's other writers (progress, the lease heartbeat) wait on this row until
 * the commit; and before the replaced workspace's rows are deleted, so a cancel asked for at that moment either goes
 * first or waits for the commit, and never deadlocks with the restore.
 */
export async function moveRestoreJob(tx: Exec, jobId: string, replaced: string, restored: string, ownerActorId: string | null): Promise<void> {
  await tx.update(job).set({
    workspaceId: restored,
    ...(ownerActorId ? { createdByActorId: ownerActorId } : {}),
    payload: sql`${job.payload} || jsonb_build_object(${REPLACED_WORKSPACE}::text, ${replaced}::text)`,
    updatedAt: new Date(),
  }).where(and(eq(job.id, jobId), eq(job.workspaceId, replaced)));
}

export function toJobView(row: JobRow): JobView {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    progress: row.progress as JobView['progress'],
    result: row.result ?? null,
    error: (row.error as JobView['error']) ?? null,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    cancelRequested: row.cancelRequested,
    createdByActorId: row.createdByActorId,
    createdAt: iso(row.createdAt),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    updatedAt: iso(row.updatedAt),
  };
}

/** ADR-0017: people see their own jobs; `oversee_work` (the owner, ADR-0016) sees and cancels every job of the workspace. */
@Injectable()
export class JobsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  private visible(ctx: RequestContext) {
    return can(ctx.actor, 'oversee_work') ? undefined : eq(job.createdByActorId, ctx.actor.id);
  }

  /**
   * A job of this workspace; or the restore job that replaced this workspace, so that a request whose membership was
   * checked just before the restore committed still reads the job it is waiting on just after. Only such a request can
   * name a replaced workspace: the workspace is gone once the restore commits, so no identity resolves to it afterwards.
   */
  async get(ctx: RequestContext, id: string): Promise<JobView> {
    requireCapability(ctx.actor, 'read');
    const here = or(
      eq(job.workspaceId, ctx.workspace.id),
      and(eq(job.kind, RESTORE_BACKUP), sql`${job.payload} ->> ${REPLACED_WORKSPACE}::text = ${ctx.workspace.id}::text`),
    );
    const row = (await this.db.orm.select().from(job).where(and(eq(job.id, id), here, this.visible(ctx))))[0];
    if (!row) throw notFound('Job');
    return toJobView(row);
  }

  async list(ctx: RequestContext, query: z.output<typeof ListJobsQuery>): Promise<JobView[]> {
    requireCapability(ctx.actor, 'read');
    const rows = await this.db.orm.select().from(job).where(and(
      eq(job.workspaceId, ctx.workspace.id), this.visible(ctx),
      query.kind ? eq(job.kind, query.kind) : undefined, query.status ? eq(job.status, query.status) : undefined,
    )).orderBy(desc(job.createdAt), desc(job.id)).limit(query.limit);
    return rows.map(toJobView);
  }

  /**
   * A queued job is cancelled at once; a running one is asked to stop and stops between steps. A cancelled job carries no
   * `error`: a queued job waiting for its retry still holds the failure of its last attempt, which is not why it stopped.
   */
  async cancel(ctx: RequestContext, id: string): Promise<JobView> {
    requireCapability(ctx.actor, 'propose');
    return this.db.orm.transaction(async tx => {
      const row = (await tx.select().from(job).where(and(eq(job.id, id), eq(job.workspaceId, ctx.workspace.id), this.visible(ctx))).for('update'))[0];
      if (!row) throw notFound('Job');
      if (row.status === 'queued') {
        const after = (await tx.update(job).set({ status: 'cancelled', cancelRequested: true, error: null, finishedAt: new Date(), updatedAt: new Date() })
          .where(eq(job.id, id)).returning())[0]!;
        await audit(tx, ctx, 'job.cancelled', 'job', id, { kind: row.kind });
        // ADR-0021 §9: cancelling an organising run also ends its own approval (`withdrawn`).
        if (row.kind === ORGANISE_RUN_JOB_KIND) await endRunApproval(tx, ctx, id, 'withdrawn');
        return toJobView(after);
      }
      if (row.status === 'running' && !row.cancelRequested) {
        const after = (await tx.update(job).set({ cancelRequested: true, updatedAt: new Date() }).where(eq(job.id, id)).returning())[0]!;
        await audit(tx, ctx, 'job.cancel_requested', 'job', id, { kind: row.kind });
        // The run's next request then finds its approval ended and stops (organise-run.service.ts).
        if (row.kind === ORGANISE_RUN_JOB_KIND) await endRunApproval(tx, ctx, id, 'withdrawn');
        return toJobView(after);
      }
      return toJobView(row);
    });
  }
}
