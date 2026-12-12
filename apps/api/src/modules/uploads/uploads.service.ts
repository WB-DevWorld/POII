// ADR-0017: resumable uploads. A file is sent in parts of `chunkSize` bytes (the last one shorter); each part is
// stored as it arrives, so a dropped connection costs one part. Completing the upload starts a job that puts the
// parts together, checks the size and SHA-256, and stores the whole file once under its hash (`originals/<sha256>`):
// the same bytes sent twice are kept once. Nothing here creates a source; an import or a restore uses the upload.
import { createHash } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { CreateUploadRequest, UploadView } from '@poii/contracts';
import { and, asc, eq, lt } from 'drizzle-orm';
import { can, requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, SETTINGS, STORAGE_PORT } from '../../common/tokens.js';
import { iso, newId, sha256Hex } from '../../common/util.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { upload, uploadPart } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { enqueueJob, JobFailed, jobFailure, JobRunner, type JobRun } from '../../jobs/job-runner.js';
import type { StoragePort } from '../../ports/storage.js';

type UploadRow = typeof upload.$inferSelect;

export const ASSEMBLE_UPLOAD = 'upload.assemble';
export const partKey = (uploadId: string, index: number) => `uploads/${uploadId}/part-${index}`;
export const originalKey = (sha256: string) => `originals/${sha256}`;

/** Expected size of part `index` of an upload. */
export function partSize(row: Pick<UploadRow, 'byteLength' | 'chunkSize' | 'chunkCount'>, index: number): number {
  return index < row.chunkCount - 1 ? row.chunkSize : row.byteLength - row.chunkSize * (row.chunkCount - 1);
}

