// ADR-0025 §3: where a span of a file's text layer lies in the file (a page, a sheet's cells, a slide or its notes, a
// paragraph under its heading), worked out from the revision's map (source_revision_part). Pure. A text source has no
// map and no place. Offsets are UTF-16 code units of the revision text, like every locator's.
//
// The API's one implementation of the place rules: every place the API stores or answers with is worked out here.
// fixtures/place-agreement.json holds the places of 9,661 spans of the invented file fixtures, which it must keep giving
// (test/place-agreement.unit.test.ts). The web app cannot import this file and keeps a copy for the Reader
// (apps/web/src/lib/file-parts.ts placeOf), checked against the same fixture.
import { Place, type FilePartKind, type FilePartState } from '@poii/contracts';
import { columnName as columnLetters, MAX_COLUMN } from '../file-reading/sheet-table.js';

/** One row of a revision's map, as a place is worked out from it (the map table's fields). */
export interface MapPart {
  kind: FilePartKind;
  /** A page's or slide's number, a sheet's position, the slide of notes, a heading's paragraph; from 1. */
  number: number;
  /** A sheet's name or a heading's words; null for the other kinds. */
  name: string | null;
  startChar: number;
  endChar: number;
  state: FilePartState;
  /** A read sheet's text lines as runs: `[row, column, lines]` (db/schema `SheetLineRun`); null on every other part. */
  lineRuns: ReadonlyArray<readonly [number, number, number]> | null;
}

/** Pages, sheets, slides and notes: the parts a span of a PDF, a workbook or a presentation lies in. */
const isBlock = (p: MapPart) => p.kind !== 'heading';
const overlaps = (p: MapPart, start: number, end: number) => p.endChar > p.startChar && p.startChar < end && p.endChar > start;

/** Line breaks, tabs and spaces at the edges of a span name no cell or paragraph of their own. */
const isEdgeSpace = (code: number) => code === 10 || code === 13 || code === 9 || code === 32;

/** [start, end) without the white space at its edges, unless that is all it holds. */
function trimmed(text: string, start: number, end: number): [number, number] {
  let s = start;
  let e = end;
  while (s < e && isEdgeSpace(text.charCodeAt(s))) s++;
  while (e > s && isEdgeSpace(text.charCodeAt(e - 1))) e--;
  return s < e ? [s, e] : [start, end];
}

/**
 * The paragraph `offset` lies in, from 1. Paragraphs are the text's blocks between blank lines (a blank line holds
 * nothing, or only spaces and tabs), as an extractor joins a file's parts (ADR-0025 §2) and numbers a heading's
 * paragraph (the map's `number` of a heading). A character on a blank line belongs to the paragraph before it.
 */
export function paragraphAt(text: string, offset: number): number {
  const blank = /\n(?:[ \t]*\n)+/g;
  let n = 1;
  for (let m = blank.exec(text); m && m.index + m[0].length <= offset; m = blank.exec(text)) {
    if (m.index > 0) n++;
  }
  return n;
}

/** Column 1 is A, 26 is Z, 27 is AA; at most XFD (16,384), as a sheet names them (file-reading/sheet-table.ts). Null past that. */
export function columnName(column: number): string | null {
  return Number.isInteger(column) && column >= 1 && column <= MAX_COLUMN ? columnLetters(column) : null;
}

/** The cell under the character at `offset` of a read sheet, as [row, column]; null when the map does not cover it. */
function cellAt(part: MapPart, text: string, offset: number): [number, number] | null {
  let line = 0;
  let lineStart = part.startChar;
  for (let at = text.indexOf('\n', part.startChar); at !== -1 && at < offset; at = text.indexOf('\n', at + 1)) {
    line++;
    lineStart = at + 1;
  }
  let tabs = 0;
  for (let at = text.indexOf('\t', lineStart); at !== -1 && at < offset; at = text.indexOf('\t', at + 1)) tabs++;
  let first = 0;
  for (const [row, column, lines] of part.lineRuns ?? []) {
    if (line < first + lines) return [row + line - first, column + tabs];
    first += lines;
  }
  return null;
}

