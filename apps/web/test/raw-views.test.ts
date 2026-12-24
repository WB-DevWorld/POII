import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { ReadingView } from '@poii/contracts';
import { PAGE_WEIGHT } from '../src/lib/reading';
import {
  JsonShapeError, RAW_PAGE_BYTES, RAW_PAGE_WEIGHT, SIDE_TEXT_WEIGHT, STRUCTURE_DEPTH, STRUCTURE_NESTED, STRUCTURE_PAGE, STRUCTURE_ROWS, STRUCTURE_TEXT, STRUCTURE_TEXT_OPENED,
  decodeRaw, fromParam, isJsonMediaType, jsonAt, jsonChildren, jsonRoot, pointerOf, pointerParam, rawExportState, rawPageAt, rawPageCount, rawPageOf,
  rawPageParam, rawPageWindow, rawViewsOf, readAnswer, readWindow, structureOf, viewParam, type StructureRow,
} from '../src/lib/raw-views';

// The four views of a raw export (ADR-0023 §8): which view is open, the pages of Raw, the JSON scanner behind
// Structure and the links between them. The pages themselves: test/raw-views.spec.ts.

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
  const structure = new URLSearchParams(views.href({ view: 'structure', at: ['mapping', 'a/b', 0], from: STRUCTURE_PAGE }).slice(1));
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

