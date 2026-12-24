// The Reader's pages (ADR-0015 §3): which part of a source's text each page shows. Pure. The API works the pages out and
// sends one at a time (`GET /v1/sources/:id/reading/page`), so a long source never travels whole to show a page of it;
// the web app draws the page with the same code's types.
import type { ReadingBlock } from '../api.js';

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
// rest of the reading view (menus, header, panes) comes on top; apps/web/test/page-weight.spec.ts measures whole pages.

/** The most a page of text weighs (PAGE_COSTS) before the rest goes on the next page. */
export const PAGE_WEIGHT = 45_000;

/** The same for a small page: the text beside a page of its raw export, the two together no heavier than one page. */
export const SMALL_PAGE_WEIGHT = 18_785;

/**
 * The most text that is not shown (blank lines, layout) between two blocks of a page. The API sends a page's text as one
 * stretch, from its first shown character to its last, so a long gap starts the next page rather than being sent.
 */
export const PAGE_GAP_MAX = 20_000;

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
    if (parts.length && block.start - end > PAGE_GAP_MAX) turn();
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

/** `flat` (its white space already single spaces) without the `#`s that may close a Markdown heading. One pass from the end. */
function withoutClosingMarkers(flat: string): string {
  const end = flat.endsWith(' ') ? flat.length - 1 : flat.length;
  let at = end;
  while (at > 0 && flat[at - 1] === '#') at -= 1;
  return at < end && flat[at - 1] === ' ' ? flat.slice(0, at - 1) : flat;
}

/** A heading's words for the outline: on one line, without the Markdown markers that the text keeps. */
export function headingTitle(raw: string): string {
  const flat = withoutClosingMarkers(raw.replace(/\s+/g, ' ').replace(/^#{1,6}\s*/, '')).replace(/[*`]+/g, '').trim();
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
