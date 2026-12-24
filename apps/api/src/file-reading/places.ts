// ADR-0025 §3: the place of a passage, worked out from the map, never typed by a person or taken from an AI. Pure.
// The locator's `place` (packages/contracts, ADR-0025 PR 1) is computed with this whenever a locator is computed or
// re-anchored, exactly as its lines are. Until that field exists the shape below follows the ADR's table.
//
// Offsets are UTF-16 code units of the text layer, like every locator. White space at either end of a span (line
// breaks and tabs, which the extractors write between parts, blocks, rows and cells, and spaces) is not part of its
// place. The rules are those of apps/api/src/domain/place.ts on the place branch, which this may give way to.
import type { Part } from './extractor.js';
import { OFFICE_MEDIA_TYPES } from './office-info.js';
import { cellAt, rangeOf } from './sheet-table.js';

export type Place =
  | { kind: 'page'; from: number; to: number }
  | { kind: 'sheet'; sheet: string; range: string }
  | { kind: 'slide'; from: number; to: number; notes: boolean }
  | {
      kind: 'paragraph';
      from: number;
      to: number;
      /** The words of the nearest heading at or above its start. */
      heading?: string;
    };

/** A span that may not have a place: it runs from one sheet into another (ADR-0025 §3). */
export const INVALID_SPAN = 'invalid_span';

export interface TextLayerWithMap {
  mediaType: string | null;
  text: string;
  parts: readonly Part[];
}

/**
 * The place of [start, end) in a file's text layer: null for a text source, for a kind with no places yet and for a
 * span that holds only separators; INVALID_SPAN for a span that crosses from one sheet into another.
 */
export function placeOf(layer: TextLayerWithMap, start: number, end: number): Place | null | typeof INVALID_SPAN {
  const span = trimSeparators(layer.text, start, end);
  if (!span) return null;
  switch (layer.mediaType) {
    case 'application/pdf':
      return numberedPlace(layer.parts, span, ['page']);
    case OFFICE_MEDIA_TYPES.pptx:
      return numberedPlace(layer.parts, span, ['slide', 'notes']);
    case OFFICE_MEDIA_TYPES.docx:
      return paragraphPlace(layer.text, layer.parts, span);
    case OFFICE_MEDIA_TYPES.xlsx:
      return sheetPlace(layer.text, layer.parts, span);
    default:
      return null;
  }
}

const isSeparator = (ch: string | undefined) => ch === '\n' || ch === '\r' || ch === '\t' || ch === ' ';

/** The span without line breaks, tabs and spaces at its ends, inside the text; null when nothing else is in it. */
export function trimSeparators(text: string, start: number, end: number): [number, number] | null {
  let s = Math.max(0, start);
  let e = Math.min(text.length, end);
  while (s < e && isSeparator(text[s])) s++;
  while (e > s && isSeparator(text[e - 1])) e--;
  return s < e ? [s, e] : null;
}

/** The part of one of `kinds` whose range holds the character at `at`. */
export function partAt(parts: readonly Part[], kinds: readonly Part['kind'][], at: number): Part | null {
  for (const part of parts) if (kinds.includes(part.kind) && part.start <= at && at < part.end) return part;
  return null;
}

function numberedPlace(parts: readonly Part[], [s, e]: [number, number], kinds: Part['kind'][]): Place | null {
  const first = partAt(parts, kinds, s);
  const last = partAt(parts, kinds, e - 1);
  if (!first || !last) return null;
  if (first.kind === 'page') return { kind: 'page', from: first.number, to: last.number };
  return { kind: 'slide', from: first.number, to: last.number, notes: first.kind === 'notes' && last.kind === 'notes' };
}

/**
 * The paragraph that holds the character at `at`, counted from 1. Paragraphs are the text's blocks between blank lines;
 * a blank line holds nothing, or only spaces and tabs; a character on a blank line belongs to the paragraph before it.
 * (The rule of `paragraphAt` in apps/api/src/domain/place.ts, which numbers every citation's paragraph.)
 */
export function paragraphAt(text: string, at: number): number {
  const blank = /\n(?:[ \t]*\n)+/g;
  let n = 1;
  for (let m = blank.exec(text); m && m.index + m[0].length <= at; m = blank.exec(text)) if (m.index > 0) n++;
  return n;
}

/**
 * "Paragraph 12, under 'Pricing'" (ADR-0025 open question 2): a Word file's blocks counted from the start of its text,
 * as its headings are numbered. The Word extractor writes no blank line, and no line of spaces, inside a block, so
 * its blocks are exactly the paragraphs of this rule. The footnotes, endnotes and comments follow the body and are
 * counted on from it.
 */
function paragraphPlace(text: string, parts: readonly Part[], [s, e]: [number, number]): Place {
  const place: Place = { kind: 'paragraph', from: paragraphAt(text, s), to: paragraphAt(text, e - 1) };
  let heading: Part | null = null;
  for (const part of parts) if (part.kind === 'heading' && part.start <= s) heading = part;
  return heading?.name ? { ...place, heading: heading.name } : place;
}

/**
 * "Sheet Prices, B2:D9": the cells under the span's first and last characters are the corners of its range. A span
 * that runs from one sheet into another has no place and is refused (ADR-0025 §3).
 */
function sheetPlace(text: string, parts: readonly Part[], [s, e]: [number, number]): Place | null | typeof INVALID_SPAN {
  const first = partAt(parts, ['sheet'], s);
  const last = partAt(parts, ['sheet'], e - 1);
  if (!first || !last) return first || last ? INVALID_SPAN : null;
  if (first !== last) return INVALID_SPAN;
  const a = cellAt(text, first, s);
  const b = cellAt(text, first, e - 1);
  if (!a || !b || first.name === null) return null;
  return { kind: 'sheet', sheet: first.name, range: rangeOf(a, b) };
}
