// ADR-0025 §5 and §11 PR 8, "Read again": a file's original, kept unchanged, read again with the extractor that reads
// its kind now. On one file by someone who may add a revision (`source.read_again`), or on every file of the workspace,
// started by the owner (`source.read_all_again`); both are jobs (ADR-0017) on the PostgreSQL queue, never part of a
// request, and nothing is ever read again by itself (open question 9: not on a deploy, not when an extractor changes).
//
// For one file:
// 1. The revision read is the source's current one, and it must be a file (a held original and a read state).
// 2. The original is read whole from storage first: its size and SHA-256 must be the ones the revision recorded
//    (ADR-0025 §5: the original never changes). A mismatch, or bytes gone, stops the job (`original_changed`,
//    `original_missing`) and is recorded as a `source.read_again` audit event; nothing is read or stored.
// 3. The kind, from the first bytes, as when the file was brought in (file-reading/recognise.ts), and the extractor the
//    registry names for it now (file-reading/registry.ts). A kind with one is read in the reading child
//    (file-reading/run-child.ts, `readInChild`), fed from the stored original with its SHA-256 checked again on the
//    way; the API process never parses the file. A kind without one is not read, its reason given by `poii.file-kind`.
// 4. SourcesService.storeReadAgain compares the reading with the revision and stores what it says, with its audit event,
//    in one transaction: `unchanged`, `revision_added` (evidence re-anchored), `not_stored` or `source_changed`.
//
// A failure of the file is its state, compared like any other reading (and never takes a revision's text away); only
// POII's own failure (the reading child could not start, the database out of reach) is retried by the job's rules. The
// run over every file takes the files one after another, each stored in its own transaction, so a retry or a second run
// finds the files already read `unchanged`. Logs, job errors and audit events carry ids, codes, sizes, hashes and
// versions, never a file's name, its text or a parser's message (ADR-0025 §7).
import { createHash } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  type FileJobAccepted, type FileReadAgain, type FilesReadAgain, MAX_READ_AGAIN_LISTED, READ_AGAIN_JOB, READ_ALL_AGAIN_JOB,
} from '@poii/contracts';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, conflict } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, SETTINGS, STORAGE_PORT } from '../../common/tokens.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { job, source, sourceRevision } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { notRead, type Extraction, type ExtractorInfo } from '../../file-reading/extractor.js';
import { HEAD_BYTES, recogniseFile } from '../../file-reading/recognise.js';
import { readInChild } from '../../file-reading/run-child.js';
import { enqueueJob, JobCancelled, JobFailed, JobRunner, type JobRun } from '../../jobs/job-runner.js';
import type { StoragePort } from '../../ports/storage.js';
import { extractorFor, FILE_KIND_RECOGNITION } from './files.service.js';
import { findSource } from './sources.repository.js';
import { SourcesService } from './sources.service.js';

/** A source's current revision, as reading it again needs it. */
interface CurrentFile {
  sourceId: string;
  revisionId: string;
  storageKey: string;
  sha256: string;
  byteLength: number;
  fileName: string;
}

/** The current revision of a source when it is a file (a held original and a read state), or null. */
async function currentFile(exec: Exec, workspaceId: string, sourceId: string): Promise<CurrentFile | null> {
  const row = (await exec.select({
    kind: source.kind, revisionId: sourceRevision.id, storageKey: sourceRevision.storageKey, sha256: sourceRevision.originalSha256,
    byteLength: sourceRevision.originalByteLength, readState: sourceRevision.readState, fileName: sourceRevision.originalFileName,
  }).from(sourceRevision).innerJoin(source, eq(source.id, sourceRevision.sourceId))
    .where(and(eq(source.id, sourceId), eq(source.workspaceId, workspaceId)))
    .orderBy(desc(sourceRevision.revisionNo)).limit(1))[0];
  if (!row || row.kind === 'chat' || row.readState === null || !row.storageKey || !row.sha256 || !row.byteLength) return null;
  return { sourceId, revisionId: row.revisionId, storageKey: row.storageKey, sha256: row.sha256, byteLength: row.byteLength, fileName: row.fileName ?? '' };
}

/** How much of the original went to the reading child, and whether its stream ended or was missing. */
interface Streamed {
  bytes: number;
  ended: boolean;
  missing: boolean;
}

/** The original's bytes in storage are not the ones its revision recorded, or are gone: the job stops (ADR-0025 §5). */
class OriginalProblem extends Error {
  constructor(readonly code: 'original_changed' | 'original_missing') {
    super(code === 'original_changed'
      ? 'The stored original is not the file that was kept (its size or SHA-256 differs); nothing was read again'
      : 'The original is missing from storage; nothing was read again');
  }
}

