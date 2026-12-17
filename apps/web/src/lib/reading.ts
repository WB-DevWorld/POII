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

// ----- Pages by size (ADR-0015 §3 and Targets: reading-view HTML ≤ 100 KB before long content is paged in) -----
//
// A long source is read a page at a time, and a page is filled by size, not by a number of blocks: a few very long
// messages are spread over pages as readily as many short ones, and a block longer than a page is shown in parts,
// cut between words. Nothing is moved or rewritten: a part is the block with only some of its slices, the slice at
// the cut split in two, so every offset stays what it was and a mark or a selection maps to the text as before.
//
// A page is weighed in the bytes it adds to the response, an estimate. Next sends a page twice, as HTML and again as
// the data React takes it over with, so each character of text counts in both (more for characters either copy
// escapes, and for those UTF-8 spells in several bytes), and so does the markup around it: each message, paragraph,
// line, styled run and mark (PAGE_COSTS), a mark with its row in the list of marks, which pages with the text. The
// rest of the reading view (menus, header, panes) comes on top; test/page-weight.spec.ts measures whole pages.

/** The most a page of text weighs (PAGE_COSTS) before the rest goes on the next page. */
export const PAGE_WEIGHT = 45_000;

/** What each element of the text adds to the response, HTML and React's data together, in bytes (measured 2026-12-03). */
export const PAGE_COSTS = {
  /** A paragraph, heading or note. */
  block: 150,
  /** A message, with the line saying who wrote it and when (and twice the speaker's name). */
  message: 800,
  /** A line of a block: its `data-o` span and the line break. */
  line: 100,
  /** A Markdown run (`**`, `code`, a fence line, lib/markdown.ts): one more span, with its class. */
  styled: 160,
  /** A mark, where it starts: its label, a link naming the record, and its row in the list of marks (and its title four times). */
  mark: 2700,
  /** Each line a mark runs through: the `<mark>` around its piece of the line. */
  marked: 500,
} as const;

/** A block shown on a page: all of it, or, when it is longer than a page, some of its slices. */
export type PagePart = {
  /** The block's index in the layout. */
  at: number;
  /** The block with only the slices shown on this page (its `start` and `end` stay the whole block's). */
  block: ReadingBlock;
  /** The block began on an earlier page. */
  continued: boolean;
  /** The block goes on on the next page. */
  continues: boolean;
};

export type ReadingPage = {
  /** The first offset this page answers for: a passage starting from here to the next page's start opens here. */
  start: number;
  parts: PagePart[];
};

/** What weighing a page needs to know of a mark: where it is, and the title its label carries. */
type WeighedMark = { startChar: number; endChar: number; record: { title: string } };

/** One UTF-16 code unit of text, in bytes, in the HTML and in React's inline data together. */
function charWeight(code: number): number {
  if (code >= 0x80) return code < 0x800 ? 4 : code >= 0xd800 && code <= 0xdfff ? 4 : 6; // UTF-8: 2, 4 a pair, 3
  switch (code) {
    case 0x22: // " : &quot; and \\\"
    case 0x3c: // < : &lt; and \u003c
    case 0x3e: // > : &gt; and \u003e
      return 10;
    case 0x26: // & : &amp; and \u0026
      return 11;
    case 0x27: // ' : &#x27;
      return 7;
    case 0x5c: // \ : \\\\
      return 5;
    default:
      return code < 0x20 ? 14 : 2; // other control characters are escaped as \u00XX in the data
  }
}

function utf8Bytes(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) n += charWeight(s.charCodeAt(i)) >> 1;
  return n;
}

