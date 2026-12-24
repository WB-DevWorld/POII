// Shared by the office extractor tests: the limits the reading child passes, the map in one fixed form for the
// expected hashes, the rules the child checks of every answer, and the place of a span as the API works it out.
import assert from 'node:assert/strict';
import type { Place } from '@poii/contracts';
import { crossesSheets, paragraphAt, placeOf, type MapPart } from '../src/domain/place.js';
import { checkExtraction } from '../src/file-reading/answer.js';
import { LEFT_OUT_KINDS, MAX_PART_NAME, type Extraction, type ExtractLimits, type Part } from '../src/file-reading/extractor.js';
import { DEFAULT_READING_LIMITS, extractLimits } from '../src/file-reading/limits.js';

/** ADR-0025 §8's defaults, as the reading child passes them to an extractor. */
export const LIMITS: ExtractLimits = Object.freeze(extractLimits(DEFAULT_READING_LIMITS));
export const limits = (overrides: Partial<ExtractLimits>): ExtractLimits => ({ ...LIMITS, ...overrides });

/** The map in one fixed form, field by field, for the expected hashes. */
export const canonicalMap = (parts: readonly Part[]) =>
  JSON.stringify(parts.map(p => [p.kind, p.number, p.name, p.level, p.start, p.end, p.state, p.lineRuns, p.hidden]));

/**
 * ADR-0025 §3: the place of [start, end) in an extractor's answer, as the API works it out once the answer's map is
 * stored (domain/place.ts, the API's one implementation of the rules); `invalid_span` for a span from one sheet into
 * another, which the API refuses before it asks for a place.
 */
export function placeIn(result: Pick<Extraction, 'text' | 'parts'>, start: number, end: number): Place | null | 'invalid_span' {
  const map: MapPart[] = result.parts.map(p => ({ kind: p.kind, number: p.number, name: p.name, startChar: p.start, endChar: p.end, state: p.state, lineRuns: p.lineRuns }));
  return crossesSheets(map, start, end) ? 'invalid_span' : placeOf(map, result.text, start, end);
}

/**
 * An answer the reading child accepts (checkExtraction, ADR-0025 §8), and the rules it states, checked again here with
 * messages a reader can follow: exact keys, offsets in range, the map in order of start, pages, sheets, slides and
 * notes never overlapping, headings numbered as the paragraph they are, names of 1 to MAX_PART_NAME characters and
 * sheet names unique, a sheet's line runs covering its lines in the one way of saying them, no NUL or lone surrogate,
 * states that go with their reason.
 */
export function assertWellFormed(result: Extraction) {
  assert.doesNotThrow(() => checkExtraction(JSON.parse(JSON.stringify(result)), LIMITS), 'the reading child accepts the answer');
  assert.deepEqual(Object.keys(result).sort(), ['leftOut', 'limit', 'mediaType', 'parts', 'reason', 'state', 'stated', 'text']);
  for (const [kind, count] of Object.entries(result.leftOut)) {
    assert.ok((LEFT_OUT_KINDS as readonly string[]).includes(kind) && Number.isSafeInteger(count) && count! >= 1, `left out: ${kind}`);
  }
  for (const value of Object.values(result.stated)) assert.ok(value === null || (value.length >= 1 && value.length <= MAX_PART_NAME));
  assert.ok(!/\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(result.text), 'storable text');
  assert.equal(result.state === 'not_read', result.reason !== null);
  let spanEnd = 0;
  let previousStart = 0;
  const sheetNames = new Set<string>();
  for (const [i, part] of result.parts.entries()) {
    assert.deepEqual(Object.keys(part).sort(), ['end', 'hidden', 'kind', 'level', 'lineRuns', 'name', 'number', 'start', 'state']);
    assert.ok(Number.isSafeInteger(part.number) && part.number >= 1, `part ${i} numbered`);
    assert.ok(0 <= part.start && part.start <= part.end && part.end <= result.text.length, `part ${i} in range`);
    assert.ok(part.start >= previousStart, `part ${i} in order of start`);
    previousStart = part.start;
    assert.equal(part.state === 'read', part.end > part.start);
    assert.equal(part.hidden && part.kind !== 'sheet', false);
    assert.equal(part.name !== null, part.kind === 'sheet' || part.kind === 'heading');
    if (part.name !== null) assert.ok(part.name.length >= 1 && part.name.length <= MAX_PART_NAME);
    if (part.kind === 'sheet') {
      assert.ok(!sheetNames.has(part.name!), 'sheet names unique');
      sheetNames.add(part.name!);
    }
    assertLineRuns(result.text, part);
    if (part.kind === 'heading') {
      assert.equal(part.state, 'read');
      assert.equal(part.number, paragraphAt(result.text, part.start), 'a heading is numbered as the paragraph it is');
    } else {
      assert.ok(part.start >= spanEnd, `part ${i} does not overlap the one before`);
      spanEnd = part.end;
    }
  }
}


/** A sheet that was read has runs covering its lines, rows in order, joined wherever they can be; others have none. */
function assertLineRuns(text: string, part: Part) {
  if (part.kind !== 'sheet' || part.state !== 'read') {
    assert.equal(part.lineRuns, null);
    return;
  }
  assert.ok(part.lineRuns && part.lineRuns.length > 0, 'a sheet that was read has line runs');
  let lines = 0;
  let previous: readonly [number, number, number] | null = null;
  for (const run of part.lineRuns) {
    assert.ok(run.every(n => Number.isSafeInteger(n) && n >= 1));
    if (previous) {
      assert.ok(run[0] >= previous[0] + previous[2], 'rows in order');
      assert.ok(!(run[0] === previous[0] + previous[2] && run[1] === previous[1]), 'runs joined');
    }
    previous = run;
    lines += run[2];
  }
  assert.equal(lines, text.slice(part.start, part.end).split('\n').length, 'one run line per text line');
}
