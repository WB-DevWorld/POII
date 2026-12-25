import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadingView } from '@poii/contracts';
import { PAGE_WEIGHT } from '../src/lib/reading';
import {
  RAW_PAGE_BYTES, RAW_PAGE_WEIGHT, SIDE_TEXT_WEIGHT, STRUCTURE_AT_WEIGHT, STRUCTURE_MAX_BYTES, STRUCTURE_PAGE, askedView, decodeRaw, fromParam, isJsonMediaType, pointerParam, rawExportState, rawPageAt,
  rawPageCount, rawPageOf, rawPageParam, rawPageWindow, rawViewsOf, viewParam,
} from '../src/lib/raw-views';
import { RAW_LINES_MAX, RAW_LINE_FILLED, rawLines } from '../src/lib/raw-lines';

// The four views of a raw export (ADR-0023 §8): which view is open, the pages of Raw, and the links
// between them. What Structure lists: apps/api/test/raw-structure.unit.test.ts. The pages themselves: test/raw-views.spec.ts.

const sha = 'a'.repeat(64);
type Sourced = Pick<ReadingView, 'source' | 'revision'>;
function reading(opts: { kind?: string; importedFrom?: string | null; original?: boolean; mediaType?: string; isCurrent?: boolean } = {}): Sourced {
  const { kind = 'import', importedFrom = 'chatgpt-export', original = true, mediaType = 'application/json', isCurrent = true } = opts;
  return {
    source: { kind, origin: importedFrom ? { importedFrom, format: 'poii.conversation-import' } : {} } as unknown as ReadingView['source'],
    revision: {
      id: '11111111-1111-4111-8111-111111111111', isCurrent,
      original: original ? { sha256: sha, byteLength: 40_000, mediaType } : null,
      textMadeBy: original ? { name: 'poii.conversation-import', version: 1 } : null,
    } as unknown as ReadingView['revision'],
  };
}

test('the views are Read, Structure, Raw and Side by side; anything else in ?view= is Read', () => {
  for (const v of ['read', 'structure', 'raw', 'side_by_side'] as const) assert.equal(viewParam(v), v);
  for (const v of [undefined, '', 'RAW', 'side', 'json']) assert.equal(viewParam(v), undefined);
});

test('a raw export is held for an imported conversation whose version has a JSON original; not held without one; none for other sources', () => {
  assert.equal(rawExportState(reading()), 'held');
  assert.equal(rawExportState(reading({ importedFrom: 'claude-export' })), 'held');
  assert.equal(rawExportState(reading({ original: false })), 'not_held');
  // A file that is not text (ADR-0025) holds an original too, but it is not a raw export to read as JSON.
  assert.equal(rawExportState(reading({ mediaType: 'application/pdf' })), 'not_held');
  assert.equal(rawExportState(reading({ kind: 'paste' })), 'not_applicable');
  assert.equal(rawExportState(reading({ kind: 'import', importedFrom: null })), 'not_applicable');
  assert.equal(rawExportState(reading({ kind: 'import', importedFrom: 'markdown-file' })), 'not_applicable');
  assert.ok(isJsonMediaType('application/json') && isJsonMediaType('application/ld+json') && isJsonMediaType('Application/JSON; charset=utf-8'));
  assert.ok(!isJsonMediaType('text/plain') && !isJsonMediaType('application/jsonl'));
});

