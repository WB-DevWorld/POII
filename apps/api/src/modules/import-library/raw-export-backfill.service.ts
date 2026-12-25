// ADR-0023 §8: conversations imported before raw exports were kept get theirs from the kept upload, where it still
// exists. A background job (ADR-0017) reads each completed upload of the workspace again, one conversation at a time,
// and keeps the bytes of every conversation that is a source here and whose text one of its revisions holds exactly.
// It changes nothing else: no source, no revision, no record. Run twice it keeps nothing twice (a revision that has
// its raw export is passed over), so a job that stopped half-way is simply run again. Where the upload is gone, the
// source keeps saying that its raw export is not held.
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { RawExportBackfillResponse } from '@poii/contracts';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { can, requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, STORAGE_PORT } from '../../common/tokens.js';
import { sha256Hex } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { source, sourceRevision, upload } from '../../db/schema/index.js';
import { renderConversation } from '../../domain/conversation-import/render.js';
import { readConversation } from '../../domain/export-library.js';
import { jsonArrayElements, NotAJsonArray, type ArrayElement } from '../../domain/json-array-stream.js';
import { enqueueJob, JobCancelled, JobRunner, type JobRun } from '../../jobs/job-runner.js';
import type { StoragePort } from '../../ports/storage.js';
import { CONVERSATION_IMPORT_FORMAT_VERSION } from '../imports/imports.service.js';
import { OriginalsService } from '../sources/originals.service.js';
import { originalKey } from '../uploads/uploads.service.js';
import { displayName, isConversationsEntry, openZip } from './zip.js';

export const BACKFILL_RAW_EXPORTS = 'raw_export.backfill';
const CHECK_EVERY = 25;

export interface BackfillTally {
  /** Kept uploads that were read (an export ZIP or a conversations JSON file). */
  uploads: number;
  /** Uploads whose file is no longer stored. */
  uploadsMissing: number;
  /** Conversations found in them. */
  conversations: number;
  /** Raw exports kept by this run, and those a revision already had. */
  held: number;
  alreadyHeld: number;
  /** Conversations that are not a source here (never brought in, or deleted since). */
  notImported: number;
  /** A source exists, but none of its revisions holds exactly the text this importer makes from these bytes. */
  noMatchingRevision: number;
}

/** One conversation's place in an upload: the archive member (null for a JSON file sent as it is) and its element. */
interface Found {
  member: string | null;
  element: ArrayElement;
}

