// ADR-0015 §6 and §8: writing a revision's passages (domain/passages.ts) and its normalised hash, and the backfill
// for revisions stored before passages existed (or restored from a backup, which carries no passages).
//
// A revision is "indexed" when its normalised_sha256 is set: the hash is written in the same transaction as the
// passages, both when a revision is created (SourcesService.create and addRevision) and by the backfill.
import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import { chunk, newId } from '../../common/util.js';
import { source, sourcePassage, sourceRevision } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { normalisedSha256 } from '../../domain/normalise.js';
import { cutPassages } from '../../domain/passages.js';

export interface RevisionToIndex {
  id: string;
  sourceId: string;
  workspaceId: string;
  contentText: string;
  /** The source's origin: it chooses the conversation reader, as in the reading view. */
  origin: Record<string, unknown>;
  createdByActorId: string;
}

/** Rows per INSERT: 12 parameters each, far below PostgreSQL's 65,535. */
const INSERT_ROWS = 500;

/** Inserts the passages of a revision that has none yet. Returns how many. */
export async function writePassages(exec: Exec, revision: RevisionToIndex): Promise<number> {
  const cuts = cutPassages(revision.contentText, revision.origin);
  for (const part of chunk(cuts, INSERT_ROWS)) {
    await exec.insert(sourcePassage).values(part.map(p => ({
      id: newId(), workspaceId: revision.workspaceId, sourceId: revision.sourceId, revisionId: revision.id, ordinal: p.ordinal,
      kind: p.kind, startChar: p.startChar, endChar: p.endChar, startLine: p.startLine, contentText: p.text, normalisedSha256: p.normalisedSha256,
      createdByActorId: revision.createdByActorId,
    })));
  }
  return cuts.length;
}

/** Indexes a stored revision again from scratch: its passages and its normalised hash. Run inside a transaction. */
export async function indexStoredRevision(exec: Exec, revision: RevisionToIndex): Promise<number> {
  await exec.delete(sourcePassage).where(eq(sourcePassage.revisionId, revision.id));
  const count = await writePassages(exec, revision);
  await exec.update(sourceRevision).set({ normalisedSha256: normalisedSha256(revision.contentText) })
    .where(eq(sourceRevision.id, revision.id));
  return count;
}

export interface BackfillOptions {
  /** Revisions listed per round; each is then indexed in its own transaction, so one large text at a time is in memory. */
  batchSize?: number;
  /** Checked before every revision; true ends the run early (the API is shutting down). */
  shouldStop?: () => boolean;
  log?: (event: Record<string, unknown>) => void;
}

export interface BackfillResult {
  /** Revisions indexed by this run. */
  revisions: number;
  passages: number;
  /** Revisions that failed; they stay unindexed and are tried again by the next run. */
  failed: number;
  stopped: boolean;
}

export const BACKFILL_BATCH_SIZE = 50;

/**
 * Indexes every revision that is not indexed yet, in bounded batches, oldest id first. Idempotent: an indexed
 * revision is never touched again, and a revision another run (the CLI and the API at once) indexes meanwhile is
 * skipped under its row lock. A revision that fails is logged and left for the next run.
 */
export async function backfillPassages(exec: Exec, options: BackfillOptions = {}): Promise<BackfillResult> {
  const { batchSize = BACKFILL_BATCH_SIZE, shouldStop = () => false, log = () => undefined } = options;
  const result: BackfillResult = { revisions: 0, passages: 0, failed: 0, stopped: false };
  let after: string | null = null;
  for (;;) {
    const batch = await exec.select({ id: sourceRevision.id }).from(sourceRevision)
      .where(and(isNull(sourceRevision.normalisedSha256), after ? gt(sourceRevision.id, after) : undefined))
      .orderBy(asc(sourceRevision.id)).limit(batchSize);
    if (!batch.length) break;
    for (const { id } of batch) {
      after = id;
      if (shouldStop()) {
        result.stopped = true;
        return result;
      }
      try {
        const passages = await exec.transaction(async tx => {
          const row = (await tx.select({
            id: sourceRevision.id, sourceId: sourceRevision.sourceId, contentText: sourceRevision.contentText,
            createdByActorId: sourceRevision.createdByActorId, workspaceId: source.workspaceId, origin: source.origin,
          }).from(sourceRevision).innerJoin(source, eq(source.id, sourceRevision.sourceId))
            .where(and(eq(sourceRevision.id, id), isNull(sourceRevision.normalisedSha256)))
            .for('update', { of: sourceRevision }))[0];
          return row ? indexStoredRevision(tx, row) : null;
        });
        if (passages === null) continue;
        result.revisions++;
        result.passages += passages;
      } catch (error) {
        result.failed++;
        log({ event: 'passages.backfill.revision_failed', revisionId: id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    log({ event: 'passages.backfill.progress', ...result });
  }
  return result;
}