test('a view is open only when the raw export is held; its links keep the version, the review queue, the filter, the page and Details', () => {
  const sp = { view: 'raw', rawpage: '2', revision: '22222222-2222-4222-8222-222222222222', review: 'not-an-id', show: 'decision', page: '3', details: '1', start: '5' };
  const views = rawViewsOf(reading({ isCurrent: false }), sp, '/sources/s/read');
  assert.equal(views.view, 'raw');
  assert.equal(views.replacesText, true);
  assert.equal(views.wide, false);
  assert.equal(views.rawPage, 2);
  const raw = new URLSearchParams(views.href({ view: 'raw', rawPage: 3 }).slice(1));
  assert.deepEqual(Object.fromEntries(raw), {
    revision: '22222222-2222-4222-8222-222222222222', show: 'decision', page: '3', details: '1', view: 'raw', rawpage: '3',
  });
  // Read drops the view and its places; a passage (`start`) and a broken id are never carried.
  assert.equal(views.href({ view: 'read' }), '?revision=22222222-2222-4222-8222-222222222222&show=decision&page=3&details=1');
  const structure = new URLSearchParams(views.href({ view: 'structure', at: '/mapping/a~1b/0', from: STRUCTURE_PAGE }).slice(1));
  assert.equal(structure.get('at'), '/mapping/a~1b/0');
  assert.equal(structure.get('from'), String(STRUCTURE_PAGE));
  // With nothing to keep, Read is the Reader's own address.
  assert.equal(rawViewsOf(reading(), { view: 'raw' }, '/sources/s/read').href({ view: 'read' }), '/sources/s/read');

  // Not held: always Read, whatever the address says.
  const notHeld = rawViewsOf(reading({ original: false }), { view: 'raw' }, '/x');
  assert.equal(notHeld.view, 'read');
  assert.equal(notHeld.state, 'not_held');
  assert.equal(notHeld.replacesText, false);

  // Side by side: the links of the readable copy keep it, and the raw page.
  const side = rawViewsOf(reading(), { view: 'side_by_side', rawpage: '2' }, '/x');
  assert.equal(side.wide, true);
  const query = new URLSearchParams('page=4');
  side.keep(query);
  assert.equal(query.toString(), 'page=4&view=side_by_side&rawpage=2');
  const readQuery = new URLSearchParams('page=4');
  rawViewsOf(reading(), { view: 'raw' }, '/x').keep(readQuery);
  assert.equal(readQuery.toString(), 'page=4', 'only Side by side is kept by the links of the readable copy');

  // Side by side pages the readable copy smaller, so a page number never crosses between it and the other views.
  assert.equal(side.textBudget, SIDE_TEXT_WEIGHT);
  assert.ok(SIDE_TEXT_WEIGHT > 10_000 && SIDE_TEXT_WEIGHT + RAW_PAGE_WEIGHT <= PAGE_WEIGHT);
  assert.equal(views.textBudget, undefined);
  const paged = rawViewsOf(reading(), { view: 'side_by_side', page: '3' }, '/x');
  assert.equal(paged.href({ view: 'raw' }), '?view=raw');
  assert.equal(paged.href({ view: 'side_by_side', rawPage: 2 }), '?page=3&view=side_by_side&rawpage=2');
  assert.equal(rawViewsOf(reading(), { page: '3' }, '/x').href({ view: 'side_by_side' }), '?view=side_by_side');
  assert.equal(rawViewsOf(reading(), { page: '3' }, '/x').href({ view: 'structure' }), '?page=3&view=structure');
});

test('Raw pages: 8 KiB each, an out-of-range page is the first, and a cut never splits a UTF-8 character', () => {
  assert.equal(rawPageCount(1), 1);
  assert.equal(rawPageCount(RAW_PAGE_BYTES), 1);
  assert.equal(rawPageCount(RAW_PAGE_BYTES + 1), 2);
  assert.equal(rawPageParam('2', 2), 2);
  for (const value of [undefined, '0', '3', '-1', '1.5', 'x']) assert.equal(rawPageParam(value, 2), 1);

  // "é" is two bytes in UTF-8, "€" three, "😀" four: place each across the first cut and read every page.
  for (const char of ['é', '€', '😀']) {
    for (let shift = 0; shift < 4; shift++) {
      const text = `${'a'.repeat(RAW_PAGE_BYTES - shift)}${char}${'b'.repeat(RAW_PAGE_BYTES)}${char}`;
      const bytes = new TextEncoder().encode(text);
      const pages = rawPageCount(bytes.byteLength);
      let joined = '';
      let previousEnd = 0;
      for (let page = 1; page <= pages; page++) {
        const { from, to } = rawPageWindow(page, bytes.byteLength);
        const shown = rawPageOf(bytes.subarray(from, to), from, page, bytes.byteLength);
        assert.equal(shown.start, previousEnd, `${char} ${shift}: page ${page} starts where the one before ended`);
        const decoded = decodeRaw(shown.bytes);
        assert.equal(decoded.replaced, false, `${char} ${shift}: page ${page} decodes without a replaced byte`);
        joined += decoded.text;
        previousEnd = shown.end;
      }
      assert.equal(previousEnd, bytes.byteLength);
      assert.equal(joined, text, `${char} ${shift}: the pages together are the text`);
    }
  }
});

