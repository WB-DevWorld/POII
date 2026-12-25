// ADR-0025 §2, §5, §6 and §8: bringing in a file that is not text (a PDF today; Word, PowerPoint and Excel once their
// extractors are registered), as a job (ADR-0017) on the PostgreSQL queue, never as part of a request.
//
// The job, for one completed upload:
// 1. Level 1 of recognition first, before anything is read: the same bytes (the same SHA-256) already a file of this
//    workspace, or a revision of the source asked for, make nothing new; the arrival is recorded and a never-send
//    arrival tightens (SourcesService.fileArrivesAgain).
// 2. The kind, by the file's first bytes, never by its name alone (file-reading/recognise.ts). Refused kinds fail the
//    job with `file_kind_refused` and nothing is kept. A text file becomes a source of text, as a paste does.
// 3. The original is copied into the source's own folder (`sources/<source>/originals/<sha256>`), its SHA-256 checked
//    as it is copied (ADR-0025 §5: the original never changes).
// 4. A kind with a registered extractor is read in the reading child (file-reading/run-child.ts, `readInChild`), fed
//    from that copy with its SHA-256 checked again; the API process never parses the file. Any other kept kind is
//    stored as not read with its reason, without starting a child. A failure of the file is a state, never retried; only
//    POII's own failure (the child could not start, the database out of reach) is retried by the job's rules.
// 5. The source or revision, its map, passages, arrival and audit event are written in one transaction
//    (SourcesService.storeFile).
//
// ADR-0024 §6 with ADR-0025 §7 (the owner's decision of 2026-12-14): a PDF, an office file or a picture attached in a
// chat of "Work with a model" is read the same way (attachFile), by the chat's own job, with one step more: the
// never-send checks run on the file's text before anything is kept, and a refusal keeps nothing.
//
// ADR-0025 §9: the import library brings in the PDFs and office files it read the same way (bringInFromLibrary), from
// its item's copy of the bytes instead of an upload. The library read them in the reading child with the same extractor;
// that reading, checked again as the child's answer is, is used when the extractor is still the same one and the file
// was read; otherwise the file is read again here.
//
// Logs, job errors and audit events carry codes, sizes and hashes, never the file's name, its text or a parser's
// message (ADR-0025 §7).
import { createHash } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  AddFileRevisionRequest, BRING_IN_FILE_JOB, BringInFileRequest, type FileBroughtIn, type FileJobAccepted,
} from '@poii/contracts';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { z } from 'zod';
import { can, requireCapability } from '../../authorization/authorization.js';
import { AppError, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, SETTINGS, STORAGE_PORT } from '../../common/tokens.js';
import { newId } from '../../common/util.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { sourceRevision, upload } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { BadAnswer, checkExtraction } from '../../file-reading/answer.js';
import { notRead, type Extraction, type ExtractorInfo } from '../../file-reading/extractor.js';
import { HEAD_BYTES, recogniseFile, type RecognisedFile } from '../../file-reading/recognise.js';
import { EXTRACTORS, extractorInfo, sameExtractor } from '../../file-reading/registry.js';
import { readInChild } from '../../file-reading/run-child.js';
import { enqueueJob, JobCancelled, JobFailed, JobRunner, type JobRun } from '../../jobs/job-runner.js';
import type { StoragePort } from '../../ports/storage.js';
import { OrganiseService } from '../organise/organise.service.js';
import { originalKey as uploadOriginalKey } from '../uploads/uploads.service.js';
import { originalStorageKey } from './originals.service.js';
import { findSource } from './sources.repository.js';
import { SourcesService, type FileArrival, type StoredFile } from './sources.service.js';

type UploadRow = typeof upload.$inferSelect;

/** Where the bytes of a file to bring in are stored, and what is known of them before a byte of them is read. */
export interface KeptBytes {
  /** Their storage key: an upload's `originals/<sha256>`, or an import library item's copy. */
  key: string;
  sha256: string;
  byteLength: number;
  /** The name the file arrived under; recognition uses it only where the content leaves a choice. Data. */
  fileName: string;
}

