// The Reader at a passage given by characters (ADR-0023 §5): `/sources/<id>/read?start=<a>&end=<b>`, the same two
// numbers the details page takes (`spanHref` in lib/offsets.ts), so an old link can open the Reader at the same place.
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
// - a long text is read a page at a time (lib/reading.ts readingPages): the passage opens the page it starts on, and
//   a passage running over the end of a page says so and leads on.
import type { ReadingBlock } from '@poii/contracts';
import { parseSpanParams, type Span } from './offsets';
import { pageOf, type ReadingPage } from './reading';

/** `?start=&end=` as the Reader reads them. */
export type PassageRequest =
  | { asked: false }
  /** Asked for, but not a passage of this text: not two numbers, the end not after the start, or past the end of the text. */
  | { asked: true; span: null }
  /** `cut`: the link named an end past the end of the text; the passage stops where the text does. */
  | { asked: true; span: Span; cut: boolean };

/** Reads `start` and `end` by the details page's own rule (lib/offsets.ts parseSpanParams), so both pages agree. */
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

/** Whether the highlighted words are the whole passage, on one page: nothing to explain. */
export function passageExact(place: PassagePlace, cutAtEnd: boolean): boolean {
  return !place.near && !place.speakerLine && !cutAtEnd && place.earlierPage === null && place.laterPage === null;
}

/**
 * What to say, in plain words, when the passage cannot be shown exactly as the link names it. Empty when it can.
 * The parts on other pages are said by the page itself, with their links.
 */
export function passageNotes(place: PassagePlace, cutAtEnd: boolean): string[] {
  const notes: string[] = [];
  if (place.near) {
    if (place.anchor === null) notes.push('This version has no text to show it in.');
    else if (place.speakerLine) {
      notes.push('The passage is a line that names who is speaking. The Reader shows such a line as the heading of a message, not as text, so nothing is highlighted. The text next to it is marked “Nearest place”.');
    } else {
      notes.push('The passage holds no words: it is blank space or layout marks in the stored text, so nothing is highlighted. The text next to it is marked “Nearest place”.');
    }
  } else if (place.speakerLine) {
    const [from, to] = [place.messages[0], place.messages[place.messages.length - 1]];
    notes.push(
      place.messages.length > 1
        ? `The passage runs from message ${from} into message ${to}. The lines between them that name who is speaking are part of it; the Reader shows those as message headings, so they are not highlighted.`
        : 'Part of the passage is a line that names who is speaking. The Reader shows that line as the heading of the message, so it is not highlighted.',
    );
  }
  if (cutAtEnd) notes.push('The link names more text than this version holds; the passage is shown up to the end of the text.');
  return notes;
}

/** Where the passage is, for the notice: "in message 3", "in messages 3 to 5", or nothing for a document. */
export function passageWhere(place: PassagePlace): string {
  if (!place.messages.length) return '';
  const [from, to] = [place.messages[0], place.messages[place.messages.length - 1]];
  return from === to ? `in message ${from}` : `in messages ${from} to ${to}`;
}
