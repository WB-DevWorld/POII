// ADR-0025 §3: the place of a passage, worked out from the map, never typed by a person or taken from an AI. Pure.
// The locator's `place` (packages/contracts, ADR-0025 PR 1) is computed with this whenever a locator is computed or
// re-anchored, exactly as its lines are. Until that field exists the shape below follows the ADR's table.
//
// Offsets are UTF-16 code units of the text layer, like every locator. Separators at either end of a span (line
// breaks and tabs, which the extractors write between parts, blocks, rows and cells) are not part of its place.
import type { Part } from './extractor.js';
import { OFFICE_MEDIA_TYPES } from './office-package.js';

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
    default:
      return null;
  }
}

const isSeparator = (ch: string | undefined) => ch === '\n' || ch === '\r' || ch === '\t';

/** The span without line breaks and tabs at its ends, inside the text; null when nothing else is in it. */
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

/** The paragraph (block) that holds the character at `at`, counted from 1: one more than the blank lines before it. */
export function paragraphAt(text: string, at: number): number {
  let n = 1;
  for (let i = text.indexOf('\n\n'); i !== -1 && i + 2 <= at; i = text.indexOf('\n\n', i + 2)) n++;
  return n;
}

/**
 * "Paragraph 12, under 'Pricing'" (ADR-0025 open question 2): a Word file's blocks counted from the start of its text,
 * as its headings are numbered. The Word extractor writes no blank line inside a block, so the blank lines before a
 * character count the blocks before it. The footnotes, endnotes and comments follow the body and are counted on from it.
 */
function paragraphPlace(text: string, parts: readonly Part[], [s, e]: [number, number]): Place {
  const place: Place = { kind: 'paragraph', from: paragraphAt(text, s), to: paragraphAt(text, e - 1) };
  let heading: Part | null = null;
  for (const part of parts) if (part.kind === 'heading' && part.start <= s) heading = part;
  return heading?.name ? { ...place, heading: heading.name } : place;
}