/** A finished bring-in's result: FileBroughtIn, how evidence re-anchored for a new revision, and whether the name disagreed. */
export type FileJobResult = FileBroughtIn & { reanchored?: StoredFile['reanchored']; nameDisagrees: boolean };

/**
 * ADR-0025 §9: a reading of exactly these bytes made earlier in the reading child (the import library's), as it was
 * stored: what read them and its answer, which is checked again before it is used.
 */
export interface EarlierReading {
  extractor: ExtractorInfo;
  extraction: unknown;
}

/**
 * ADR-0025 §2: what decided that a kept file is not read, when no extractor read it (a picture, a locked or old Office
 * file, a kind with no extractor yet). A revision of a file always names what made its text; this is that name.
 */
export const FILE_KIND_RECOGNITION: ExtractorInfo = Object.freeze({ name: 'poii.file-kind', version: 1, libraries: Object.freeze({}) });

/** The longest text file brought in, in bytes: 20,000,000 characters of at most four bytes each (CreateSourceRequest). */
const MAX_TEXT_CHARS = 20_000_000;

const REFUSED_MESSAGE = 'POII does not keep this kind of file: it keeps documents, PDFs, office files and pictures, not sound, video, archives or programs';

/** The registered extractor that reads this media type, if one does (registry.ts). */
export function extractorFor(mediaType: string): ExtractorInfo | null {
  const entry = Object.values(EXTRACTORS).find(e => e.mediaTypes.includes(mediaType));
  return entry ? extractorInfo(entry) : null;
}

/**
 * The check a file attached in a chat passes before it is kept (ChatsService): `text` is what the model could be sent,
 * `aiAllowed` the flag of the source the same bytes already are (true for a new file). It throws to refuse.
 */
export type AttachmentCheck = (text: string, aiAllowed: boolean) => Promise<void>;

/** What a file attached in a chat is, once kept: the source and revision, as bringing it in gives them. */
export interface AttachedFile {
  sourceId: string;
  revisionId: string;
  deduplicated: boolean;
  mediaType: string;
  reading: FileBroughtIn['reading'];
}

interface BringInPayload {
  uploadId: string;
  sourceId: string | null;
  title: string | null;
  aiAllowed: boolean;
  note: string | null;
  /** A new source added from a project's page: filed there once brought in. Absent on jobs queued before it existed. */
  projectId?: string | null;
}