/** How many of the sorted `values` are below `limit`. */
function below(values: readonly number[], limit: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid]! < limit) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Weighs lines of `text` with the markup the reading view puts around them, and finds where to cut a long one. */
function weigher(text: string, styled: readonly { start: number }[], marks: readonly WeighedMark[]) {
  const real = marks.filter(m => m.endChar > m.startChar);
  // Markup that starts at one offset: a Markdown run, or a mark's label.
  const points = [
    ...styled.map(r => [r.start, PAGE_COSTS.styled] as const),
    ...real.map(m => [m.startChar, PAGE_COSTS.mark + 4 * utf8Bytes(m.record.title)] as const),
  ].sort((x, y) => x[0] - y[0]);
  const at = points.map(p => p[0]);
  const sums = [0];
  for (const p of points) sums.push(sums[sums.length - 1]! + p[1]);
  const starts = real.map(m => m.startChar).sort((x, y) => x - y);
  const ends = real.map(m => m.endChar).sort((x, y) => x - y);
  /** A line's own markup, and a `<mark>` for each mark it meets (begun before b, not ended by a). */
  const base = (a: number, b: number) => PAGE_COSTS.line + (below(starts, b) - below(ends, a + 1)) * PAGE_COSTS.marked;
  /** Where to cut [a, b) at or short of c: after a space near c, outside every mark when it can be (fit). */
  const cut = (a: number, c: number, b: number): number => {
    const floor = a + Math.ceil((c - a) / 2);
    const near = real.filter(m => m.startChar < c && m.endChar > floor);
    const space = (j: number) => /\s/.test(text[j - 1]!) && !/\s/.test(text[j] ?? '');
    for (const outsideMarks of [true, false]) {
      for (let j = c; j > floor; j--) {
        if (space(j) && (!outsideMarks || !near.some(m => m.startChar < j && m.endChar > j))) return j;
      }
    }
    const code = text.charCodeAt(c - 1);
    if (code < 0xd800 || code > 0xdbff) return c;
    return c - 1 > a ? c - 1 : Math.min(c + 1, b); // not between the two halves of a pair
  };

  return {
    /** What showing [a, b) as one line weighs. */
    line(a: number, b: number): number {
      let w = base(a, b) + sums[below(at, b)]! - sums[below(at, a)]!;
      for (let i = a; i < b; i++) w += charWeight(text.charCodeAt(i));
      return w;
    },
    /**
     * How much of [a, b) fits in `room`: all of it (`end` is b, and `weight` what it weighs), or up to a cut: as far
     * as `room` reaches, then back to just after a space, outside every mark when it can be, within the last half of
     * that; never between the two halves of a surrogate pair. Always past a, so every part shows something. Only
     * the characters up to the cut are weighed, so a very long line is weighed once in all, not once a page.
     */
    fit(a: number, b: number, room: number): { end: number; weight: number } {
      let w = base(a, b);
      let p = below(at, a);
      let c = a;
      while (c < b) {
        let next = charWeight(text.charCodeAt(c));
        while (p < at.length && at[p] === c) next += points[p++]![1];
        if (w + next > room) break;
        w += next;
        c++;
      }
      if (c >= b || (c === a && a + 1 === b)) return { end: b, weight: w };
      return { end: cut(a, Math.max(c, a + 1), b), weight: room };
    },
  };
}

/**
 * The pages of a text: blocks in order, a page filled up to `budget` (PAGE_WEIGHT, see PAGE_COSTS); a block that
 * does not fit on what is left of a page starts the next one, and a block longer than a page is cut into parts, one
 * a page. `styled` are the Markdown runs (lib/markdown.ts markdownSpans) and `marks` the marks drawn in the text, so a
 * page with much styling or many marks holds less text. Always at least one page.
 */
export function readingPages(
  blocks: readonly ReadingBlock[],
  text: string,
  marks: readonly WeighedMark[] = [],
  styled: readonly { start: number }[] = [],
  budget: number = PAGE_WEIGHT,
): ReadingPage[] {
  const w = weigher(text, styled, marks);
  const pages: ReadingPage[] = [];
  let parts: PagePart[] = [];
  let used = 0;
  let start = 0;
  /** The end of what the page shows so far: where the next page's offsets begin. */
  let end = 0;
  const turn = () => {
    if (!parts.length) return;
    pages.push({ start, parts });
    parts = [];
    used = 0;
    start = end;
  };

  blocks.forEach((block, at) => {
    const head = block.type === 'message' ? PAGE_COSTS.message + 2 * utf8Bytes(block.speaker) : PAGE_COSTS.block;
    const lines = block.ranges.map(([a, b]) => w.line(a, b));
    const weight = lines.reduce((sum, l) => sum + l, head);
    if (weight <= budget) {
      if (used + weight > budget) turn();
      parts.push({ at, block, continued: false, continues: false });
      used += weight;
      end = block.end;
      return;
    }

    // Longer than a page: in parts. Little room left on this page: begin on the next one.
    if (budget - used < budget / 4) turn();
    let ranges: Array<[number, number]> = [];
    let continued = false;
    const part = (continues: boolean) => {
      parts.push({ at, block: { ...block, ranges }, continued, continues });
      end = continues ? ranges[ranges.length - 1]![1] : block.end;
      continued = true;
      ranges = [];
    };
    used += head;
    block.ranges.forEach(([a, b], i) => {
      if (used + lines[i]! <= budget || a === b) {
        ranges.push([a, b]);
        used += lines[i]!;
        return;
      }
      for (let s = a; ; ) {
        const room = budget - used;
        if (room < budget / 8 && (ranges.length || parts.length)) {
          // Too little room for a useful piece of this line: it goes on on the next page.
          if (ranges.length) part(true);
          turn();
          used = head;
          continue;
        }
        const { end: cut, weight } = w.fit(s, b, room);
        ranges.push([s, cut]);
        used += weight;
        if (cut === b) return;
        part(true);
        turn();
        used = head;
        s = cut;
      }
    });
    part(false);
  });
  turn();
  return pages.length ? pages : [{ start: 0, parts: [] }];
}

/** The 1-based page a passage starting at `offset` opens: the last page starting at or before it. */
export function pageOf(pages: readonly ReadingPage[], offset: number): number {
  return Math.max(1, below(pages.map(p => p.start), offset + 1));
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
 * used, and the page it is on (`pages`, readingPages). Only the top three levels are listed. Empty for a conversation,
 * and for a document with fewer than two headings, where an outline would not help.
 */
export function outlineOf(
  layout: { kind: string; blocks: readonly ReadingBlock[] },
  text: string,
  marks: readonly { startChar: number }[],
  pages: readonly ReadingPage[],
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
        page: pageOf(pages, b.start),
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
