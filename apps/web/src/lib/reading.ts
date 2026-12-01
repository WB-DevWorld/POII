// The reading view (ADR-0015 §3): turning the API's layout and marks into what is shown. Pure, no React.
//
// A block lists [start, end) slices of the raw revision text; a mark is a record's quoted passage
// [startChar, endChar) in the same text. Each slice is cut wherever a mark starts or ends, so every piece is
// either plain text or covered by one or more marks. Nothing is ever taken from anywhere but the raw text, so
// what is highlighted is exactly what the record quotes.
import type { ReadingBlock, ReadingMark, RecordSummary } from '@poii/contracts';

export type Piece = { start: number; end: number; marks: string[] };

type MarkLike = Pick<ReadingMark, 'evidenceId' | 'startChar' | 'endChar'>;

/** Cuts [start, end) wherever a mark starts or ends; each piece lists the marks covering it (by evidence id). */
export function piecesOf([start, end]: readonly [number, number], marks: readonly MarkLike[]): Piece[] {
  if (end <= start) return [{ start, end: start, marks: [] }];
  const touching = marks.filter(m => m.startChar < end && m.endChar > start && m.endChar > m.startChar);
  const cuts = new Set<number>([start, end]);
  for (const m of touching) {
    if (m.startChar > start) cuts.add(m.startChar);
    if (m.endChar < end) cuts.add(m.endChar);
  }
  const points = [...cuts].sort((a, b) => a - b);
  const pieces: Piece[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    pieces.push({ start: a, end: b, marks: touching.filter(m => m.startChar <= a && m.endChar >= b).map(m => m.evidenceId) });
  }
  return pieces;
}

/** Of several marks on one piece, the one to show: the shortest passage is the most specific. */
export function primaryMark<M extends MarkLike>(ids: readonly string[], byId: ReadonlyMap<string, M>): M | undefined {
  let best: M | undefined;
  for (const id of ids) {
    const m = byId.get(id);
    if (m && (!best || m.endChar - m.startChar < best.endChar - best.startChar)) best = m;
  }
  return best;
}

/**
 * The state a mark shows, in plain words (ADR-0014). Derived from the record, never stored:
 * replaced = confirmed and a confirmed successor exists; a successor still awaiting review does not replace it.
 */
export type MarkState = 'candidate' | 'confirmed' | 'replaced' | 'rejected';
export function markStateOf(record: Pick<RecordSummary, 'reviewState' | 'supersededByReviewState'>): MarkState {
  if (record.reviewState === 'confirmed' && record.supersededByReviewState === 'confirmed') return 'replaced';
  return record.reviewState;
}

/** Most a quoted passage can hold (the locator's excerpt limit). Shared by the server page and the selection bar. */
export const MAX_PASSAGE = 4000;

/** Blocks per page of a long conversation or document. Each page is rendered on its own (ADR-0015 §3 and §7). */
export const BLOCKS_PER_PAGE = 120;

export function pageCount(blocks: readonly ReadingBlock[]): number {
  return Math.max(1, Math.ceil(blocks.length / BLOCKS_PER_PAGE));
}

/** 1-based page holding the block that contains `offset`; the first page when none does. */
export function pageOf(blocks: readonly ReadingBlock[], offset: number): number {
  const i = blocks.findIndex(b => b.start <= offset && offset <= b.end);
  return i < 0 ? 1 : Math.floor(i / BLOCKS_PER_PAGE) + 1;
}

/** A page number from the query string, clamped to the pages that exist. */
export function pageParam(value: string | undefined, pages: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, pages) : 1;
}

/** The text a reader sees for a block: its slices of the raw text, joined by line breaks. */
export function shownText(text: string, block: Pick<ReadingBlock, 'ranges'>): string {
  return block.ranges.map(([s, e]) => text.slice(s, e)).join('\n');
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `?mark=<evidence id>` or `?revision=<revision id>`: anything that is not an id is ignored. */
export function idParam(value: string | string[] | undefined): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  return v && ID.test(v) ? v.toLowerCase() : undefined;
}
