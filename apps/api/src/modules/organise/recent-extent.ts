// Owner decision 24 (2026-12-15): how far a person got in what they opened, for Home's "Where you stopped" ("Message
// 40 of 212", "Passage 5 of 9", "Page 3", "Question 4 in this chat"). Worked out when the list is read
// (`GET /v1/me/recent?extent=true`), from the item as it is now and the position the visit call kept: nothing more is
// stored for it, so no migration. Reads only, and only what the numbers need: a conversation's text is read to find
// its messages (as the Reader lays it out, domain/reading-layout.ts); any other text's passages are counted where they
// are kept (source_passage, ADR-0015 §6).
import type { OpenedKind, OpenedPosition, RecentExtent } from '@poii/contracts';
import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { chatTurn, recordEvidence, source, sourcePassage, sourceRevision } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { readingLayout } from '../../domain/reading-layout.js';

/** An item of the person's list that is still in the workspace, with the position kept for it. */
export interface ExtentWanted {
  kind: OpenedKind;
  id: string;
  position: OpenedPosition | null;
}

/** The key of an item in the answer of extentsOf. */
export const extentKey = (item: Pick<ExtentWanted, 'kind' | 'id'>) => `${item.kind}:${item.id}`;

/**
 * Which of a conversation's messages holds `char`, counted from 1: the last one that starts at or before it (a message
 * starts at its header line, so its text is in it), else the first (the title lines before the first message). Pure.
 */
export function messageAt(starts: readonly number[], char: number): number {
  let at = 0;
  for (const start of starts) {
    if (start > char) break;
    at++;
  }
  return Math.max(1, at);
}

/**
 * Which of `total` passages holds `char`, counted from 1, given how many end at or before it: the next one (a point
 * between two passages, on a blank line or a header, is where the next one begins), never past the last. Pure.
 */
export function passageAt(endedBefore: number, total: number): number {
  return Math.min(Math.max(1, endedBefore + 1), total);
}

/** The character a source's position points at: the open mark's start when it is in the current text, else the passage's start. */
function pointOf(
  position: OpenedPosition,
  mark: { revisionId: string | null; startChar: number } | undefined,
  current: { id: string; kind: string },
): number | null {
  // As the Reader shows marks (sources.service reading): those on this version; on a chat also those on an earlier
  // one, since every version of a chat starts with the one before, byte for byte (ADR-0020 §1).
  if (mark && mark.revisionId !== null && (mark.revisionId === current.id || current.kind === 'chat')) return mark.startChar;
  return position.startChar ?? null;
}

/**
 * How far the person got in each item: a chat at its newest question; a source at the message or passage its
 * position points at, or at its Reader page when the position names only a page. Null where nothing can be said
 * (see RecentItem.extent). `items` are in the workspace already (the caller looked them up there).
 */
export async function extentsOf(exec: Exec, workspaceId: string, items: readonly ExtentWanted[]): Promise<Map<string, RecentExtent | null>> {
  const out = new Map<string, RecentExtent | null>(items.map(i => [extentKey(i), null]));
  const chatIds = items.filter(i => i.kind === 'chat').map(i => i.id);
  const placed = items.filter((i): i is ExtentWanted & { position: OpenedPosition } => i.kind === 'source' && i.position !== null);
  const sourceIds = [...new Set(placed.map(i => i.id))];
  const markIds = [...new Set(placed.flatMap(i => (i.position.markId ? [i.position.markId] : [])))];

  const [turns, sources, currents, marks] = await Promise.all([
    chatIds.length
      ? exec.select({ chatId: chatTurn.chatId, n: count() }).from(chatTurn).where(inArray(chatTurn.chatId, chatIds)).groupBy(chatTurn.chatId)
      : [],
    sourceIds.length
      ? exec.select({ id: source.id, kind: source.kind, origin: source.origin }).from(source)
        .where(and(eq(source.workspaceId, workspaceId), inArray(source.id, sourceIds)))
      : [],
    sourceIds.length
      ? exec.selectDistinctOn([sourceRevision.sourceId], { sourceId: sourceRevision.sourceId, id: sourceRevision.id }).from(sourceRevision)
        .where(inArray(sourceRevision.sourceId, sourceIds)).orderBy(sourceRevision.sourceId, desc(sourceRevision.revisionNo))
      : [],
    markIds.length
      ? exec.select({ id: recordEvidence.id, sourceId: recordEvidence.sourceId, revisionId: recordEvidence.revisionId, locator: recordEvidence.locator })
        .from(recordEvidence).where(and(inArray(recordEvidence.id, markIds), inArray(recordEvidence.sourceId, sourceIds)))
      : [],
  ]);

  for (const t of turns) {
    const n = Number(t.n);
    if (n > 0) out.set(extentKey({ kind: 'chat', id: t.chatId }), { unit: 'turn', at: n, of: n });
  }

  const sourceById = new Map(sources.map(s => [s.id, s]));
  const currentOf = new Map(currents.map(r => [r.sourceId, r.id]));
  const markById = new Map(marks.flatMap(m => {
    const start = (m.locator as { startChar?: unknown }).startChar;
    return typeof start === 'number' && Number.isInteger(start) && start >= 0 && m.sourceId
      ? [[m.id, { sourceId: m.sourceId, revisionId: m.revisionId, startChar: start }] as const]
      : [];
  }));

  await Promise.all(placed.map(async item => {
    const src = sourceById.get(item.id);
    const revisionId = currentOf.get(item.id);
    if (!src || !revisionId) return;
    const mark = item.position.markId ? markById.get(item.position.markId) : undefined;
    const char = pointOf(item.position, mark?.sourceId === item.id ? mark : undefined, { id: revisionId, kind: src.kind });
    if (char === null) {
      if (item.position.page !== undefined) out.set(extentKey(item), { unit: 'page', at: item.position.page, of: null });
      return;
    }
    const [counted] = await exec.select({
      total: count(),
      messages: sql<number>`count(*) filter (where ${sourcePassage.kind} = 'message')`.mapWith(Number),
      endedBefore: sql<number>`count(*) filter (where ${sourcePassage.endChar} <= ${char})`.mapWith(Number),
    }).from(sourcePassage).where(eq(sourcePassage.revisionId, revisionId));
    const total = Number(counted?.total ?? 0);
    if (!total) return; // not cut into passages yet (the backfill does it), or no text to cut
    if (counted!.messages > 0) {
      // A conversation: its messages as the Reader shows them, from the text itself (a long message is several passages).
      const [text] = await exec.select({ contentText: sourceRevision.contentText }).from(sourceRevision).where(eq(sourceRevision.id, revisionId));
      const layout = readingLayout(text?.contentText ?? '', (src.origin ?? {}) as Record<string, unknown>);
      const starts = layout.blocks.flatMap(b => (b.type === 'message' ? [b.start] : []));
      if (layout.kind === 'conversation' && starts.length) {
        out.set(extentKey(item), { unit: 'message', at: messageAt(starts, char), of: starts.length });
        return;
      }
    }
    out.set(extentKey(item), { unit: 'passage', at: passageAt(counted!.endedBefore, total), of: total });
  }));
  return out;
}
