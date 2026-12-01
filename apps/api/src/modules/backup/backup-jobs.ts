// Backups and restores as background jobs (ADR-0017, ADR-0015 §8 "Backups at any size"). `POST /v1/backups` starts
// `backup.create`, which writes a poii.backup v2 file to the storage port; `POST /v1/restore { uploadId }` starts
// `backup.restore`, which restores a completed resumable upload (v2, or a v1 document). Both run as the person who
// asked, whose capability is checked again when the job runs: a backup needs `confirm`, a restore `delete`.
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { JobView } from '@poii/contracts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { requireCapability } from '../../authorization/authorization.js';
import { AppError, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, STORAGE_PORT } from '../../common/tokens.js';
import type { Db } from '../../db/client.js';
import { job, upload } from '../../db/schema/index.js';
import { enqueueJob, JobCancelled, JobFailed, JobRunner, type JobRun } from '../../jobs/job-runner.js';
import type { StoragePort } from '../../ports/storage.js';
import { toJobView } from '../jobs/jobs.service.js';
import { backfillPassages } from '../sources/passages.js';
import { BackupService } from './backup.service.js';
import { BackupCancelled } from './stream-backup.js';
import { BackupFormatError } from './stream-format.js';

export const CREATE_BACKUP = 'backup.create';
export const RESTORE_BACKUP = 'backup.restore';

/** Failures no retry can fix become JobFailed with their own code; a cancelled run becomes JobCancelled. */
function settle(error: unknown): never {
  if (error instanceof BackupCancelled) throw new JobCancelled();
  if (error instanceof BackupFormatError) throw new JobFailed(error.code, error.message);
  if (error instanceof AppError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
    throw new JobFailed(error.code, error.message);
  }
  throw error;
}

@Injectable()
export class BackupJobs implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(JobRunner) private readonly runner: JobRunner,
    @Inject(BackupService) private readonly backups: BackupService,
  ) {}

  onModuleInit() {
    this.runner.register(CREATE_BACKUP, 'confirm', run => this.create(run));
    this.runner.register(RESTORE_BACKUP, 'delete', run => this.restore(run));
  }

  /** The workspace's unfinished job of this kind (and payload), if any: asking twice starts one job. */
  private async unfinished(ctx: RequestContext, kind: string, uploadId?: string) {
    return (await this.db.orm.select().from(job).where(and(
      eq(job.workspaceId, ctx.workspace.id), eq(job.kind, kind), inArray(job.status, ['queued', 'running']),
      uploadId ? sql`${job.payload} ->> 'uploadId' = ${uploadId}` : undefined,
    )).orderBy(desc(job.createdAt)).limit(1))[0];
  }

  /** 202: the `backup.create` job (an unfinished one of this workspace is returned instead of a second). */
  async startBackup(ctx: RequestContext): Promise<JobView> {
    requireCapability(ctx.actor, 'confirm');
    const running = await this.unfinished(ctx, CREATE_BACKUP);
    if (running) return toJobView(running);
    return toJobView(await enqueueJob(this.db.orm, ctx, CREATE_BACKUP, {}, { maxAttempts: 3 }));
  }

  /** 202: the `backup.restore` job for a completed upload of a backup file. */
  async startRestore(ctx: RequestContext, uploadId: string): Promise<JobView> {
    requireCapability(ctx.actor, 'delete');
    const row = (await this.db.orm.select().from(upload).where(and(eq(upload.id, uploadId), eq(upload.workspaceId, ctx.workspace.id))))[0];
    if (!row) throw notFound('Upload');
    if (row.status !== 'complete' || !row.storageKey) {
      throw conflict('upload_not_complete', `This upload is ${row.status}; restore starts once the whole file has arrived and been checked`);
    }
    const running = await this.unfinished(ctx, RESTORE_BACKUP, uploadId);
    if (running) return toJobView(running);
    return toJobView(await enqueueJob(this.db.orm, ctx, RESTORE_BACKUP, { uploadId }, { maxAttempts: 2 }));
  }

  private async create(run: JobRun): Promise<Record<string, unknown>> {
    try {
      const r = await this.backups.createStream(run.ctx, { via: 'job', jobId: run.job.id, progress: run.progress, cancelled: run.cancelled });
      return { backupId: r.backupId, fileName: r.fileName, byteLength: r.byteLength, sha256: r.sha256, contentSha256: r.contentSha256, counts: r.counts };
    } catch (error) {
      settle(error);
    }
  }

  private async restore(run: JobRun): Promise<Record<string, unknown>> {
    const uploadId = String(run.job.payload.uploadId ?? '');
    const row = (await this.db.orm.select().from(upload).where(and(eq(upload.id, uploadId), eq(upload.workspaceId, run.ctx.workspace.id))))[0];
    if (!row || row.status !== 'complete' || !row.storageKey) throw new JobFailed('upload_missing', 'The uploaded backup file is no longer there; upload it again');
    const key = row.storageKey;
    const open = async () => {
      const stream = await this.storage.openRead(key);
      if (!stream) throw new JobFailed('upload_missing', 'The uploaded backup file is no longer there; upload it again');
      return stream;
    };
    let result;
    try {
      result = await this.backups.restoreFile(run.ctx, open, {
        byteLength: row.byteLength, jobId: run.job.id, progress: run.progress, cancelled: run.cancelled, onCancel: () => new BackupCancelled(),
      });
    } catch (error) {
      settle(error);
    }
    // The asking person's bootstrap workspace was replaced: the job moves to the restored workspace and its owner, so
    // the page that started it can still see how it ended.
    if (!result.alreadyRestored && result.workspaceId !== run.ctx.workspace.id) {
      await this.db.orm.update(job).set({
        workspaceId: result.workspaceId, ...(result.ownerActorId ? { createdByActorId: result.ownerActorId } : {}), updatedAt: new Date(),
      }).where(eq(job.id, run.job.id));
    }
    // ADR-0015 §8: passages, normalised hashes and identifiers are not in a backup. They are rebuilt here, after the
    // restore has committed, one revision at a time, so the restored workspace is searchable and recognisable when the
    // job ends. Should this stop early, the indexer at the next start finishes it.
    if (!result.alreadyRestored) {
      await run.progress(0, 1, 'Indexing the restored texts for search');
      const indexed = await backfillPassages(this.db.orm, { shouldStop: () => false });
      await run.progress(1, 1, `Indexed ${indexed.revisions} texts for search`);
    }
    const { ownerActorId: _owner, ...view } = result;
    return view;
  }
}
