// The Reader at a passage given by characters (ADR-0023 §5): `/sources/<id>/read?start=<a>&end=<b>`, the same two
// numbers the details page takes (the web app's `spanHref`), so an old link can open the Reader at the same place.
// Pure, no React.
//
// The numbers are offsets in the raw revision text. The Reader does not show all of that text as text: a
// conversation's "### Message N · role · speaker · time" lines are drawn as message headings, the importer's "> "
// quote markers and a heading's "# " are layout, and blank lines are spacing (apps/api/src/domain/reading-layout.ts).
// A block lists the slices that are shown. So a passage is placed by cutting it against those slices:
//
// - what meets a slice is highlighted, exactly those characters and no others;
// - what falls on layout marks or blank space needs no words about it: nothing a person reads is left out;
// - what falls on a line naming the speaker is said on screen: that line is part of the passage and is not highlighted;
// - a passage with nothing to highlight still opens the nearest text, and the page says why;
// - a long text is read a page at a time (pages.ts readingPages): the passage opens the page it starts on, and
//   a passage running over the end of a page says so and leads on.
import type { ReadingBlock } from '../api.js';
import { pageOf, type ReadingPage } from './pages.js';

/** The longest name as written in the source that a record keeps (`StatedName`), in characters. Here so the browser needs no zod for it. */
export const STATED_NAME_MAX = 200;

export type Span = { start: number; end: number };

/** Reads `start`/`end` from search params; null when absent or invalid for this content. */
export function parseSpanParams(start: string | undefined, end: string | undefined, length: number): Span | null {
  if (start === undefined || end === undefined) return null;
  if (!/^\d+$/.test(start) || !/^\d+$/.test(end)) return null;
  const s = Number(start);
  const e = Number(end);
  if (e <= s || s >= length) return null;
  return { start: s, end: Math.min(e, length) };
}

/** 1-based line number that contains `offset`. */
export function lineOfOffset(content: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, content.length);
  for (let i = 0; i < limit; i++) {
    const ch = content.charCodeAt(i);
    if (ch === 10) line++;
    else if (ch === 13 && content.charCodeAt(i + 1) !== 10) line++;
  }
  return line;
}

/** `?start=&end=` as the Reader reads them. */
export type PassageRequest =
  | { asked: false }
  /** Asked for, but not a passage of this text: not two numbers, the end not after the start, or past the end of the text. */
  | { asked: true; span: null }
  /** `cut`: the link named an end past the end of the text; the passage stops where the text does. */
  | { asked: true; span: Span; cut: boolean };

/** Reads `start` and `end` by the details page's own rule (parseSpanParams), so both pages agree. */
export function passageRequest(start: string | undefined, end: string | undefined, length: number): PassageRequest {
  if (start === undefined && end === undefined) return { asked: false };
  const span = parseSpanParams(start, end, length);
  if (!span) return { asked: true, span: null };
  return { asked: true, span, cut: Number(end) > length };
}

/** A stretch of the passage that the Reader shows as text: `at` is its block's index in the layout. */
export type PassagePiece = { start: number; end: number; at: number };

export type PassagePlace = {
  span: Span;
  /** Every stretch of the passage shown as text, in order, over the whole text (all pages). */
  pieces: PassagePiece[];
  /** The page to open: the one the passage starts on, or the page asked for when part of the passage is on it. */
  page: number;
  /** The stretches on that page: what is highlighted. */
  here: PassagePiece[];
  /** Where the page scrolls to: the first highlighted character, or the nearest shown text when nothing is. Null: no text at all. */
  anchor: number | null;
  /** Nothing of the passage is shown as text; `anchor` is the nearest place. */
  near: boolean;
  /** Part of the passage is words the Reader draws as a message heading (the line naming the speaker), not as text. */
  speakerLine: boolean;
  /** The numbers of the messages holding a highlighted stretch, in order (empty for a document). */
  messages: number[];
  /** The page holding the part before this page's, and after it; null when there is none. */
  earlierPage: number | null;
  laterPage: number | null;
};

const WORD = /[\p{L}\p{N}]/u;

function cut(ranges: ReadonlyArray<readonly [number, number]>, span: Span, at: number, into: PassagePiece[]) {
  for (const [a, b] of ranges) {
    const start = Math.max(a, span.start);
    const end = Math.min(b, span.end);
    if (start < end) into.push({ start, end, at });
  }
}

/**
 * Places a passage of the raw text in the Reader's layout and pages. `wantedPage` is `?page=`, honoured only when
 * part of the passage is on that page (a link to "the rest of the passage" on the next page); otherwise the passage
 * opens where it starts.
 */
export function placePassage(
  blocks: readonly ReadingBlock[],
  text: string,
  pages: readonly ReadingPage[],
  span: Span,
  wantedPage?: number,
): PassagePlace {
  const pieces: PassagePiece[] = [];
  blocks.forEach((block, at) => cut(block.ranges, span, at, pieces));

  // What the passage holds besides its shown stretches. Only a line naming a speaker has words in it.
  let speakerLine = false;
  let cursor = span.start;
  for (const piece of [...pieces, { start: span.end, end: span.end, at: -1 }]) {
    if (piece.start > cursor && WORD.test(text.slice(cursor, piece.start))) speakerLine = true;
    cursor = Math.max(cursor, piece.end);
  }

  const messages = [...new Set(pieces.map(p => blocks[p.at]!).flatMap(b => (b.type === 'message' ? [b.index] : [])))];
  const onPage = (page: number) => {
    const found: PassagePiece[] = [];
    for (const part of pages[page - 1]?.parts ?? []) cut(part.block.ranges, span, part.at, found);
    return found;
  };

  if (!pieces.length) {
    // The nearest shown text: what follows the passage, else the last text before it.
    const shown = blocks.flatMap(b => b.ranges.filter(([a, b2]) => b2 > a));
    const after = shown.find(([a]) => a >= span.end);
    const nearest = after ?? shown[shown.length - 1];
    const anchor = nearest ? nearest[0] : null;
    return {
      span, pieces, page: anchor === null ? 1 : pageOf(pages, anchor), here: [], anchor, near: true, speakerLine, messages,
      earlierPage: null, laterPage: null,
    };
  }

  const first = pageOf(pages, pieces[0]!.start);
  const last = pageOf(pages, pieces[pieces.length - 1]!.end - 1);
  const wanted = wantedPage !== undefined && wantedPage >= first && wantedPage <= last && onPage(wantedPage).length ? wantedPage : first;
  const here = onPage(wanted);
  return {
    span, pieces, page: wanted, here, anchor: here[0]?.start ?? null, near: false, speakerLine, messages,
    earlierPage: wanted > first ? wanted - 1 : null,
    laterPage: wanted < last ? wanted + 1 : null,
  };
}