test('Raw pages: 16 KiB each, an out-of-range page is the first, and a cut never splits a UTF-8 character', () => {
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

test('a window of a stream is read, and the reading stops once it is in', async () => {
  const chunks = [new Uint8Array([0, 1, 2, 3]), new Uint8Array([4, 5, 6, 7]), new Uint8Array([8, 9])];
  let pulled = 0;
  let cancelled = false;
  const stream = () =>
    new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks[pulled++];
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
  assert.deepEqual([...(await readWindow(stream(), 2, 6))], [2, 3, 4, 5]);
  assert.equal(pulled, 2, 'the third chunk was never asked for');
  assert.equal(cancelled, true);
  pulled = 0;
  assert.deepEqual([...(await readWindow(stream(), 7, 50))], [7, 8, 9], 'fewer when the stream ends first');
});

test('an answer that ends or breaks off before the bytes are in gives nothing, never a part or an empty page', async () => {
  assert.deepEqual([...(await readAnswer(new Response(Uint8Array.of(1, 2, 3, 4)), 1, 3))!], [2, 3]);
  assert.equal(await readAnswer(new Response(Uint8Array.of(1, 2)), 0, 3), null, 'ended early');
  assert.equal(await readAnswer(new Response(null), 0, 3), null, 'no body');
  const broken = new ReadableStream<Uint8Array>({ start: c => { c.enqueue(Uint8Array.of(1)); }, pull: c => c.error(new Error('reset')) });
  assert.equal(await readAnswer(new Response(broken), 0, 3), null, 'broke off');
});

test('an answer kept whole still has its bytes after a clean-up of memory; its body alone would not', async () => {
  // Node cancels the unread body of a Response nothing refers to (the reason RawExportViews keeps the answer itself).
  const server = createServer((_req, res) => res.end(Buffer.alloc(3_000_000, 65)));
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  try {
    setFlagsFromString('--expose_gc');
    const gc = runInNewContext('gc') as () => void;
    const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    for (let i = 0; i < 5; i++) {
      gc();
      await new Promise(done => setTimeout(done, 20));
    }
    assert.equal((await readAnswer(answer, 0, 3_000_000))?.byteLength, 3_000_000);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

const conversation = JSON.stringify(
  {
    title: 'Lanternfish',
    mapping: {
      'n/1': { id: 'n/1', message: null, parent: null, children: ['n~2'] },
      'n~2': { id: 'n~2', message: { author: { role: 'user' }, content: { parts: ['Hello "there"\n', 'é😀'] }, weight: 1.5e0 }, parent: 'n/1', children: [] },
    },
    empty: {},
    none: [],
    flags: [true, false, null, -0.25, 12e3],
  },
  null,
  2,
);

test('the scanner finds each value where the text has it, as written, without building the JSON', () => {
  const root = jsonRoot(conversation);
  assert.equal(root.kind, 'object');
  const children = jsonChildren(conversation, root);
  assert.deepEqual(children.map(c => [c.name, c.span.kind]), [['title', 'string'], ['mapping', 'object'], ['empty', 'object'], ['none', 'array'], ['flags', 'array']]);
  for (const c of children) assert.deepEqual(JSON.parse(conversation.slice(c.span.start, c.span.end)), (JSON.parse(conversation) as Record<string, unknown>)[c.name as string]);
  const weight = jsonAt(conversation, root, ['mapping', 'n~2', 'message', 'weight'])!;
  assert.equal(conversation.slice(weight.start, weight.end), '1.5', 'a number as written');
  const flags = jsonChildren(conversation, jsonAt(conversation, root, ['flags'])!);
  assert.deepEqual(flags.map(f => [f.name, f.span.kind, conversation.slice(f.span.start, f.span.end)]), [
    [0, 'boolean', 'true'], [1, 'boolean', 'false'], [2, 'null', 'null'], [3, 'number', '-0.25'], [4, 'number', '12000'],
  ]);
  assert.equal(jsonAt(conversation, root, ['flags', '5']), null);
  assert.equal(jsonAt(conversation, root, ['flags', '01']), null, 'a position is written without leading zeros');
  assert.equal(jsonAt(conversation, root, ['title', 'x']), null);
  assert.equal(jsonAt(conversation, root, ['nope']), null);
  // Exactly as written, whatever the spelling: a minified export is read the same way.
  const tight = '{"a":[1,{"b":"}]\\"{"}],"c":"x"}';
  assert.deepEqual(jsonChildren(tight, jsonRoot(tight)).map(c => c.name), ['a', 'c']);
  assert.equal(jsonAt(tight, jsonRoot(tight), ['a', '1', 'b'])!.end - jsonAt(tight, jsonRoot(tight), ['a', '1', 'b'])!.start, '"}]\\"{"'.length);
});

test('text that is not JSON is refused with where it goes wrong', () => {
  for (const bad of ['', '{', '{"a" 1}', '{"a":1,}', '[1 2]', '{"a":1} x', 'nul', '"\u0001"', '{a:1}']) {
    assert.throws(() => {
      const root = jsonRoot(bad);
      const walk = (span: ReturnType<typeof jsonRoot>): void => {
        for (const c of jsonChildren(bad, span)) walk(c.span);
      };
      walk(root);
    }, JsonShapeError, JSON.stringify(bad));
  }
});

test('a JSON Pointer in ?at= is read and written back (RFC 6901); anything else opens the top', () => {
  assert.deepEqual(pointerParam('/mapping/a~1b/c~0d/0'), ['mapping', 'a/b', 'c~d', '0']);
  assert.deepEqual(pointerParam('/'), ['']);
  for (const value of [undefined, '', 'mapping', `/${'a/'.repeat(70)}`, `/${'x'.repeat(2001)}`]) assert.deepEqual(pointerParam(value), []);
  assert.equal(pointerOf(['mapping', 'a/b', 'c~d', 0]), '/mapping/a~1b/c~0d/0');
  assert.deepEqual(pointerParam(pointerOf(['x/y~z', 3])), ['x/y~z', '3']);
  assert.equal(fromParam(String(STRUCTURE_PAGE * 2)), STRUCTURE_PAGE * 2);
  assert.equal(fromParam(String(STRUCTURE_PAGE * 2 + 7)), STRUCTURE_PAGE * 2, 'a place inside a page is that page');
  for (const value of [undefined, '', '-100', 'x']) assert.equal(fromParam(value), 0);
});

test('Structure lists the part opened, then what its parts hold, level by level, inside its row budget', () => {
  const top = structureOf(conversation, [], 0)!;
  assert.equal(top.kind, 'object');
  assert.equal(top.count, 5);
  assert.deepEqual(top.rows.map(r => [r.name, r.kind, r.count ?? r.value]), [
    ['title', 'string', 'Lanternfish'], ['mapping', 'object', 2], ['empty', 'object', 0], ['none', 'array', 0], ['flags', 'array', 5],
  ]);
  const mapping = top.rows[1]!;
  assert.deepEqual(mapping.children!.map(c => c.name), ['n/1', 'n~2']);
  assert.deepEqual(mapping.children![1]!.path, ['mapping', 'n~2']);
  // A text is shown as its characters, escapes read.
  const parts = structureOf(conversation, ['mapping', 'n~2', 'message', 'content', 'parts'], 0)!;
  assert.deepEqual(parts.path, ['mapping', 'n~2', 'message', 'content', 'parts', ]);
  assert.deepEqual(parts.rows.map(r => [r.name, r.value]), [[0, 'Hello "there"\n'], [1, 'é😀']]);
  const one = structureOf(conversation, ['mapping', 'n~2', 'message', 'content', 'parts', '1'], 0)!;
  assert.deepEqual([one.kind, one.value, one.path], ['string', 'é😀', ['mapping', 'n~2', 'message', 'content', 'parts', 1]]);
  assert.equal(conversation.slice(one.start, one.start + 1), '"');
  assert.equal(structureOf(conversation, ['mapping', 'nope'], 0), null);

  // A big export: the page draws at most STRUCTURE_ROWS rows, STRUCTURE_PAGE of the part opened, STRUCTURE_NESTED
  // inside each, STRUCTURE_DEPTH levels deep, the first level whole before any of the second.
  const nodes = Object.fromEntries(
    Array.from({ length: 250 }, (_, i) => [`node-${i}`, { id: `node-${i}`, message: { content: { parts: ['x'.repeat(STRUCTURE_TEXT + 50)] }, deep: { a: { b: { c: 1 } } } }, children: [] }]),
  );
  const big = JSON.stringify({ title: 'Big', mapping: nodes });
  const rows = (list: StructureRow[]): number => list.reduce((n, r) => n + 1 + (r.children ? rows(r.children) : 0), 0);
  const depth = (list: StructureRow[]): number => list.reduce((d, r) => Math.max(d, r.children ? 1 + depth(r.children) : 1), 0);
  const opened = structureOf(big, ['mapping'], 0)!;
  assert.equal(opened.count, 250);
  assert.equal(opened.rows.length, STRUCTURE_PAGE);
  assert.ok(rows(opened.rows) <= STRUCTURE_ROWS, `${rows(opened.rows)} rows`);
  assert.ok(depth(opened.rows) <= STRUCTURE_DEPTH);
  assert.ok(opened.rows[0]!.children, 'the first parts are drawn');
  assert.equal(opened.rows[STRUCTURE_PAGE - 1]!.children, undefined, 'the last of the page is a link: the rows ran out');
  const second = structureOf(big, ['mapping'], STRUCTURE_PAGE)!;
  assert.equal(second.from, STRUCTURE_PAGE);
  assert.equal(second.rows[0]!.name, `node-${STRUCTURE_PAGE}`);
  assert.equal(structureOf(big, ['mapping'], 10_000)!.from, 0, 'past the end: the first values');
  const nested = structureOf(big, [], 0)!.rows[1]!;
  assert.equal(nested.children!.length, STRUCTURE_NESTED);
  // A long text in a row is cut, and its length said; opened on its own it shows up to STRUCTURE_TEXT_OPENED.
  const part = structureOf(big, ['mapping', 'node-0', 'message', 'content', 'parts'], 0)!.rows[0]!;
  assert.equal(part.value!.length, STRUCTURE_TEXT);
  assert.equal(part.length, STRUCTURE_TEXT + 50);
  const long = JSON.stringify({ t: '😀'.repeat(STRUCTURE_TEXT_OPENED) });
  const text = structureOf(long, ['t'], 0)!;
  assert.equal(text.length, STRUCTURE_TEXT_OPENED * 2);
  assert.ok(!/[\ud800-\udbff]$/.test(text.value!), 'never cut inside a character');
});

test('the raw page holding a place of the text counts its UTF-8 bytes', () => {
  const t = `${'é'.repeat(RAW_PAGE_BYTES / 2)}{}`;
  assert.equal(rawPageAt(t, 0), 1);
  assert.equal(rawPageAt(t, RAW_PAGE_BYTES / 2 - 1), 1);
  assert.equal(rawPageAt(t, RAW_PAGE_BYTES / 2), 2);
});
