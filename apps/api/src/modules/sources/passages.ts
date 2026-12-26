// ADR-0015 §6 and §8: writing a revision's passages (domain/passages.ts) and its normalised hash, and the backfill
// for revisions stored before passages existed (or restored from a backup, which carries no passages).
//
// A revision is "indexed" when its normalised_sha256 is set: the hash is written in the same transaction as the
// passages, both when a revision is created (SourcesService.create and addRevision) and by the backfill.
//
// A file that is not text (ADR-0025) is cut by its map, as the reading view lays it out: its passages are the blocks of
// its pages, sheets and slides, and none reads its text as Markdown or as a conversation. The backfill (after a restore,
// which carries the map) reads the map again, so a restored file has the passages it had.
import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import { failureFacts } from '../../common/background-failure.js';
import { chunk, newId } from '../../common/util.js';
import { source, sourceIdentifier, sourcePassage, sourceRevision } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { normalisedSha256 } from '../../domain/normalise.js';
import { identifiersOf } from '../../domain/identifiers.js';
import { cutPassages, PASSAGE_MAX_CHARS } from '../../domain/passages.js';
import type { MapPart } from '../../domain/reading-layout.js';
import { revisionPartsOf } from './sources.repository.js';

export interface RevisionToIndex {
  id: string;
  sourceId: string;
  workspaceId: string;
  contentText: string;
  /** The source's origin: it chooses the conversation reader, as in the reading view. */
  origin: Record<string, unknown>;
  /** The source's title (recognition level 5 pairs it with an author). */
  title: string;
  createdByActorId: string;
  /** ADR-0025 §3: the map of a revision that is a file that is not text (an empty list for one with no parts); absent otherwise. */
  parts?: readonly MapPart[] | null;
}

/** Importers of conversations: what they store is a conversation even where its text does not read as one. */
const CONVERSATION_ORIGINS = new Set(['chatgpt-export', 'claude-export', 'claude-code-hook']);

/** Rows per INSERT: 12 parameters each, far below PostgreSQL's 65,535. */
const INSERT_ROWS = 500;

/** Inserts the passages and identifiers (recognition level 5) of a revision that has none yet. Returns how many passages. */
export async function writePassages(exec: Exec, revision: RevisionToIndex): Promise<number> {
  const cuts = cutPassages(revision.contentText, revision.origin, PASSAGE_MAX_CHARS, revision.parts);
  const identifiers = identifiersOf({
    title: revision.title, origin: revision.origin, text: revision.contentText,
    conversation: cuts.some(c => c.kind === 'message') || CONVERSATION_ORIGINS.has(String(revision.origin.importedFrom ?? '')),
  });
  if (identifiers.length) {
    await exec.insert(sourceIdentifier).values(identifiers.map(i => ({
      workspaceId: revision.workspaceId, sourceId: revision.sourceId, revisionId: revision.id, kind: i.kind, value: i.value,
    }))).onConflictDoNothing();
  }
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
  await exec.delete(sourceIdentifier).where(eq(sourceIdentifier.revisionId, revision.id));
  const count = await writePassages(exec, revision);
  await exec.update(sourceRevision).set({ normalisedSha256: normalisedSha256(revision.contentText) })
    .where(eq(sourceRevision.id, revision.id));
  return count;
}

async function hasNewerRevision(exec: Exec, sourceId: string, revisionNo: number): Promise<boolean> {
  const newer = await exec.select({ id: sourceRevision.id }).from(sourceRevision)
    .where(and(eq(sourceRevision.sourceId, sourceId), gt(sourceRevision.revisionNo, revisionNo))).limit(1);
  return newer.length > 0;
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
            createdByActorId: sourceRevision.createdByActorId, workspaceId: source.workspaceId, origin: source.origin, title: source.title,
            kind: source.kind, revisionNo: sourceRevision.revisionNo, readState: sourceRevision.readState,
          }).from(sourceRevision).innerJoin(source, eq(source.id, sourceRevision.sourceId))
            .where(and(eq(sourceRevision.id, id), isNull(sourceRevision.normalisedSha256)))
            .for('update', { of: sourceRevision }))[0];
          if (!row) return null;
          // ADR-0020 §1: of an Ask POII chat only the newest revision keeps passages (it holds every earlier one unchanged).
          if (row.kind === 'chat' && await hasNewerRevision(tx, row.sourceId, row.revisionNo)) {
            await tx.update(sourceRevision).set({ normalisedSha256: normalisedSha256(row.contentText) }).where(eq(sourceRevision.id, row.id));
            return 0;
          }
          // ADR-0025: a file is cut by its map, as when it was brought in.
          const parts = row.readState === null ? undefined : await revisionPartsOf(tx, row.workspaceId, row.id);
          return indexStoredRevision(tx, { ...row, parts });
        });
        if (passages === null) continue;
        result.revisions++;
        result.passages += passages;
      } catch (error) {
        result.failed++;
        // Never the message: a failed insert's message quotes its parameters, the passage text among them.
        log({ event: 'passages.backfill.revision_failed', revisionId: id, ...failureFacts(error) });
      }
    }
    log({ event: 'passages.backfill.progress', ...result });
  }
  return result;
}
