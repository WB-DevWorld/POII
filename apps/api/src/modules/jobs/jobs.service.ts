import { Inject, Injectable } from '@nestjs/common';
import type { JobView, ListJobsQuery } from '@poii/contracts';
import { and, desc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { can, requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { iso } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { job } from '../../db/schema/index.js';
import type { JobRow } from '../../jobs/job-runner.js';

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

  async get(ctx: RequestContext, id: string): Promise<JobView> {
    requireCapability(ctx.actor, 'read');
    const row = (await this.db.orm.select().from(job).where(and(eq(job.id, id), eq(job.workspaceId, ctx.workspace.id), this.visible(ctx))))[0];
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

  /** A queued job is cancelled at once; a running one is asked to stop and stops between steps. */
  async cancel(ctx: RequestContext, id: string): Promise<JobView> {
    requireCapability(ctx.actor, 'propose');
    return this.db.orm.transaction(async tx => {
      const row = (await tx.select().from(job).where(and(eq(job.id, id), eq(job.workspaceId, ctx.workspace.id), this.visible(ctx))).for('update'))[0];
      if (!row) throw notFound('Job');
      if (row.status === 'queued') {
        const after = (await tx.update(job).set({ status: 'cancelled', cancelRequested: true, finishedAt: new Date(), updatedAt: new Date() })
          .where(eq(job.id, id)).returning())[0]!;
        await audit(tx, ctx, 'job.cancelled', 'job', id, { kind: row.kind });
        return toJobView(after);
      }
      if (row.status === 'running' && !row.cancelRequested) {
        const after = (await tx.update(job).set({ cancelRequested: true, updatedAt: new Date() }).where(eq(job.id, id)).returning())[0]!;
        await audit(tx, ctx, 'job.cancel_requested', 'job', id, { kind: row.kind });
        return toJobView(after);
      }
      return toJobView(row);
    });
  }
}
