// ADR-0023 §8, "the readable copy is made from it and can be made again" (docs/conversation-import.md, "When the
// importer changes"). When the conversation importer changes, nothing is rewritten by itself: stored revisions stay as
// they are, with the evidence that points into them. A new readable copy is made from the held raw export only when a
// person asks, here. It arrives as a new revision of the same source, made from the same original (both revisions name
// the same stored object), with every mark re-anchored as for any new revision: exact, moved, or lost and left where it
// was, never silently re-pointed.
//
// `POST /v1/sources/:id/revisions/from-original` checks what it can at once and starts the job; the job checks it all
// again (things change in between), reads the original, checks its SHA-256, makes the text with the importer this POII
// runs now (text-makers.ts) and adds the revision (SourcesService.addRevision) in one transaction with one audit event.
import { createHash } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { RevisionFromOriginalResponse, RevisionFromOriginalResult, RevisionOriginal } from '@poii/contracts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { requireCapability, roleOf } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, STORAGE_PORT } from '../../common/tokens.js';
import { sha256Hex } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { job, sourceRevision } from '../../db/schema/index.js';
import type { Exec, SourceRow } from '../../db/types.js';
import { enqueueJob, JobCancelled, JobFailed, JobRunner, type JobRun } from '../../jobs/job-runner.js';
import type { StoragePort } from '../../ports/storage.js';
import { isImportedConversation } from './originals.service.js';
import { findSource } from './sources.repository.js';
import { SourcesService } from './sources.service.js';
import { textMakers, type TextMaker } from './text-makers.js';

/** The job kind, and the action of its one audit event. */
export const REVISION_FROM_ORIGINAL = 'source.revision_from_original';

/** The current revision of a source whose readable copy can be made again, and what makes it now. */
interface Ready {
  source: SourceRow;
  revision: {
    id: string; revisionNo: number; contentSha256: string; storageKey: string; original: RevisionOriginal;
    originalFrom: Record<string, unknown> | null; textMadeBy: { name: string; version: number };
  };
  maker: TextMaker;
}

/** A refusal raised in a job ends it at once, with its code and words: a retry would only be refused again. */
function asJobFailure(error: unknown): unknown {
  return error instanceof AppError && error.status < 500 ? new JobFailed(error.code, error.message) : error;
}

