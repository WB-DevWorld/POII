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

/** Whether any mark covers some of the text a block shows (one of its slices), so the block is drawn with a mark. */
export function blockHasMark(block: Pick<ReadingBlock, 'ranges'>, marks: readonly MarkLike[]): boolean {
  return block.ranges.some(([a, b]) => marks.some(m => m.endChar > m.startChar && m.startChar < b && m.endChar > a));
}

/** Fewest messages folded together; a single message without marks stays as it is. */
export const MIN_FOLD = 2;

export type Run<B> = { fold: false; block: B; at: number } | { fold: true; blocks: Array<{ block: B; at: number }> };

/**
 * The sketch "Reading a conversation, marks in place": every run of at least MIN_FOLD consecutive blocks that
 * `foldable` accepts becomes one fold; every other block stays as it is. `at` is a block's index in `blocks`, so a
 * folded block keeps the key and the offsets it has unfolded.
 */
export function foldRuns<B>(blocks: readonly B[], foldable: (block: B) => boolean): Array<Run<B>> {
  const runs: Array<Run<B>> = [];
  let pending: Array<{ block: B; at: number }> = [];
  const flush = () => {
    if (pending.length >= MIN_FOLD) runs.push({ fold: true, blocks: pending });
    else runs.push(...pending.map(p => ({ fold: false as const, ...p })));
    pending = [];
  };
  blocks.forEach((block, at) => {
    if (foldable(block)) return void pending.push({ block, at });
    flush();
    runs.push({ fold: false, block, at });
  });
  flush();
  return runs;
}

/** `?show=`: narrow the marks to one kind, or to those awaiting review. */
export const markFilters = ['decision', 'requirement', 'fact', 'question', 'waiting'] as const;
export type MarkFilter = (typeof markFilters)[number];

/** A filter from the query string; anything else shows every mark. */
export function filterParam(value: string | undefined): MarkFilter | undefined {
  return (markFilters as readonly string[]).includes(value ?? '') ? (value as MarkFilter) : undefined;
}

/** Whether a mark is one the filter keeps: its kind, or for `waiting` a record nobody has confirmed or rejected yet. */
export function matchesFilter(mark: { record: Pick<RecordSummary, 'kind' | 'reviewState'> }, filter: MarkFilter): boolean {
  return filter === 'waiting' ? mark.record.reviewState === 'candidate' : mark.record.kind === filter;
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

/** How many headings "In this document" lists at most; a longer outline leads on through the pages. */
export const OUTLINE_MAX = 60;

/** One heading of a document, for "In this document" (sketch 3): which block it is, its page, and the marks in its part. */
export type OutlineEntry = { at: number; level: number; depth: number; title: string; page: number; marks: number };

/** A heading's words for the outline: on one line, without the Markdown markers that the text keeps. */
export function headingTitle(raw: string): string {
  const flat = raw.replace(/\s+/g, ' ').replace(/^#{1,6}\s*/, '').replace(/\s+#+\s*$/, '').replace(/[*`]+/g, '').trim();
  if (!flat) return 'Untitled part';
  return flat.length > 80 ? `${flat.slice(0, 79).trimEnd()}…` : flat;
}

/**
 * A document's outline: its headings in order, each with the number of marks that start in its part (up to the next
 * heading of the same or a higher level, so a part counts the parts under it) and its depth under the top level
 * used. Only the top three levels are listed. Empty for a conversation, and for a document with fewer than two
 * headings, where an outline would not help.
 */
export function outlineOf(
  layout: { kind: string; blocks: readonly ReadingBlock[] },
  text: string,
  marks: readonly { startChar: number }[],
): OutlineEntry[] {
  if (layout.kind !== 'document') return [];
  const headings = layout.blocks.flatMap((b, at) => (b.type === 'heading' ? [{ b, at }] : []));
  if (headings.length < 2) return [];
  const top = Math.min(...headings.map(h => h.b.level));
  return headings
    .map(({ b, at }, i) => {
      const next = headings.slice(i + 1).find(h => h.b.level <= b.level);
      const end = next ? next.b.start : Number.POSITIVE_INFINITY;
      return {
        at,
        level: b.level,
        depth: b.level - top,
        title: headingTitle(shownText(text, b)),
        page: Math.floor(at / BLOCKS_PER_PAGE) + 1,
        marks: marks.filter(m => m.startChar >= b.start && m.startChar < end).length,
      };
    })
    .filter(e => e.depth <= 2)
    .slice(0, OUTLINE_MAX);
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `?mark=<evidence id>` or `?revision=<revision id>`: anything that is not an id is ignored. */
export function idParam(value: string | string[] | undefined): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  return v && ID.test(v) ? v.toLowerCase() : undefined;
}

/**
 * The mark that stands for a passage [start, end) in the text being read: one quoting exactly that passage, else the
 * shortest one around it. Undefined when no mark covers all of it.
 */
export function coveringMark<M extends MarkLike>(marks: readonly M[], start: number, end: number): M | undefined {
  const exact = marks.find(m => m.startChar === start && m.endChar === end);
  if (exact) return exact;
  let best: M | undefined;
  for (const m of marks) {
    if (m.startChar <= start && m.endChar >= end && (!best || m.endChar - m.startChar < best.endChar - best.startChar)) best = m;
  }
  return best;
}

/**
 * ADR-0015 §3: an action taken in the reading view goes back there, to the same mark, with its notice. The form
 * names the source (`readSource`) and optionally the revision, the mark, the import review batch (`readReview`) and
 * the marks filter in use (`readShow`). Only ids and known filters are taken, so the redirect can only ever lead to
 * a reading page. Null when the form did not come from the reading view.
 */
export function readingReturn(fd: Pick<FormData, 'get'>, notice: string, mark?: string | null): string | null {
  const field = (name: string) => {
    const value = fd.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };
  const source = field('readSource');
  if (!source || !ID.test(source)) return null;
  const query = new URLSearchParams();
  const revision = field('readRevision');
  if (revision && ID.test(revision)) query.set('revision', revision);
  const target = mark ?? field('readMark');
  if (target && ID.test(target)) query.set('mark', target);
  const review = field('readReview'); // ADR-0015 §4: back into the import review queue
  if (review && ID.test(review)) query.set('review', review);
  const show = filterParam(field('readShow')); // the marks filter in use (?show=), only a known one
  if (show) query.set('show', show);
  query.set('notice', notice);
  return `/sources/${source}/read?${query.toString()}${target && ID.test(target) ? `#mark-${target}` : ''}`;
}