@Injectable()
export class UploadsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(JobRunner) private readonly runner: JobRunner,
  ) {}

  onModuleInit() {
    this.runner.register(ASSEMBLE_UPLOAD, 'propose', run => this.assemble(run));
  }

  private async view(exec: Exec, row: UploadRow): Promise<UploadView> {
    const parts = await exec.select({ index: uploadPart.index }).from(uploadPart).where(eq(uploadPart.uploadId, row.id)).orderBy(asc(uploadPart.index));
    return {
      id: row.id, fileName: row.fileName, mediaType: row.mediaType, byteLength: row.byteLength, chunkSize: row.chunkSize,
      chunkCount: row.chunkCount, received: parts.map(p => p.index), status: row.status, sha256: row.sha256, jobId: row.jobId,
      error: row.error, createdAt: iso(row.createdAt), completedAt: iso(row.completedAt), expiresAt: iso(row.expiresAt),
    };
  }

  /** The sender's own upload; `oversee_work` (the owner) may see any upload of the workspace (ADR-0016). */
  private async find(exec: Exec, ctx: RequestContext, id: string, lock = false): Promise<UploadRow> {
    const query = exec.select().from(upload).where(and(
      eq(upload.id, id), eq(upload.workspaceId, ctx.workspace.id),
      can(ctx.actor, 'oversee_work') ? undefined : eq(upload.createdByActorId, ctx.actor.id),
    ));
    const row = (await (lock ? query.for('update') : query))[0];
    if (!row) throw notFound('Upload');
    return row;
  }

  async create(ctx: RequestContext, input: CreateUploadRequest): Promise<UploadView> {
    requireCapability(ctx.actor, 'propose');
    const { maxBytes, chunkSize, expireHours } = this.settings.uploads;
    if (input.byteLength > maxBytes) {
      throw badRequest('upload_too_large', `This file is ${input.byteLength} bytes; the most POII accepts is ${maxBytes}`, { maxBytes });
    }
    await this.expireStale(ctx);
    const row = (await this.db.orm.insert(upload).values({
      id: newId(), workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, fileName: input.fileName, mediaType: input.mediaType,
      byteLength: input.byteLength, chunkSize, chunkCount: Math.ceil(input.byteLength / chunkSize), expectedSha256: input.sha256 ?? null,
      expiresAt: new Date(Date.now() + expireHours * 3600_000),
    }).returning())[0]!;
    return this.view(this.db.orm, row);
  }

  async get(ctx: RequestContext, id: string): Promise<UploadView> {
    requireCapability(ctx.actor, 'propose');
    return this.view(this.db.orm, await this.find(this.db.orm, ctx, id));
  }

  /** Stores part `index`. Sending a part again replaces it, so a retry after a dropped connection is safe. */
  async putPart(ctx: RequestContext, id: string, index: number, bytes: Uint8Array): Promise<UploadView> {
    requireCapability(ctx.actor, 'propose');
    const row = await this.find(this.db.orm, ctx, id);
    if (row.status !== 'receiving') throw conflict('upload_not_receiving', `This upload is ${row.status}; it takes no more parts`);
    if (row.expiresAt < new Date()) throw conflict('upload_expired', 'This upload expired; start it again');
    if (!Number.isInteger(index) || index < 0 || index >= row.chunkCount) {
      throw badRequest('part_out_of_range', `Part ${index} is outside 0 to ${row.chunkCount - 1}`);
    }
    const expected = partSize(row, index);
    if (bytes.byteLength !== expected) {
      throw badRequest('part_size_mismatch', `Part ${index} must be ${expected} bytes; ${bytes.byteLength} arrived`, { expected, received: bytes.byteLength });
    }
    await this.storage.put(partKey(id, index), bytes);
    const sha256 = sha256Hex(bytes);
    await this.db.orm.insert(uploadPart).values({ uploadId: id, index, byteLength: bytes.byteLength, sha256 })
      .onConflictDoUpdate({ target: [uploadPart.uploadId, uploadPart.index], set: { byteLength: bytes.byteLength, sha256, receivedAt: new Date() } });
    await this.db.orm.update(upload).set({ updatedAt: new Date() }).where(eq(upload.id, id));
    return this.view(this.db.orm, await this.find(this.db.orm, ctx, id));
  }

  /** Every part received: start putting the file together. Calling it again returns the same upload and job. */
  async complete(ctx: RequestContext, id: string): Promise<UploadView> {
    requireCapability(ctx.actor, 'propose');
    return this.db.orm.transaction(async tx => {
      const row = await this.find(tx, ctx, id, true);
      if (row.status !== 'receiving') return this.view(tx, row);
      const parts = await tx.select({ index: uploadPart.index }).from(uploadPart).where(eq(uploadPart.uploadId, id));
      if (parts.length !== row.chunkCount) {
        const have = new Set(parts.map(p => p.index));
        const missing = Array.from({ length: row.chunkCount }, (_, i) => i).filter(i => !have.has(i));
        throw conflict('upload_incomplete', `${missing.length} of ${row.chunkCount} parts have not arrived yet`, { missing: missing.slice(0, 100) });
      }
      const queued = await enqueueJob(tx, ctx, ASSEMBLE_UPLOAD, { uploadId: id }, { maxAttempts: 3 });
      const after = (await tx.update(upload).set({ status: 'assembling', jobId: queued.id, updatedAt: new Date() }).where(eq(upload.id, id)).returning())[0]!;
      return this.view(tx, after);
    });
  }

  /** Stops an upload and removes its parts. A completed file stays where it is (other uploads may share it). */
  async cancel(ctx: RequestContext, id: string): Promise<UploadView> {
    requireCapability(ctx.actor, 'propose');
    const row = await this.find(this.db.orm, ctx, id);
    if (row.status === 'receiving' || row.status === 'failed') {
      await this.removeParts(row);
      await this.db.orm.update(upload).set({ status: 'cancelled', updatedAt: new Date() }).where(eq(upload.id, id));
    }
    return this.get(ctx, id);
  }

  private async removeParts(row: Pick<UploadRow, 'id' | 'chunkCount'>) {
    for (let i = 0; i < row.chunkCount; i++) await this.storage.delete(partKey(row.id, i)).catch(() => undefined);
    await this.db.orm.delete(uploadPart).where(eq(uploadPart.uploadId, row.id));
  }

  /** Uploads of this workspace still receiving after they expired: their parts go. Bounded per call. */
  private async expireStale(ctx: RequestContext) {
    const stale = await this.db.orm.select().from(upload)
      .where(and(eq(upload.workspaceId, ctx.workspace.id), eq(upload.status, 'receiving'), lt(upload.expiresAt, new Date()))).limit(20);
    for (const row of stale) {
      await this.removeParts(row);
      await this.db.orm.update(upload).set({ status: 'cancelled', error: 'expired before every part arrived', updatedAt: new Date() }).where(eq(upload.id, row.id));
    }
  }

  private async *partsOf(row: UploadRow): AsyncIterable<Uint8Array> {
    for (let i = 0; i < row.chunkCount; i++) {
      const stream = await this.storage.openRead(partKey(row.id, i));
      if (!stream) throw new JobFailed('part_missing', `Part ${i} of the upload is missing from storage`);
      yield* stream;
    }
  }

  /** The `upload.assemble` job: size and SHA-256 first, then the whole file stored once under its hash. */
  private async assemble(run: JobRun): Promise<Record<string, unknown>> {
    const id = String(run.job.payload.uploadId ?? '');
    const row = (await this.db.orm.select().from(upload).where(and(eq(upload.id, id), eq(upload.workspaceId, run.ctx.workspace.id))))[0];
    if (!row) throw new JobFailed('upload_missing', 'The upload no longer exists');
    if (row.status === 'complete') return { uploadId: id, sha256: row.sha256 };
    try {
      const hash = createHash('sha256');
      let total = 0;
      let part = 0;
      for (let i = 0; i < row.chunkCount; i++) {
        const stream = await this.storage.openRead(partKey(id, i));
        if (!stream) throw new JobFailed('part_missing', `Part ${i} of the upload is missing from storage`);
        for await (const chunk of stream) {
          hash.update(chunk);
          total += chunk.byteLength;
        }
        part++;
        if (part % 8 === 0) await run.progress(part, row.chunkCount * 2, 'Checking the parts');
      }
      if (total !== row.byteLength) throw new JobFailed('size_mismatch', `The parts hold ${total} bytes; ${row.byteLength} were announced`);
      const sha256 = hash.digest('hex');
      if (row.expectedSha256 && row.expectedSha256 !== sha256) {
        throw new JobFailed('sha256_mismatch', 'The file that arrived is not the file that was announced (its SHA-256 differs)');
      }
      const key = originalKey(sha256);
      if (!(await this.storage.exists(key))) {
        await run.progress(row.chunkCount, row.chunkCount * 2, 'Storing the file');
        const written = await this.storage.putStream(key, this.partsOf(row));
        if (written.byteLength !== row.byteLength) {
          await this.storage.delete(key);
          throw new JobFailed('size_mismatch', 'The stored file has a different size than its parts');
        }
      }
      await this.db.orm.transaction(async tx => {
        await tx.update(upload).set({ status: 'complete', sha256, storageKey: key, completedAt: new Date(), updatedAt: new Date(), error: null })
          .where(eq(upload.id, id));
        await audit(tx, run.ctx, 'upload.completed', 'upload', id, { sha256, byteLength: row.byteLength, chunkCount: row.chunkCount });
      });
      await this.removeParts(row);
      await run.progress(row.chunkCount * 2, row.chunkCount * 2, 'Done');
      return { uploadId: id, sha256, byteLength: row.byteLength };
    } catch (error) {
      // A failure no retry can fix, or the last attempt: the upload says so, so the sender can start again. In the job's
      // words: an unexpected error by its class and code only, never its message (jobFailure).
      if (error instanceof JobFailed || run.job.attempts >= run.job.maxAttempts) {
        await this.db.orm.update(upload).set({ status: 'failed', error: jobFailure(error).message, updatedAt: new Date() }).where(eq(upload.id, id));
      }
      throw error;
    }
  }
}