@Injectable()
export class RevisionFromOriginalService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(JobRunner) private readonly runner: JobRunner,
    @Inject(SourcesService) private readonly sources: SourcesService,
  ) {}

  onModuleInit() {
    this.runner.register(REVISION_FROM_ORIGINAL, 'propose', run => this.run(run));
  }

  /**
   * 202: starts the job for the source's current revision, after the checks that need no work: a person with `propose`,
   * an imported conversation, a held raw export, an older importer version, and the bytes there with their SHA-256.
   * Asking again while the asker's own job for this source waits or runs returns that job.
   */
  async start(ctx: RequestContext, sourceId: string): Promise<RevisionFromOriginalResponse> {
    requireCapability(ctx.actor, 'propose');
    const ready = await this.ready(this.db.orm, ctx, sourceId);
    this.checkBytes(ready, await this.hashHeld(ready));
    return this.db.orm.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.revision_from_original:${ready.source.id}`}))`);
      const unfinished = (await tx.select({ id: job.id }).from(job).where(and(
        eq(job.workspaceId, ctx.workspace.id), eq(job.kind, REVISION_FROM_ORIGINAL), eq(job.createdByActorId, ctx.actor.id),
        inArray(job.status, ['queued', 'running']), sql`${job.payload} ->> 'sourceId' = ${ready.source.id}`,
      )).orderBy(desc(job.createdAt)).limit(1))[0];
      if (unfinished) return { jobId: unfinished.id };
      const queued = await enqueueJob(tx, ctx, REVISION_FROM_ORIGINAL, { sourceId: ready.source.id, revisionId: ready.revision.id }, { maxAttempts: 3 });
      return { jobId: queued.id };
    });
  }

  private async run(run: JobRun): Promise<Record<string, unknown>> {
    const { ctx } = run;
    try {
      const { sourceId, revisionId } = run.job.payload as { sourceId?: unknown; revisionId?: unknown };
      const ready = await this.ready(this.db.orm, ctx, String(sourceId ?? ''), String(revisionId ?? ''));
      await run.progress(0, 2, 'Reading the raw export');
      const bytes = await this.storage.get(ready.revision.storageKey);
      this.checkBytes(ready, bytes ? { sha256: sha256Hex(bytes), byteLength: bytes.byteLength } : null);
      if (await run.cancelled()) throw new JobCancelled();
      const { maker } = ready;
      const made = maker.make(bytes!);
      if (!made.ok) {
        // The reason can quote the export; it is not passed on.
        throw conflict('original_unreadable', `${maker.name} version ${maker.version} cannot read this raw export, so no new readable copy was made; nothing was changed`);
      }
      await run.progress(1, 2, 'Making the new readable copy');
      const textMadeBy = { name: maker.name, version: maker.version };
      const base = { sourceId: ready.source.id, fromRevisionId: ready.revision.id, previousTextMadeBy: ready.revision.textMadeBy, textMadeBy };
      let result: RevisionFromOriginalResult;
      if (made.contentSha256 === ready.revision.contentSha256) {
        result = { ...base, outcome: 'same_text', revisionId: ready.revision.id, revisionNo: ready.revision.revisionNo, reanchored: { exact: 0, moved: 0, lost: 0 } };
        await this.sameText(ctx, ready, textMadeBy, run.job.id);
      } else {
        const { meta } = await this.sources.addRevision(ctx, ready.source.id, {
          content: made.content,
          note: `A new readable copy, made from the raw export POII holds by ${maker.name} version ${maker.version} (version ${ready.revision.textMadeBy.version} made the one before)`,
        }, {
          fromOriginal: {
            fromRevisionId: ready.revision.id, storageKey: ready.revision.storageKey, original: ready.revision.original,
            originalFrom: ready.revision.originalFrom, textMadeBy, previousTextMadeBy: ready.revision.textMadeBy, jobId: run.job.id,
          },
        });
        result = { ...base, outcome: 'revision_added', revisionId: meta.id, revisionNo: meta.revisionNo, reanchored: meta.reanchored ?? { exact: 0, moved: 0, lost: 0 } };
      }
      await run.progress(2, 2, result.outcome === 'same_text' ? 'The current importer makes the same text' : `Made version ${result.revisionNo}`);
      return result;
    } catch (error) {
      throw asJobFailure(error);
    }
  }

  /**
   * The current importer makes exactly the text the current revision holds: no revision is added, and nothing that
   * points into it moves. The revision now says it was made by this version, which is true of its text and its original
   * (checked just now), so the source no longer offers to make it again.
   */
  private async sameText(ctx: RequestContext, ready: Ready, textMadeBy: { name: string; version: number }, jobId: string): Promise<void> {
    await this.db.orm.transaction(async tx => {
      await findSource(tx, ctx.workspace.id, ready.source.id, true);
      const current = (await tx.select({ id: sourceRevision.id }).from(sourceRevision).where(eq(sourceRevision.sourceId, ready.source.id))
        .orderBy(desc(sourceRevision.revisionNo)).limit(1))[0];
      if (current?.id !== ready.revision.id) {
        throw conflict('revision_changed', 'This source has a newer version than the one its readable copy was made from; nothing was changed');
      }
      await tx.update(sourceRevision).set({ textMadeByVersion: textMadeBy.version })
        .where(and(eq(sourceRevision.id, ready.revision.id), eq(sourceRevision.textMadeBy, textMadeBy.name)));
      await audit(tx, ctx, REVISION_FROM_ORIGINAL, 'source', ready.source.id, {
        outcome: 'same_text', revisionId: ready.revision.id, revisionNo: ready.revision.revisionNo, contentSha256: ready.revision.contentSha256,
        fromRevisionId: ready.revision.id, originalSha256: ready.revision.original.sha256, textMadeBy, previousTextMadeBy: ready.revision.textMadeBy, jobId,
      });
    });
  }

  /**
   * Whether the source's current revision can get a new readable copy, and from what. Refusals, each with its code:
   * a token or the connector (403 `forbidden`: only a person asks, as only a person reads the original), not an
   * imported conversation (409 `not_a_conversation_import`), no raw export held (409 `raw_export_not_held`), and
   * already made by the version that runs now (409 `readable_copy_current`). In the job, also a newer current revision
   * than the one the person asked about (409 `revision_changed`).
   */
  private async ready(exec: Exec, ctx: RequestContext, sourceId: string, expectedRevisionId?: string): Promise<Ready> {
    requireCapability(ctx.actor, 'propose');
    if (roleOf(ctx.actor) === null) {
      throw new AppError(403, 'forbidden', 'A new readable copy is made when a person asks; tokens and the connector read the readable text');
    }
    const src = await findSource(exec, ctx.workspace.id, sourceId);
    if (!isImportedConversation(src)) {
      throw conflict('not_a_conversation_import', 'This source was not brought in by the conversation importer, so there is no raw export to make a readable copy from', { sourceId: src.id });
    }
    const row = (await exec.select({
      id: sourceRevision.id, revisionNo: sourceRevision.revisionNo, contentSha256: sourceRevision.contentSha256, storageKey: sourceRevision.storageKey,
      originalSha256: sourceRevision.originalSha256, originalByteLength: sourceRevision.originalByteLength, originalMediaType: sourceRevision.originalMediaType,
      originalFrom: sourceRevision.originalFrom, textMadeBy: sourceRevision.textMadeBy, textMadeByVersion: sourceRevision.textMadeByVersion,
    }).from(sourceRevision).where(eq(sourceRevision.sourceId, src.id)).orderBy(desc(sourceRevision.revisionNo)).limit(1))[0];
    if (!row) throw notFound('Revision');
    // The job: the person asked about the version they saw. A newer one since then is theirs to look at first.
    if (expectedRevisionId !== undefined && row.id !== expectedRevisionId) {
      throw conflict('revision_changed', 'This source has a newer version than the one you asked about; nothing was changed. Ask again from the newer version.', {
        sourceId: src.id, revisionId: row.id,
      });
    }
    if (row.originalSha256 === null || row.originalByteLength === null || row.originalMediaType === null || row.storageKey === null
      || row.textMadeBy === null || row.textMadeByVersion === null) {
      throw conflict('raw_export_not_held', 'POII does not hold the raw export of this conversation\'s current version, so its readable copy cannot be made again', {
        sourceId: src.id, revisionId: row.id,
      });
    }
    const textMadeBy = { name: row.textMadeBy, version: row.textMadeByVersion };
    const maker = textMakers.current(row.textMadeBy);
    if (!maker) {
      throw conflict('not_a_conversation_import', `The readable copy was made by ${row.textMadeBy}, which this POII does not run`, { sourceId: src.id, revisionId: row.id });
    }
    if (row.textMadeByVersion >= maker.version) {
      throw conflict('readable_copy_current', `The readable copy of this version was made by ${maker.name} version ${row.textMadeByVersion}, the version POII runs now; there is nothing to make again`, {
        sourceId: src.id, revisionId: row.id, textMadeBy,
      });
    }
    return {
      source: src,
      revision: {
        id: row.id, revisionNo: row.revisionNo, contentSha256: row.contentSha256, storageKey: row.storageKey,
        original: { sha256: row.originalSha256, byteLength: row.originalByteLength, mediaType: row.originalMediaType },
        originalFrom: row.originalFrom, textMadeBy,
      },
      maker,
    };
  }

  /** The SHA-256 and size of the held bytes, read as a stream (never whole), or null when they are missing. */
  private async hashHeld(ready: Ready): Promise<{ sha256: string; byteLength: number } | null> {
    const stream = await this.storage.openRead(ready.revision.storageKey);
    if (!stream) return null;
    const hash = createHash('sha256');
    let byteLength = 0;
    for await (const chunk of stream) {
      hash.update(chunk);
      byteLength += chunk.byteLength;
    }
    return { sha256: hash.digest('hex'), byteLength };
  }

  /** The held bytes are there and are the bytes the revision names: 409 `original_missing` or `original_changed` otherwise. */
  private checkBytes(ready: Ready, held: { sha256: string; byteLength: number } | null): void {
    const details = { sourceId: ready.source.id, revisionId: ready.revision.id, sha256: ready.revision.original.sha256 };
    if (!held) {
      throw conflict('original_missing', 'The raw export of this version is recorded, but its bytes are missing from storage; nothing was changed', details);
    }
    if (held.sha256 !== ready.revision.original.sha256 || held.byteLength !== ready.revision.original.byteLength) {
      throw conflict('original_changed', 'The bytes POII holds of this raw export no longer match its SHA-256, so no readable copy is made from them; nothing was changed', details);
    }
  }
}
