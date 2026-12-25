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

/**
 * The marks whose last words a block shows: the block their tag ends in, so each is counted once, and only where its
 * words are on this page.
 */
export function waitingIn<M extends MarkLike>(block: Pick<ReadingBlock, 'ranges'>, marks: readonly M[]): M[] {
  const from = block.ranges[0]?.[0];
  const to = block.ranges[block.ranges.length - 1]?.[1];
  if (from === undefined || to === undefined) return [];
  return marks.filter(m => m.endChar > from && m.endChar <= to && blockHasMark(block, [m]));
}

/** The line POII's importer writes under the title of a conversation (apps/api conversation-import/render.ts). */
const IMPORT_LINE = /^Imported conversation\. Provider: [^\n]+\. Origin key: \S+\. Messages: \d+\. Order: [^\n]+$/;

/**
 * How many of a page's first blocks POII's importer wrote above an imported conversation: its title again, and the
 * line naming the provider, the origin key and the order. 0 unless it is exactly those two, whole, before the first
 * message, in a source the importer made: anything else is the source's own words and stays in the text.
 */
export function importPreamble(
  view: { source: { kind: string }; format: string },
  shown: ReadonlyArray<{ at: number; block: ReadingBlock; continued: boolean; continues: boolean }>,
  slice: (start: number, end: number) => string,
): number {
  if (view.source.kind !== 'import' || view.format !== 'conversation_import') return 0;
  const [title, line, first] = shown;
  if (title?.at !== 0 || title.block.type !== 'heading' || line?.block.type !== 'note' || (first && first.block.type !== 'message')) return 0;
  if (title.continues || line.continued || line.continues) return 0;
  return IMPORT_LINE.test(line.block.ranges.map(([a, b]) => slice(a, b)).join('\n')) ? 2 : 0;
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

// ----- Pages by size -----
// Worked out in packages/contracts/src/reader (pages.ts), which the API and this app share.
export {
  OUTLINE_MAX, PAGE_COSTS, PAGE_WEIGHT, headingTitle, outlineOf, pageOf, pageParam, readingPages, shownText,
  type OutlineEntry, type PagePart, type ReadingPage,
} from '@poii/contracts/reader';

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
 * the marks filter in use (`readShow`), and the panel's "Details" when the form is in it (`readPanel`, then the page
 * opens at the panel). Only ids and known values are taken, so the redirect can only ever lead to a reading page.
 * Null when the form did not come from the reading view.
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
  const details = field('readPanel') === 'details'; // a form in the panel's "Details" (components/ReaderDetails.tsx)
  if (details) query.set('panel', 'details');
  query.set('notice', notice);
  return `/sources/${source}/read?${query.toString()}${target && ID.test(target) ? `#mark-${target}` : details ? '#reader-panel' : ''}`;
}