/** "sheet Prices, B2:D9": the cells from the first character of the span to its last, as one block of cells. */
function sheetPlace(part: MapPart, text: string, start: number, end: number): Place | null {
  if (part.state !== 'read' || !part.name || !part.lineRuns) return null;
  const [s, e] = trimmed(text, Math.max(start, part.startChar), Math.min(end, part.endChar));
  const a = cellAt(part, text, s);
  const b = cellAt(part, text, e - 1);
  if (!a || !b) return null;
  const top = Math.min(a[0], b[0]);
  const bottom = Math.max(a[0], b[0]);
  const left = columnName(Math.min(a[1], b[1]));
  const right = columnName(Math.max(a[1], b[1]));
  if (!left || !right) return null;
  const from = `${left}${top}`;
  const to = `${right}${bottom}`;
  return { kind: 'sheet', sheet: part.name, range: from === to ? from : `${from}:${to}` };
}

/** "paragraph 12, under 'Pricing'": a file with no pages, sheets or slides (a Word file), read by its paragraphs. */
function paragraphPlace(parts: readonly MapPart[], text: string, start: number, end: number): Place {
  const [s, e] = trimmed(text, start, end);
  let heading: MapPart | null = null;
  for (const p of parts) {
    if (p.kind === 'heading' && p.name && p.startChar <= s && (!heading || p.startChar >= heading.startChar)) heading = p;
  }
  return { kind: 'paragraph', from: paragraphAt(text, s), to: paragraphAt(text, e - 1), heading: heading?.name ?? null };
}

/**
 * Whether [start, end) runs from one sheet into another, which no passage may (ADR-0025 §3: refused as
 * `invalid_span`, from a person and from an AI alike).
 */
export function crossesSheets(parts: readonly MapPart[] | null, start: number, end: number): boolean {
  return (parts ?? []).filter(p => p.kind === 'sheet' && overlaps(p, start, end)).length > 1;
}

/**
 * Whether working out the place of [start, end) reads the text: a sheet's cells and a paragraph's number do, a page
 * or a slide does not. Lets a caller that does not hold the text (search) read only what it needs.
 */
export function placeNeedsText(parts: readonly MapPart[] | null, start: number, end: number): boolean {
  if (!parts) return false;
  if (!parts.some(isBlock)) return true;
  return parts.some(p => p.kind === 'sheet' && overlaps(p, start, end));
}

/**
 * ADR-0025 §3: the place of [start, end) in a file, worked out from its map; null for a text source (`parts` null),
 * for a span outside every page, sheet or slide (the blank line between two of them), and for one that runs from one
 * sheet into another. `parts` is the whole map of the revision. `text` holds the revision text at least up to `end`
 * (it is read only when placeNeedsText says so).
 *
 * - Pages: the first and last page the span touches ("pages 4 to 5").
 * - Slides: the first and last slide; `notes` when the whole span lies in slides' notes ("slide 7, notes").
 * - A sheet: the block of cells from the cell under the span's first character to the cell under its last ("sheet
 *   Prices, B2:D9"); the row of a character is its line's, its column its line's first column plus the tabs before it.
 * - A file with no pages, sheets or slides (Word): the paragraphs the span runs over, under the last heading that
 *   starts at or before its first character (null before the first heading).
 *
 * White space at the edges of the span (a line break, a tab between cells) names no cell or paragraph of its own.
 */
export function placeOf(parts: readonly MapPart[] | null, text: string, start: number, end: number): Place | null {
  if (!parts || !(end > start)) return null;
  let place: Place | null = null;
  if (!parts.some(isBlock)) {
    place = paragraphPlace(parts, text, start, end);
  } else {
    const blocks = parts.filter(p => isBlock(p) && overlaps(p, start, end));
    if (!blocks.length) return null;
    const kinds = new Set(blocks.map(p => p.kind));
    const numbers = blocks.map(p => p.number);
    const from = Math.min(...numbers);
    const to = Math.max(...numbers);
    if (kinds.size === 1 && kinds.has('page')) place = { kind: 'page', from, to };
    else if ([...kinds].every(k => k === 'slide' || k === 'notes')) place = { kind: 'slide', from, to, notes: blocks.every(p => p.kind === 'notes') };
    else if (kinds.size === 1 && kinds.has('sheet') && blocks.length === 1) place = sheetPlace(blocks[0]!, text, start, end);
  }
  // A map that breaks its own rules (a name too long, numbers out of order) gives no place rather than a wrong one.
  return place && Place.safeParse(place).success ? place : null;
}