test('bytes that are not UTF-8 are shown replaced and said so; a byte-order mark stays', () => {
  assert.deepEqual(decodeRaw(new Uint8Array([0x7b, 0xff, 0x7d])), { text: '{�}', replaced: true });
  assert.deepEqual(decodeRaw(new Uint8Array([0xef, 0xbb, 0xbf, 0x5b, 0x5d])), { text: '﻿[]', replaced: false });
});

test('?at= is a JSON Pointer the API takes, as written; anything else opens the top', async () => {
  const c = await import('@poii/contracts');
  assert.deepEqual([STRUCTURE_MAX_BYTES, STRUCTURE_PAGE, STRUCTURE_AT_WEIGHT], [c.RAW_STRUCTURE_MAX_BYTES, c.RAW_STRUCTURE_PAGE, c.RAW_STRUCTURE_AT_WEIGHT]);
  for (const at of ['/a', 'a', '/é', '/\ud800', `/${'é'.repeat(32)}`, `/${'é'.repeat(33)}`, `/${'x'.repeat(197)}`, `/${'x'.repeat(198)}`]) {
    assert.equal(pointerParam(at) === at, c.RawStructureQuery.safeParse({ at }).success, `the same answer as the API's: ${at}`);
  }
  for (const at of ['/mapping/a~1b/c~0d/0', '/', '/é']) assert.equal(pointerParam(at), at);
  for (const value of [undefined, '', 'mapping', `/${'x'.repeat(STRUCTURE_AT_WEIGHT)}`, '/\ud800']) assert.equal(pointerParam(value), '');
  assert.equal(fromParam(String(STRUCTURE_PAGE * 2)), STRUCTURE_PAGE * 2);
  assert.equal(fromParam(String(STRUCTURE_PAGE * 2 + 7)), STRUCTURE_PAGE * 2, 'a place inside a page is that page');
  for (const value of [undefined, '', '-100', 'x']) assert.equal(fromParam(value), 0);
});

test('the view and its place are read from the address alone, so the raw export is asked for beside the Reader', () => {
  for (const view of [undefined, 'read', 'json']) assert.equal(askedView({ view }), null);
  assert.deepEqual(askedView({ view: 'raw', rawpage: '40' }), { view: 'raw', rawPage: 40, at: '', from: 0 });
  assert.deepEqual(askedView({ view: 'structure', at: '/mapping', from: '80', rawpage: 'x' }), { view: 'structure', rawPage: 1, at: '/mapping', from: 80 });
  assert.deepEqual(rawPageWindow(3), { from: 2 * RAW_PAGE_BYTES - 3, to: 3 * RAW_PAGE_BYTES + 1 });
});

test('the raw page holding a byte', () => {
  assert.deepEqual([0, RAW_PAGE_BYTES - 1, RAW_PAGE_BYTES].map(rawPageAt), [1, 1, 2]);
});

test('a page of Raw line by line: the lines put together are the text, a field name only where a line opens with one', () => {
  const text = '{\n  "title": "a \\"b\\": c",\n\n  "parts": [\n    "said: \\u00e9 and\\nmore"\n  ]\n}';
  const lines = rawLines(text, [], false)!;
  assert.equal(lines.map(l => l.text).join(''), text);
  assert.deepEqual(lines.map(l => (l.key ? l.text.slice(...l.key) : null)), [null, '"title"', null, '"parts"', null, null, null]);
  // A later page may begin inside a string: its first line's name is not taken for one.
  assert.equal(rawLines('  "x": 1,\n  "y": 2', [], true)![0]!.key, null);
  assert.deepEqual(rawLines('  "x": 1,\n  "y": 2', [], true)![1]!.key, [2, 5]);
  assert.deepEqual(rawLines('', [], false), []);
  assert.equal(rawLines('\n'.repeat(RAW_LINES_MAX + 1), [], false), null, 'too many lines: drawn as one run');
});

test('a page of Raw marks the line holding quoted words, however the export spells them, and only the words in a long line', () => {
  const quoted = 'café and\nmore';
  for (const spelled of [String.raw`"x café and\nmore"`, String.raw`"x caf\u00e9 and\nmore"`]) {
    assert.deepEqual(rawLines(`[\n${spelled}\n]`, [quoted, 'not here'], false)!.map(l => l.quoted), [false, true, false], spelled);
  }
  const long = `"${'a'.repeat(RAW_LINE_FILLED)} here "`;
  const [line] = rawLines(long, ['here'], false)!;
  assert.equal(line!.quoted, false);
  assert.equal(line!.text.slice(...line!.words!), 'here');
});