@Injectable()
export class ReadAgainService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(JobRunner) private readonly runner: JobRunner,
    @Inject(SourcesService) private readonly sources: SourcesService,
  ) {}

  onModuleInit() {
    this.runner.register(READ_AGAIN_JOB, 'propose', run => this.runOne(run));
    // The owner's run reads everyone's files and may add a revision to any of them: `oversee_work`, as acting on everyone's
    // jobs and uploads is; each revision it stores needs `propose` too (SourcesService.storeReadAgain).
    this.runner.register(READ_ALL_AGAIN_JOB, 'oversee_work', run => this.runAll(run));
  }

  /** `POST /v1/sources/:id/read-again`: 202 with the job that reads this file's original again. */
  async readOne(ctx: RequestContext, sourceId: string): Promise<FileJobAccepted> {
    requireCapability(ctx.actor, 'propose');
    const src = await findSource(this.db.orm, ctx.workspace.id, sourceId);
    if (src.kind === 'chat') throw conflict('source_is_chat', 'This source is an Ask POII chat; only Ask POII adds text to it');
    const file = await currentFile(this.db.orm, ctx.workspace.id, src.id);
    if (!file) throw conflict('source_not_a_file', 'This source is not a file: only the original of a file is read again');
    const started = await enqueueJob(this.db.orm, ctx, READ_AGAIN_JOB, { sourceId: src.id, revisionId: file.revisionId }, { maxAttempts: 3 });
    return { jobId: started.id };
  }

  /**
   * `POST /v1/sources/read-again`: 202 with the owner's run over every file of the workspace. Asking again while a run
   * waits or runs returns that run.
   */
  async readAll(ctx: RequestContext): Promise<FileJobAccepted> {
    requireCapability(ctx.actor, 'oversee_work');
    requireCapability(ctx.actor, 'propose');
    return this.db.orm.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.read-all-again:${ctx.workspace.id}`}))`);
      const waiting = (await tx.select({ id: job.id }).from(job).where(and(
        eq(job.workspaceId, ctx.workspace.id), eq(job.kind, READ_ALL_AGAIN_JOB), inArray(job.status, ['queued', 'running']),
      )).limit(1))[0];
      if (waiting) return { jobId: waiting.id };
      const started = await enqueueJob(tx, ctx, READ_ALL_AGAIN_JOB, {}, { maxAttempts: 3 });
      return { jobId: started.id };
    });
  }

  /** The `source.read_again` job. */
  private async runOne(run: JobRun): Promise<Record<string, unknown>> {
    const p = run.job.payload as { sourceId?: unknown; revisionId?: unknown };
    const sourceId = String(p.sourceId ?? '');
    const revisionId = String(p.revisionId ?? '');
    await run.progress(0, 3, 'Reading the file again');
    const file = await currentFile(this.db.orm, run.ctx.workspace.id, sourceId);
    // The source changed after the request (another revision, deleted): nothing is read.
    if (!file || file.revisionId !== revisionId) {
      const result: FileReadAgain = {
        sourceId, readRevisionId: revisionId, outcome: 'source_changed', revisionId: null, textMadeBy: null, reading: null, code: null,
      };
      await audit(this.db.orm, run.ctx, 'source.read_again', 'source', sourceId, { outcome: result.outcome, readRevisionId: revisionId });
      return { ...result };
    }
    const result = await this.readFile(run, file, null);
    await run.progress(3, 3, 'Done');
    return { ...result };
  }

  /** The `source.read_all_again` job: every file of the workspace, one after another. */
  private async runAll(run: JobRun): Promise<Record<string, unknown>> {
    const ctx = run.ctx;
    requireCapability(ctx.actor, 'propose');
    // Every source whose current revision is a file, archived ones included; never a conversation or a chat.
    const current = await this.db.orm.selectDistinctOn([sourceRevision.sourceId], { sourceId: sourceRevision.sourceId, readState: sourceRevision.readState })
      .from(sourceRevision).innerJoin(source, eq(source.id, sourceRevision.sourceId))
      .where(and(eq(source.workspaceId, ctx.workspace.id), ne(source.kind, 'chat')))
      .orderBy(sourceRevision.sourceId, desc(sourceRevision.revisionNo));
    const ids = current.filter(r => r.readState !== null).map(r => r.sourceId);
    const summary: FilesReadAgain = { files: 0, unchanged: 0, revisionsAdded: 0, notStored: 0, sourceChanged: 0, changed: [], more: false };
    const count = { unchanged: 'unchanged', revision_added: 'revisionsAdded', not_stored: 'notStored', source_changed: 'sourceChanged' } as const;
    await run.progress(0, ids.length, `Reading ${ids.length} files again`);
    for (const [i, sourceId] of ids.entries()) {
      if (await run.cancelled()) throw new JobCancelled();
      const file = await currentFile(this.db.orm, ctx.workspace.id, sourceId);
      // Deleted, or no longer a file, since the run listed it: nothing to read.
      const result = file ? await this.readFile(run, file, run.job.id) : null;
      if (result) {
        summary.files++;
        summary[count[result.outcome]]++;
        if (result.outcome !== 'unchanged') {
          if (summary.changed.length < MAX_READ_AGAIN_LISTED) summary.changed.push(result);
          else summary.more = true;
        }
      }
      await run.progress(i + 1, ids.length, `Read ${i + 1} of ${ids.length} files again`);
    }
    const { changed: _changed, ...counts } = summary;
    await audit(this.db.orm, ctx, 'source.read_all_again', 'workspace', ctx.workspace.id, { runJobId: run.job.id, ...counts });
    return { ...summary };
  }

  /** Reads one file's original again and stores what that gives. See the top of this file. */
  private async readFile(run: JobRun, file: CurrentFile, runJobId: string | null): Promise<FileReadAgain> {
    const ctx = run.ctx;
    let reading: { mediaType: string; extractor: ExtractorInfo; extraction: Extraction };
    try {
      const head = await this.checkOriginal(file);
      const recognised = recogniseFile(head, file.fileName, head.length >= file.byteLength);
      // A kept file stays kept: a kind read before and refused or taken for text now is not read, never thrown away.
      const extractor = recognised.handling === 'read' ? extractorFor(recognised.mediaType) : null;
      if (!extractor) {
        reading = {
          mediaType: recognised.mediaType, extractor: FILE_KIND_RECOGNITION,
          extraction: notRead(recognised.handling === 'kept' ? recognised.reason ?? 'type_not_read' : 'type_not_read', { mediaType: recognised.mediaType }),
        };
      } else {
        if (await run.cancelled()) throw new JobCancelled();
        if (!runJobId) await run.progress(1, 3, 'Reading the file again');
        const hash = createHash('sha256');
        const seen: Streamed = { bytes: 0, ended: false, missing: false };
        const read = await readInChild({
          extractor, input: this.stream(file, hash, seen), inputBytes: file.byteLength, limits: this.settings.files.reading,
        });
        // The original never changes: the bytes the child was given are the revision's, or nothing read counts. A child
        // that stopped early (a limit, a crash) leaves the rest unread, and the check before reading covered it.
        if (seen.missing) throw new OriginalProblem('original_missing');
        if (seen.bytes > file.byteLength || (seen.ended && seen.bytes < file.byteLength)) throw new OriginalProblem('original_changed');
        if (seen.bytes === file.byteLength && hash.digest('hex') !== file.sha256) throw new OriginalProblem('original_changed');
        reading = { mediaType: read.extraction.mediaType ?? recognised.mediaType, extractor: read.extractor, extraction: read.extraction };
      }
    } catch (error) {
      if (!(error instanceof OriginalProblem)) throw error;
      await audit(this.db.orm, ctx, 'source.read_again', 'source', file.sourceId, {
        outcome: error.code, readRevisionId: file.revisionId, originalSha256: file.sha256, originalByteLength: file.byteLength,
        ...(runJobId ? { runJobId } : {}),
      });
      throw new JobFailed(error.code, `${error.message} (source ${file.sourceId})`);
    }
    if (await run.cancelled()) throw new JobCancelled();
    if (!runJobId) await run.progress(2, 3, 'Storing what was read');
    try {
      return await this.sources.storeReadAgain(ctx, { sourceId: file.sourceId, readRevisionId: file.revisionId, ...reading, runJobId });
    } catch (error) {
      // A refusal is the file's answer (a text the database refuses, say): never read it again.
      if (error instanceof AppError && error.status < 500) throw new JobFailed(error.code, error.message);
      throw error;
    }
  }

  /**
   * Reads the stored original whole, checking its size and SHA-256 against the revision's, and returns its first
   * bytes (at most HEAD_BYTES) for recognising its kind.
   */
  private async checkOriginal(file: CurrentFile): Promise<Uint8Array> {
    const stream = await this.storage.openRead(file.storageKey);
    if (!stream) throw new OriginalProblem('original_missing');
    const hash = createHash('sha256');
    const head: Buffer[] = [];
    let held = 0;
    let total = 0;
    for await (const chunk of stream) {
      hash.update(chunk);
      total += chunk.byteLength;
      if (held < HEAD_BYTES) {
        const part = Buffer.from(chunk).subarray(0, HEAD_BYTES - held);
        head.push(part);
        held += part.length;
      }
    }
    if (total !== file.byteLength || hash.digest('hex') !== file.sha256) throw new OriginalProblem('original_changed');
    return Buffer.concat(head);
  }

  /**
   * The stored original as a stream for the reading child, its SHA-256 worked out on the way. What it finds is said in
   * `seen` rather than thrown: the child's feeder swallows a stream's error, and the job must still know of it.
   */
  private async *stream(file: CurrentFile, hash: ReturnType<typeof createHash>, seen: Streamed): AsyncIterable<Uint8Array> {
    const stream = await this.storage.openRead(file.storageKey);
    if (!stream) {
      seen.missing = true;
      return;
    }
    for await (const chunk of stream) {
      hash.update(chunk);
      seen.bytes += chunk.byteLength;
      yield chunk;
    }
    seen.ended = true;
  }
}