@Injectable()
export class RawExportBackfillService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(JobRunner) private readonly runner: JobRunner,
    @Inject(OriginalsService) private readonly originals: OriginalsService,
  ) {}

  onModuleInit() {
    this.runner.register(BACKFILL_RAW_EXPORTS, 'propose', run => this.run(run));
  }

  /** Starts the job. It reads the asker's own uploads; with `oversee_work`, every upload of the workspace. */
  async start(ctx: RequestContext): Promise<RawExportBackfillResponse> {
    requireCapability(ctx.actor, 'propose');
    const queued = await this.db.orm.transaction(tx => enqueueJob(tx, ctx, BACKFILL_RAW_EXPORTS, {}, { maxAttempts: 3 }));
    return { jobId: queued.id };
  }

  private async run(run: JobRun): Promise<Record<string, unknown>> {
    const { ctx } = run;
    const rows = await this.db.orm.select({ sha256: upload.sha256, fileName: upload.fileName }).from(upload).where(and(
      eq(upload.workspaceId, ctx.workspace.id), eq(upload.status, 'complete'), isNotNull(upload.sha256),
      can(ctx.actor, 'oversee_work') ? undefined : eq(upload.createdByActorId, ctx.actor.id),
    )).orderBy(asc(upload.createdAt), asc(upload.id));
    // The same file sent twice is stored once: read it once.
    const files = [...new Map(rows.map(r => [r.sha256!, r.fileName])).entries()];
    const tally: BackfillTally = { uploads: 0, uploadsMissing: 0, conversations: 0, held: 0, alreadyHeld: 0, notImported: 0, noMatchingRevision: 0 };
    let done = 0;
    for (const [sha256, fileName] of files) {
      const key = originalKey(sha256);
      if (!(await this.storage.exists(key))) {
        tally.uploadsMissing++;
      } else {
        let read = false;
        for await (const found of this.conversationsOf(key, fileName)) {
          read = true;
          if (found) {
            await this.keep(ctx, tally, sha256, found);
            if (tally.conversations % CHECK_EVERY === 0) {
              await run.progress(done, files.length, `Read ${tally.conversations} conversations; kept ${tally.held} raw exports`);
              if (await run.cancelled()) throw new JobCancelled();
            }
          }
        }
        if (read) tally.uploads++;
      }
      done++;
      await run.progress(done, files.length, `Read ${tally.conversations} conversations; kept ${tally.held} raw exports`);
      if (await run.cancelled()) throw new JobCancelled();
    }
    if (tally.held) await this.db.orm.transaction(tx => audit(tx, ctx, 'raw_exports.backfilled', 'workspace', ctx.workspace.id, { ...tally, jobId: run.job.id }));
    return { ...tally };
  }

  private async keep(ctx: RequestContext, tally: BackfillTally, uploadSha256: string, found: Found): Promise<void> {
    const { element, member } = found;
    if ('error' in element) return;
    const read = readConversation(element.value, element.index);
    if (!read.ok) return;
    tally.conversations++;
    const live = (await this.db.orm.select({ id: source.id }).from(source)
      .where(and(eq(source.workspaceId, ctx.workspace.id), eq(source.originKey, read.parsed.originKey), eq(source.kind, 'import'))))[0];
    if (!live) {
      tally.notImported++;
      return;
    }
    const contentSha256 = sha256Hex(renderConversation(read.parsed).content);
    const revision = (await this.db.orm.select({ id: sourceRevision.id }).from(sourceRevision)
      .where(and(eq(sourceRevision.sourceId, live.id), eq(sourceRevision.contentSha256, contentSha256))))[0];
    if (!revision) {
      tally.noMatchingRevision++;
      return;
    }
    const outcome = await this.originals.holdRawExport(ctx, {
      sourceId: live.id, revisionId: revision.id, provider: read.provider, conversationId: read.parsed.id, bytes: element.bytes,
      upload: { sha256: uploadSha256, member, byteStart: element.byteStart, byteEnd: element.byteEnd },
      importerFormatVersion: CONVERSATION_IMPORT_FORMAT_VERSION, via: 'backfill',
    });
    if (outcome === 'held') tally.held++;
    else if (outcome === 'already_held') tally.alreadyHeld++;
    else tally.noMatchingRevision++;
  }

  /**
   * Every conversation of one kept upload, one at a time: the conversations files of an export ZIP in archive order, or
   * a JSON file sent as it is. Yields null once for a file that is read but holds no conversations array, and nothing
   * at all for a file that is neither (a backup, a document).
   */
  private async *conversationsOf(key: string, fileName: string): AsyncGenerator<Found | null> {
    const head = await this.firstBytes(key, 4);
    if (!head) return;
    if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
      const temp = join(tmpdir(), `poii-raw-export-${randomUUID()}.zip`);
      try {
        await pipeline(Readable.from((await this.storage.openRead(key))!), createWriteStream(temp));
        const zip = await openZip(temp);
        try {
          let entry;
          while ((entry = await zip.next())) {
            if (entry.fileName.endsWith('/') || !isConversationsEntry(entry.fileName)) continue;
            yield* this.elementsOf(await zip.open(entry), displayName(entry.fileName));
          }
        } finally {
          zip.close();
        }
      } finally {
        await rm(temp, { force: true });
      }
      return;
    }
    if (fileName.toLowerCase().endsWith('.json')) yield* this.elementsOf((await this.storage.openRead(key))!, null);
  }

  private async *elementsOf(stream: AsyncIterable<Uint8Array>, member: string | null): AsyncGenerator<Found | null> {
    yield null;
    try {
      for await (const element of jsonArrayElements(stream)) yield { member, element };
    } catch (error) {
      // Not a JSON array, or cut off: what was read before that stays; the rest of this file is passed over.
      if (!(error instanceof NotAJsonArray)) throw error;
    } finally {
      (stream as { destroy?: () => void }).destroy?.();
    }
  }

  private async firstBytes(key: string, n: number): Promise<Uint8Array | null> {
    const stream = await this.storage.openRead(key);
    if (!stream) return null;
    const parts: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of stream) {
      parts.push(chunk);
      total += chunk.byteLength;
      if (total >= n) break;
    }
    (stream as { destroy?: () => void }).destroy?.();
    return Buffer.concat(parts).subarray(0, n);
  }
}
