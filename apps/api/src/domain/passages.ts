// ADR-0015 §6 and §8: a revision cut into passages, the unit of search and of recognition level 4. Pure.
//
// One passage per block of the reading layout (domain/reading-layout.ts): a message of a conversation, or a heading,
// paragraph or note of a document. A block longer than PASSAGE_MAX_CHARS is cut into several passages, at a blank
// line if there is one, else at a line break, else after a sentence, else after a space, else (one long word) at the
// limit without splitting a surrogate pair. Message header lines, the quote markers of the conversation importer and
// blank lines are in no passage; every other shown character (white space at a cut aside) is in exactly one.
//
// Offsets are UTF-16 code units of the stored text, like every locator: `text.slice(startChar, endChar)` of the
// revision is exactly the passage's `text`. A passage's normalised hash is taken over what a reader sees (the
// block's slices within the passage, joined by line breaks; see readingLayout), so a message quoted by the importer
// hashes like the same words pasted plainly as one paragraph.
import { normalisedSha256 } from './normalise.js';
import { readingLayout, type MapPart, type Range, type ReadingBlock } from './reading-layout.js';

/** The longest passage, in UTF-16 code units. Small enough that a passage's tsvector is far below PostgreSQL's 1 MB. */
export const PASSAGE_MAX_CHARS = 2000;

/**
 * Recognition level 4 compares only messages and paragraphs at least this long (UTF-16 code units of the stored
 * passage): short ones such as "Yes, go ahead." recur everywhere and say nothing about where a text came from.
 * Headings are labels, and notes are an importer's or hook's own lines (the same in every capture).
 */
export const MIN_COMPARED_PASSAGE_CHARS = 40;
export const COMPARED_PASSAGE_KINDS: ReadonlyArray<ReadingBlock['type']> = ['message', 'paragraph'];

export interface PassageCut {
  /** 0, 1, 2 … in text order. */
  ordinal: number;
  /** The reading-layout block it comes from. */
  kind: ReadingBlock['type'];
  startChar: number;
  endChar: number;
  /** 1-based line of startChar. */
  startLine: number;
  /** Exactly the stored text from startChar to endChar. */
  text: string;
  normalisedSha256: string;
}

const isSpace = (ch: string | undefined) => ch !== undefined && /\s/u.test(ch);
const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

// Where to cut a long block, best first. Each pattern's match ends where the next piece starts.
const BREAKS: RegExp[] = [
  /\n[ \t>]*\r?\n/g, // a blank line (an empty quoted line ">" counts)
  /\n/g, // a line break
  /[.!?…。！？]["'”’)\]]*[ \t]+/gu, // the end of a sentence
  /[ \t]+/g, // a space
];

/** Where the piece that starts at `start` ends: the last good break after the middle of the allowed length. */
function cutPoint(text: string, start: number, max: number): number {
  const limit = start + max;
  const floor = start + Math.floor(max / 2);
  const window = text.slice(floor, limit);
  for (const pattern of BREAKS) {
    let end = -1;
    pattern.lastIndex = 0;
    for (let m = pattern.exec(window); m; m = pattern.exec(window)) {
      end = m.index + m[0].length;
    }
    if (end > 0) return floor + end;
  }
  // One long word: cut at the limit, never between the two halves of a surrogate pair.
  return isHighSurrogate(text.charCodeAt(limit - 1)) ? limit - 1 : limit;
}

/**
 * The parts of [from, to) that a reader sees: the block's ranges (in text order, searched from ranges[first]) cut to
 * [from, to), empty ones inside included (a blank line of a message), with white space trimmed at both ends.
 */
function shownParts(text: string, ranges: Range[], first: number, from: number, to: number): Range[] {
  const parts: Range[] = [];
  for (let i = first; i < ranges.length && ranges[i]![0] < to; i++) {
    const [s, e] = ranges[i]!;
    const a = Math.max(s, from);
    const b = Math.min(e, to);
    if (b > a || (s === e && s >= from)) parts.push([a, Math.max(a, b)]);
  }
  while (parts.length) {
    const head = parts[0]!;
    while (head[0] < head[1] && isSpace(text[head[0]])) head[0]++;
    if (head[0] < head[1]) break;
    parts.shift();
  }
  while (parts.length) {
    const tail = parts[parts.length - 1]!;
    while (tail[1] > tail[0] && isSpace(text[tail[1] - 1])) tail[1]--;
    if (tail[1] > tail[0]) break;
    parts.pop();
  }
  return parts;
}

/**
 * The passages of one revision's text. `origin` is the source's origin; like readingLayout it only chooses which
 * conversation reader is tried first. `parts`: the map of a file that is not text, as readingLayout takes it, so a
 * file's passages are the blocks of its map (none crosses a page, sheet or slide; ADR-0025 §6) and none reads its text
 * as Markdown or as a conversation. Deterministic: the same text, origin and map always give the same passages.
 */
export function cutPassages(
  text: string, origin: Record<string, unknown> = {}, max = PASSAGE_MAX_CHARS, parts?: readonly MapPart[] | null,
): PassageCut[] {
  if (max < 2) throw new Error('A passage holds at least two characters');
  const passages: PassageCut[] = [];
  // Lines are counted incrementally: passages come in text order.
  let lineFrom = 0;
  let line = 1;
  const lineOf = (offset: number) => {
    for (; lineFrom < offset; lineFrom++) if (text.charCodeAt(lineFrom) === 10) line++;
    return line;
  };
  for (const block of readingLayout(text, origin, parts).blocks) {
    const ranges = block.ranges;
    const shown = ranges.filter(([s, e]) => e > s);
    if (!shown.length) continue;
    const blockEnd = shown[shown.length - 1]![1];
    let start = shown[0]![0];
    let first = 0;
    while (start < blockEnd) {
      const end = blockEnd - start > max ? cutPoint(text, start, max) : blockEnd;
      while (ranges[first]![1] <= start) first++;
      const parts = shownParts(text, ranges, first, start, end);
      if (parts.length) {
        const startChar = parts[0]![0];
        const endChar = parts[parts.length - 1]![1];
        passages.push({
          ordinal: passages.length,
          kind: block.type,
          startChar,
          endChar,
          startLine: lineOf(startChar),
          text: text.slice(startChar, endChar),
          normalisedSha256: normalisedSha256(parts.map(([s, e]) => text.slice(s, e)).join('\n')),
        });
      }
      start = end;
    }
  }
  return passages;
}