@Injectable()
export class FilesService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(JobRunner) private readonly runner: JobRunner,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(OrganiseService) private readonly organise: OrganiseService,
  ) {}

  onModuleInit() {
    this.runner.register(BRING_IN_FILE_JOB, 'propose', run => this.run(run));
  }

  /** The asker's own upload; `oversee_work` (the owner) may use any upload of the workspace, as UploadsService allows. */
  private async findUpload(exec: Exec, ctx: RequestContext, id: string): Promise<UploadRow | null> {
    return (await exec.select().from(upload).where(and(
      eq(upload.id, id), eq(upload.workspaceId, ctx.workspace.id),
      can(ctx.actor, 'oversee_work') ? undefined : eq(upload.createdByActorId, ctx.actor.id),
    )))[0] ?? null;
  }

  /** Checks what can be checked without reading a byte: the upload is complete and not larger than a kept original. */
  private async usableUpload(ctx: RequestContext, id: string): Promise<UploadRow> {
    const row = await this.findUpload(this.db.orm, ctx, id);
    if (!row) throw notFound('Upload');
    if (row.status !== 'complete' || !row.sha256) {
      throw conflict('upload_not_complete', 'The upload must be complete before the file is brought in', { status: row.status });
    }
    const max = this.settings.files.maxOriginalBytes;
    if (row.byteLength > max) {
      throw new AppError(413, 'file_too_large', `This file is ${row.byteLength} bytes; the largest file POII keeps as a source is ${max} bytes`, {
        byteLength: row.byteLength, maxBytes: max,
      });
    }
    return row;
  }

  /**
   * `POST /v1/sources/files`: 202 with the job that brings the file in. A `projectId` is checked now, as filing checks
   * it, so a project the person cannot file in is refused before anything is read.
   */
  async bringIn(ctx: RequestContext, input: z.output<typeof BringInFileRequest>): Promise<FileJobAccepted> {
    requireCapability(ctx.actor, 'propose');
    const row = await this.usableUpload(ctx, input.uploadId);
    const projectId = input.projectId ? (await this.organise.projectToFileIn(this.db.orm, ctx, input.projectId)).id : null;
    const payload: BringInPayload = {
      uploadId: row.id, sourceId: null, title: input.title ?? null, aiAllowed: input.aiAllowed, note: null, projectId,
    };
    const job = await enqueueJob(this.db.orm, ctx, BRING_IN_FILE_JOB, { ...payload }, { maxAttempts: 3 });
    return { jobId: job.id };
  }

  /** `POST /v1/sources/:id/files`: 202 with the job that adds the file as a new revision of a source that is a file. */
  async addRevision(ctx: RequestContext, sourceId: string, input: z.output<typeof AddFileRevisionRequest>): Promise<FileJobAccepted> {
    requireCapability(ctx.actor, 'propose');
    const src = await findSource(this.db.orm, ctx.workspace.id, sourceId);
    if (src.kind === 'chat') throw conflict('source_is_chat', 'This source is an Ask POII chat; only Ask POII adds text to it');
    if (!(await this.isFile(this.db.orm, src.id))) {
      throw conflict('source_not_a_file', 'This source is text; add its new text as a revision, or bring the file in as a source of its own');
    }
    const row = await this.usableUpload(ctx, input.uploadId);
    const payload: BringInPayload = { uploadId: row.id, sourceId: src.id, title: null, aiAllowed: src.aiAllowed, note: input.note ?? null };
    const job = await enqueueJob(this.db.orm, ctx, BRING_IN_FILE_JOB, { ...payload }, { maxAttempts: 3 });
    return { jobId: job.id };
  }

  private async isFile(exec: Exec, sourceId: string): Promise<boolean> {
    return !!(await exec.select({ id: sourceRevision.id }).from(sourceRevision)
      .where(and(eq(sourceRevision.sourceId, sourceId), isNotNull(sourceRevision.readState))).limit(1))[0];
  }

  /** The first bytes of a stored upload, at most HEAD_BYTES, and whether they are all of it. */
  private async head(key: string, byteLength: number): Promise<{ head: Uint8Array; whole: boolean }> {
    const stream = await this.storage.openRead(key);
    if (!stream) throw new JobFailed('upload_missing', 'The uploaded file is missing from storage');
    const parts: Buffer[] = [];
    let got = 0;
    for await (const chunk of stream) {
      parts.push(Buffer.from(chunk));
      got += chunk.byteLength;
      if (got >= HEAD_BYTES) break;
    }
    const head = Buffer.concat(parts).subarray(0, HEAD_BYTES);
    return { head, whole: head.length >= byteLength };
  }

  /**
   * Copies the upload's bytes into the source's own folder, checking their size and SHA-256 as they go. A copy already
   * there (another revision of these bytes) is kept as it is. Returns whether this call wrote it.
   */
  private async copyOriginal(from: string, to: string, sha256: string, byteLength: number): Promise<boolean> {
    if (await this.storage.exists(to)) return false;
    const stream = await this.storage.openRead(from);
    if (!stream) throw new JobFailed('upload_missing', 'The uploaded file is missing from storage');
    const hash = createHash('sha256');
    let total = 0;
    const counted = async function* () {
      for await (const chunk of stream) {
        hash.update(chunk);
        total += chunk.byteLength;
        yield chunk;
      }
    };
    await this.storage.putStream(to, counted());
    if (total !== byteLength || hash.digest('hex') !== sha256) {
      await this.storage.delete(to).catch(() => undefined);
      throw new JobFailed('original_changed', 'The stored file is not the file that was uploaded (its size or SHA-256 differs)');
    }
    return true;
  }

  /** The stored original, as a stream for the reading child, with its SHA-256 worked out on the way. */
  private async *checked(key: string, hash: ReturnType<typeof createHash>, seen: { bytes: number }): AsyncIterable<Uint8Array> {
    const stream = await this.storage.openRead(key);
    if (!stream) throw new JobFailed('original_missing', 'The original is missing from storage');
    for await (const chunk of stream) {
      hash.update(chunk);
      seen.bytes += chunk.byteLength;
      yield chunk;
    }
  }

  /**
   * Reads a kept file in the reading child, or says why it is not read. `earlier`: a reading of the same bytes the import
   * library made in the reading child; used, after the checks the child's answer passes, when the same extractor (to its
   * version and libraries) made it and the file was read. A file that was not read is read again: a stop or a limit may
   * not hold this time.
   */
  private async extract(
    run: JobRun, recognised: RecognisedFile, key: string, bytes: KeptBytes, earlier: EarlierReading | null, report: boolean,
  ): Promise<{ extractor: ExtractorInfo; extraction: Extraction }> {
    const extractor = recognised.handling === 'read' ? extractorFor(recognised.mediaType) : null;
    if (!extractor) {
      return { extractor: FILE_KIND_RECOGNITION, extraction: notRead(recognised.reason ?? 'type_not_read', { mediaType: recognised.mediaType }) };
    }
    const reused = earlier && sameExtractor(extractor, earlier.extractor) ? this.checkedEarlier(earlier.extraction) : null;
    if (reused) return { extractor, extraction: reused };
    if (report) await run.progress(1, 3, 'Reading the file');
    const hash = createHash('sha256');
    const seen = { bytes: 0 };
    const reading = await readInChild({
      extractor, input: this.checked(key, hash, seen), inputBytes: bytes.byteLength, limits: this.settings.files.reading,
    });
    // ADR-0025 §5: the original never changes. When the child read all of it, its SHA-256 must be the upload's.
    if (seen.bytes === bytes.byteLength && hash.digest('hex') !== bytes.sha256) {
      throw new JobFailed('original_changed', 'The original read is not the file that was uploaded (its SHA-256 differs)');
    }
    return { extractor: reading.extractor, extraction: reading.extraction };
  }

  /** An earlier reading that passes every check of the child's answer and read the file, or null. */
  private checkedEarlier(value: unknown): Extraction | null {
    try {
      const extraction = checkExtraction(value, this.settings.files.reading);
      return extraction.state === 'not_read' ? null : extraction;
    } catch (error) {
      if (error instanceof BadAnswer) return null;
      throw error;
    }
  }

  /** The `source.bring_in_file` job: the file brought in, then filed in the project it was added from, if any. */
  private async run(run: JobRun): Promise<Record<string, unknown>> {
    const p = run.job.payload as unknown as BringInPayload;
    const result = (await this.arrive(run, p)) as FileBroughtIn;
    if (!p.projectId || p.sourceId) return result;
    return { ...result, filing: await this.fileInProject(run.ctx, result, p.projectId) };
  }

  /**
   * A new source added from a project's page, filed there as a source of text added there is (the web's
   * createSourceAction): by the one path for filing (OrganiseService), as its home unless the same bytes were already a
   * source. The source is kept either way: a project archived or removed while the file was read leaves it unfiled.
   */
  private async fileInProject(ctx: RequestContext, result: FileBroughtIn, projectId: string): Promise<NonNullable<FileBroughtIn['filing']>> {
    try {
      const filed = await this.organise.file(ctx, { sourceIds: [result.sourceId], projectId, home: !result.deduplicated });
      return { projectId, filed: true, neverSendTightened: filed.tightened > 0 };
    } catch (error) {
      if (error instanceof AppError && error.status < 500) return { projectId, filed: false, neverSendTightened: false };
      throw error;
    }
  }

  /** The file brought in: the same bytes again, a text file, or a file kept and read. */
  private async arrive(run: JobRun, p: BringInPayload): Promise<Record<string, unknown>> {
    const ctx = run.ctx;
    const row = await this.findUpload(this.db.orm, ctx, String(p.uploadId ?? ''));
    if (!row) throw new JobFailed('upload_missing', 'The upload no longer exists');
    if (row.status !== 'complete' || !row.sha256) throw new JobFailed('upload_not_complete', 'The upload is not complete');
    if (row.byteLength > this.settings.files.maxOriginalBytes) {
      throw new JobFailed('file_too_large', `This file is larger than the largest file POII keeps as a source (${this.settings.files.maxOriginalBytes} bytes)`);
    }
    const sha256 = row.sha256;
    const arrival = {
      sourceId: p.sourceId ?? null, uploadId: row.id, fileName: row.fileName, title: p.title ?? null, aiAllowed: p.aiAllowed !== false,
      originalSha256: sha256, originalByteLength: row.byteLength,
    };

    // 1. The same bytes again: nothing is read.
    const again = await this.sources.fileArrivesAgain(ctx, arrival);
    if (again) return this.result(again, again.reading ?? null);

    // 2. The kind, by content.
    const bytes: KeptBytes = { key: row.storageKey ?? uploadOriginalKey(sha256), sha256, byteLength: row.byteLength, fileName: row.fileName };
    const { head, whole } = await this.head(bytes.key, row.byteLength);
    const recognised = recogniseFile(head, row.fileName, whole);
    if (recognised.handling === 'refused') throw new JobFailed('file_kind_refused', REFUSED_MESSAGE);
    if (recognised.handling === 'text') {
      if (arrival.sourceId) throw new JobFailed('file_kind_refused', 'This is a text file; add its text as a revision instead');
      return this.bringInText(run, row, bytes.key, recognised, arrival);
    }
    if (await run.cancelled()) throw new JobCancelled();
    return this.keep(run, bytes, recognised, arrival, p.note ?? null, null, true);
  }

  /**
   * ADR-0025 §9: brings in a PDF or an office file the import library read, from its item's copy of the bytes, as the
   * job above brings in an upload: the same bytes already a file of the workspace make nothing new (an arrival is
   * recorded, a never-send arrival tightens); the kind is recognised again from the bytes; the original is copied into
   * the source's own folder; and the library's own reading is used when it still holds (`earlier`, see extract).
   * Called by the import library's `import.items` job, which has checked the batch is the asker's. Returns the job
   * result that `POST /v1/sources/files` would give.
   */
  async bringInFromLibrary(run: JobRun, bytes: KeptBytes, arrival: FileArrival, earlier: EarlierReading | null): Promise<FileJobResult> {
    requireCapability(run.ctx.actor, 'propose');
    if (bytes.byteLength > this.settings.files.maxOriginalBytes) {
      throw new JobFailed('file_too_large', `This file is larger than the largest file POII keeps as a source (${this.settings.files.maxOriginalBytes} bytes)`);
    }
    const again = await this.sources.fileArrivesAgain(run.ctx, arrival);
    if (again) return this.result(again, null);
    const { head, whole } = await this.head(bytes.key, bytes.byteLength);
    const recognised = recogniseFile(head, bytes.fileName, whole);
    // The library makes a file item only of a kind an extractor reads; the same bytes are that kind again.
    if (recognised.handling !== 'read') throw new JobFailed('file_kind_refused', REFUSED_MESSAGE);
    return this.keep(run, bytes, recognised, arrival, null, earlier, false);
  }

  /**
   * ADR-0024 §6 with ADR-0025 §7 (the owner's decision of 2026-12-14): a completed upload of the asker's, attached in the
   * chat `chatId`, read by the chat's job (CHAT_ATTACH_FILE_JOB) as `source.bring_in_file` reads it:
   * - more than Files keeps fails with `attachment_too_large`; a kind that is neither read nor kept by Files (text goes
   *   the chat's own way, at once) with `attachment_not_text`;
   * - the same bytes already a file of the workspace are that source: `check` runs on its text and its flag first, then
   *   the arrival is recorded;
   * - otherwise the original is copied and read in the reading child, `check` runs on the text read, and only then is
   *   the source stored (a new source, stated by the asker, allowed to AI, its origin naming the chat). A refusal by
   *   `check` keeps nothing: the copy of the original goes, and no source, arrival or passage is written.
   * A file kept but not read (a scan, a picture, a damaged or hostile file) is stored with no text, as in Files.
   */
  async attachFile(run: JobRun, input: { uploadId: string; chatId: string; title: string | null }, check: AttachmentCheck): Promise<AttachedFile> {
    const ctx = run.ctx;
    requireCapability(ctx.actor, 'propose');
    const row = (await this.db.orm.select().from(upload).where(and(
      eq(upload.id, input.uploadId), eq(upload.workspaceId, ctx.workspace.id), eq(upload.createdByActorId, ctx.actor.id),
    )))[0];
    if (!row) throw new JobFailed('upload_missing', 'The upload no longer exists');
    if (row.status !== 'complete' || !row.sha256) throw new JobFailed('upload_not_complete', 'The upload is not complete');
    const max = this.settings.files.maxOriginalBytes;
    if (row.byteLength > max) {
      throw new JobFailed('attachment_too_large', `This file is larger than the largest file POII keeps (${max} bytes). Nothing was attached and nothing was sent.`);
    }
    const sha256 = row.sha256;
    const arrival: FileArrival = {
      sourceId: null, uploadId: row.id, fileName: row.fileName, title: input.title, aiAllowed: true, originalSha256: sha256, originalByteLength: row.byteLength,
    };
    const attached = (stored: Pick<StoredFile, 'sourceId' | 'revisionId' | 'deduplicated' | 'mediaType'>, reading: FileBroughtIn['reading']): AttachedFile => {
      if (!stored.revisionId) throw new Error('A file attached without the revision it is');
      return { sourceId: stored.sourceId, revisionId: stored.revisionId, deduplicated: stored.deduplicated, mediaType: stored.mediaType, reading };
    };

    // The same bytes again: that source, checked by its text and its flag before the arrival is recorded.
    const same = await this.sources.findFileByOriginal(this.db.orm, ctx.workspace.id, sha256);
    if (same) {
      const text = (await this.db.orm.select({ text: sourceRevision.contentText }).from(sourceRevision).where(eq(sourceRevision.id, same.revisionId)))[0]?.text ?? '';
      await check(text, same.row.aiAllowed);
      const again = await this.sources.fileArrivesAgain(ctx, arrival);
      if (again) return attached(again, again.reading ?? null);
    }

    const bytes: KeptBytes = { key: row.storageKey ?? uploadOriginalKey(sha256), sha256, byteLength: row.byteLength, fileName: row.fileName };
    const { head, whole } = await this.head(bytes.key, row.byteLength);
    const recognised = recogniseFile(head, row.fileName, whole);
    if (recognised.handling !== 'read' && recognised.handling !== 'kept') {
      throw new JobFailed('attachment_not_text', 'POII does not take this kind of file. Nothing was attached and nothing was sent.');
    }
    if (await run.cancelled()) throw new JobCancelled();
    const stored = await this.keep(run, bytes, recognised, arrival, null, null, true, { check: text => check(text, true), attachedInChat: input.chatId });
    return attached(stored, stored.reading);
  }

  /**
   * Steps 3 to 5: the original into the source's own folder, read (or kept without reading), and stored. `report`: say
   * each step on the job's progress (the import library's job reports its own). `attach`: a file attached in a chat
   * (attachFile): its text is checked before it is stored, and its new source names the chat.
   */
  private async keep(
    run: JobRun, bytes: KeptBytes, recognised: RecognisedFile, arrival: FileArrival, note: string | null, earlier: EarlierReading | null,
    report: boolean, attach: { check: (text: string) => Promise<void>; attachedInChat: string } | null = null,
  ): Promise<FileJobResult> {
    const ctx = run.ctx;
    // 3. The original, into the source's own folder.
    const sourceId = arrival.sourceId ?? newId();
    const key = originalStorageKey(sourceId, bytes.sha256);
    const wrote = await this.copyOriginal(bytes.key, key, bytes.sha256, bytes.byteLength);
    let kept = false;
    try {
      // 4. Read, or kept without reading.
      const { extractor, extraction } = await this.extract(run, recognised, key, bytes, earlier, report);
      if (await run.cancelled()) throw new JobCancelled();
      if (report) await run.progress(2, 3, 'Storing the file');
      // A file attached in a chat: refused here, before anything is stored, when its text holds never-send material.
      if (attach) await attach.check(extraction.text);
      // The extractor's recognition of the content stands over the first bytes' (it answers `damaged` for another kind).
      const mediaType = extraction.mediaType ?? recognised.mediaType;
      // 5. Store.
      const stored = await this.sources.storeFile(ctx, {
        ...arrival, newSourceId: sourceId, note, original: { storageKey: key, mediaType }, extractor, extraction,
        ...(attach ? { attachedInChat: attach.attachedInChat } : {}),
      }).catch((error: unknown) => {
        // A refusal (`revision_content_exists`, a source deleted meanwhile) is the file's answer: never read it again.
        if (error instanceof AppError && error.status < 500) throw new JobFailed(error.code, error.message);
        throw error;
      });
      kept = !stored.deduplicated || (await this.named(key));
      if (report) await run.progress(3, 3, 'Done');
      // The same bytes stored meanwhile by another job: the reading of the revision they already are.
      return this.result(stored, stored.deduplicated ? (stored.reading ?? null) : { state: extraction.state, reason: extraction.reason }, recognised.nameDisagrees);
    } finally {
      // Nothing names the copy this job wrote (a failure, or the same bytes arrived meanwhile): it goes.
      if (wrote && !kept && !(await this.named(key).catch(() => true))) await this.storage.delete(key).catch(() => undefined);
    }
  }

  /** True when a revision names this stored original (another job may have stored the same bytes meanwhile). */
  private async named(key: string): Promise<boolean> {
    return !!(await this.db.orm.select({ id: sourceRevision.id }).from(sourceRevision).where(eq(sourceRevision.storageKey, key)).limit(1))[0];
  }

  /** A text file: a source of text, made as a paste is, with its upload named on the arrival. */
  private async bringInText(
    run: JobRun, row: UploadRow, key: string, recognised: RecognisedFile, arrival: { uploadId: string; fileName: string; title: string | null; aiAllowed: boolean },
  ): Promise<Record<string, unknown>> {
    if (row.byteLength > MAX_TEXT_CHARS * 4) throw new JobFailed('file_too_large', `A text file may hold at most ${MAX_TEXT_CHARS} characters`);
    const bytes = await this.storage.get(key);
    if (!bytes) throw new JobFailed('upload_missing', 'The uploaded file is missing from storage');
    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new JobFailed('file_kind_refused', 'This file is neither text in UTF-8 nor a kind of file POII keeps');
    }
    if (content.includes('\u0000')) throw new JobFailed('file_kind_refused', REFUSED_MESSAGE);
    if (content.length > MAX_TEXT_CHARS) throw new JobFailed('file_too_large', `A text file may hold at most ${MAX_TEXT_CHARS} characters`);
    if (content.length === 0) throw new JobFailed('file_empty', 'The file is empty');
    if (await run.cancelled()) throw new JobCancelled();
    const { view, created } = await this.sources.create(run.ctx, {
      title: (arrival.title ?? arrival.fileName).slice(0, 500) || 'Untitled', kind: 'upload', content, mediaType: recognised.mediaType,
      fileName: arrival.fileName.slice(0, 500), origin: { uploadId: arrival.uploadId }, aiAllowed: arrival.aiAllowed,
    });
    const result: FileBroughtIn = {
      sourceId: view.id, revisionId: view.currentRevision.id, outcome: created ? 'created' : 'same_content', deduplicated: !created,
      neverSendTightened: view.neverSendTightened ?? false, mediaType: recognised.mediaType, reading: null, nameDisagrees: recognised.nameDisagrees,
    };
    return result;
  }

  /** The job's result, exactly as FileBroughtIn says it (contracts): nothing beside it. */
  private result(stored: StoredFile, reading: FileBroughtIn['reading'], nameDisagrees = false): FileJobResult {
    const result: FileBroughtIn = {
      sourceId: stored.sourceId, revisionId: stored.revisionId, outcome: stored.outcome, deduplicated: stored.deduplicated,
      neverSendTightened: stored.neverSendTightened, mediaType: stored.mediaType, reading, nameDisagrees,
      ...(stored.reanchored ? { reanchored: stored.reanchored } : {}),
    };
    return result;
  }
}

