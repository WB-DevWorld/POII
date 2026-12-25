// ADR-0023 §8, Structure: what is listed of a raw export read as JSON, and that the answer stays small and quick whatever
// the raw export holds. Through the API, with who may read it: raw-export.api.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RAW_STRUCTURE_AT_WEIGHT, RAW_STRUCTURE_MAX_BYTES, RAW_STRUCTURE_PAGE, RawStructurePart, RawStructureQuery, type RawStructureRow } from '@poii/contracts';
import {
  JsonShapeError, STRUCTURE_DEPTH, STRUCTURE_NAME, STRUCTURE_NESTED, STRUCTURE_ROWS, STRUCTURE_TEXT, STRUCTURE_TEXT_OPENED,
  jsonChildren, jsonRoot, jsonStep, structureOf, type JsonSpan,
} from '../src/domain/raw-structure.js';

/** The value at a path from `root`, or null when there is none. */
function jsonAt(t: string, root: JsonSpan, path: string[]): JsonSpan | null {
  let span: JsonSpan | null = root;
  for (const step of path) span = span && (jsonStep(t, span, step)?.span ?? null);
  return span;
}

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
  const { children, count } = jsonChildren(conversation, root);
  assert.equal(count, 5);
  assert.deepEqual(children.map(c => [c.name, c.span.kind]), [['title', 'string'], ['mapping', 'object'], ['empty', 'object'], ['none', 'array'], ['flags', 'array']]);
  for (const c of children) assert.deepEqual(JSON.parse(conversation.slice(c.span.start, c.span.end)), (JSON.parse(conversation) as Record<string, unknown>)[c.name as string]);
  const weight = jsonAt(conversation, root, ['mapping', 'n~2', 'message', 'weight'])!;
  assert.equal(conversation.slice(weight.start, weight.end), '1.5', 'a number as written');
  const flags = jsonChildren(conversation, jsonAt(conversation, root, ['flags'])!).children;
  assert.deepEqual(flags.map(f => [f.name, f.span.kind, conversation.slice(f.span.start, f.span.end)]), [
    [0, 'boolean', 'true'], [1, 'boolean', 'false'], [2, 'null', 'null'], [3, 'number', '-0.25'], [4, 'number', '12000'],
  ]);
  assert.equal(jsonAt(conversation, root, ['flags', '5']), null);
  assert.equal(jsonAt(conversation, root, ['flags', '01']), null, 'a position is written without leading zeros');
  assert.equal(jsonAt(conversation, root, ['title', 'x']), null);
  assert.equal(jsonAt(conversation, root, ['nope']), null);
  // Exactly as written, whatever the spelling: a minified export is read the same way.
  const tight = '{"a":[1,{"b":"}]\\"{"}],"c":"x"}';
  assert.deepEqual(jsonChildren(tight, jsonRoot(tight)).children.map(c => c.name), ['a', 'c']);
  assert.equal(jsonAt(tight, jsonRoot(tight), ['a', '1', 'b'])!.end - jsonAt(tight, jsonRoot(tight), ['a', '1', 'b'])!.start, '"}]\\"{"'.length);
});

test('text that is not JSON is refused with where it goes wrong', () => {
  for (const bad of ['', '{', '{"a" 1}', '{"a":1,}', '[1 2]', '{"a":1} x', 'nul', '"\u0001"', '{a:1}']) {
    assert.throws(() => {
      const root = jsonRoot(bad);
      const walk = (span: ReturnType<typeof jsonRoot>): void => {
        for (const c of jsonChildren(bad, span).children) walk(c.span);
      };
      walk(root);
    }, JsonShapeError, JSON.stringify(bad));
  }
});

test('Structure lists the part opened, then what its parts hold, level by level, inside its row budget', () => {
  const top = structureOf(conversation, '', 0)!;
  assert.equal(top.kind, 'object');
  assert.equal(top.count, 5);
  assert.deepEqual(top.rows.map(r => [r.name, r.kind, r.count ?? r.value]), [
    ['title', 'string', 'Lanternfish'], ['mapping', 'object', 2], ['empty', 'object', 0], ['none', 'array', 0], ['flags', 'array', 5],
  ]);
  const mapping = top.rows[1]!;
  assert.deepEqual(mapping.children!.map(c => c.name), ['n/1', 'n~2']);
  assert.equal(mapping.children![1]!.at, '/mapping/n~02');
  // A text is shown as its characters, escapes read.
  const parts = structureOf(conversation, '/mapping/n~02/message/content/parts', 0)!;
  assert.deepEqual(parts.path.slice(0, 2), [{ name: 'mapping', at: '/mapping' }, { name: 'n~2', at: '/mapping/n~02' }]);
  assert.deepEqual(parts.rows.map(r => [r.name, r.value]), [[0, 'Hello "there"\n'], [1, 'é😀']]);
  const one = structureOf(conversation, '/mapping/n~02/message/content/parts/1', 0)!;
  assert.deepEqual([one.kind, one.value, one.path.at(-1)], ['string', 'é😀', { name: 1, at: '/mapping/n~02/message/content/parts/1' }]);
  assert.equal(Buffer.from(conversation).subarray(one.startByte).toString().slice(0, 4), '"é😀');
  assert.equal(structureOf(conversation, '/mapping/nope', 0), null);

  // A big export: the page draws at most STRUCTURE_ROWS rows, RAW_STRUCTURE_PAGE of the part opened, STRUCTURE_NESTED
  // inside each, STRUCTURE_DEPTH levels deep, the first level whole before any of the second.
  const nodes = Object.fromEntries(
    Array.from({ length: 250 }, (_, i) => [`node-${i}`, { id: `node-${i}`, message: { content: { parts: ['x'.repeat(STRUCTURE_TEXT.chars + 50)] }, deep: { a: { b: { c: 1 } } } }, children: [] }]),
  );
  const big = JSON.stringify({ title: 'Big', mapping: nodes });
  const rows = (list: RawStructureRow[]): number => list.reduce((n, r) => n + 1 + (r.children ? rows(r.children) : 0), 0);
  const depth = (list: RawStructureRow[]): number => list.reduce((d, r) => Math.max(d, r.children ? 1 + depth(r.children) : 1), 0);
  const opened = structureOf(big, '/mapping', 0)!;
  assert.equal(opened.count, 250);
  assert.equal(opened.rows.length, RAW_STRUCTURE_PAGE);
  assert.ok(rows(opened.rows) <= STRUCTURE_ROWS, `${rows(opened.rows)} rows`);
  assert.ok(depth(opened.rows) <= STRUCTURE_DEPTH);
  assert.ok(opened.rows[0]!.children, 'the first parts are drawn');
  assert.equal(opened.rows[RAW_STRUCTURE_PAGE - 1]!.children, undefined, 'the last of the page is a link: the rows ran out');
  const second = structureOf(big, '/mapping', RAW_STRUCTURE_PAGE)!;
  assert.equal(second.from, RAW_STRUCTURE_PAGE);
  assert.equal(second.rows[0]!.name, `node-${RAW_STRUCTURE_PAGE}`);
  assert.equal(structureOf(big, '/mapping', 10_000)!.from, 0, 'past the end: the first values');
  const nested = structureOf(big, '', 0)!.rows[1]!;
  assert.equal(nested.children!.length, STRUCTURE_NESTED);
  // A long text in a row is cut, and its length said; opened on its own it shows up to STRUCTURE_TEXT_OPENED.
  const part = structureOf(big, '/mapping/node-0/message/content/parts', 0)!.rows[0]!;
  assert.equal(part.value!.length, STRUCTURE_TEXT.chars);
  assert.equal(part.length, STRUCTURE_TEXT.chars + 50);
  const long = JSON.stringify({ t: '😀'.repeat(STRUCTURE_TEXT_OPENED.chars) });
  const text = structureOf(long, '/t', 0)!;
  assert.equal(text.length, STRUCTURE_TEXT_OPENED.chars * 2);
  assert.ok(!/[\ud800-\udbff]$/.test(text.value!), 'never cut inside a character');
});

test('a name or a path that would not fit is cut or left out, and the value is still listed', () => {
  const long = 'k'.repeat(1_000_000);
  const t = JSON.stringify({ [long]: { inside: 1 }, ['"'.repeat(60)]: 'x', 'q"q': { 'a/b': 2 } });
  const [first, quoted, escaped] = structureOf(t, '', 0)!.rows;
  assert.equal(first!.name, 'k'.repeat(STRUCTURE_NAME.chars));
  assert.deepEqual([first!.nameLength, first!.at, first!.count], [1_000_000, null, 1]);
  assert.equal(first!.children![0]!.at, null, 'nothing below it can be opened either');
  assert.ok((quoted!.name as string).length < 60, 'cut by what it weighs in the page');
  // A name written with escapes opens by its own characters, and a name with a slash as RFC 6901 spells it.
  assert.equal(escaped!.at, '/q"q');
  assert.equal(structureOf(t, '/q"q/a~1b', 0)!.value, '2');
  assert.equal(structureOf('{"caf\\u00e9":1}', '/café', 0)!.value, '1');
});

test('the query: a pointer that starts with a slash and fits an address, and a multiple of a page', () => {
  assert.deepEqual(RawStructureQuery.parse({}), { at: '', from: 0 });
  assert.deepEqual(RawStructureQuery.parse({ at: '/a', from: '73' }), { at: '/a', from: RAW_STRUCTURE_PAGE });
  for (const at of ['a', `/${'é'.repeat(RAW_STRUCTURE_AT_WEIGHT / 6)}`, '/\ud800']) assert.equal(RawStructureQuery.safeParse({ at }).success, false, at);
});

test('the largest raw exports it draws: an answer of at most 32 KB, in time for a page', () => {
  const fill = (piece: string) => Array(Math.floor((RAW_STRUCTURE_MAX_BYTES - 20) / (Buffer.byteLength(piece) + 1))).fill(piece).join(',');
  const heavyName = (i: number) => `${i}${'日'.repeat(12)}`;
  const heavy = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [heavyName(i), Object.fromEntries(Array.from({ length: 20 }, (_, j) => [heavyName(j), '日"'.repeat(600)]))]));
  const cases: Array<[string, string, string, number]> = [
    ['two million numbers in one list', `{"a":[${fill('1')}]}`, '/a', 2_000_000],
    ['empty lists', `{"a":[${fill('[]')}]}`, '/a', 0],
    ['heavy names and texts at every level', JSON.stringify(heavy), '', 0],
    ['heavy names and texts, one level down', JSON.stringify({ [heavyName(0)]: heavy }), `/${heavyName(0)}`, 0],
    ['one text, all quotation marks', JSON.stringify({ a: '"'.repeat(2_000_000) }), '/a', 0],
    ['one text, three bytes a character', JSON.stringify({ a: '日'.repeat(1_300_000) }), '/a', 0],
    ['a name of four million characters', JSON.stringify({ ['k'.repeat(4_000_000)]: { a: 1 } }), '', 0],
  ];
  for (const [what, t, at, from] of cases) {
    assert.ok(Buffer.byteLength(t) <= RAW_STRUCTURE_MAX_BYTES, what);
    const started = performance.now();
    const part = structureOf(t, at, from)!;
    const ms = performance.now() - started;
    RawStructurePart.parse(part);
    const kb = Buffer.byteLength(JSON.stringify(part)) / 1024;
    console.log(`${what}: ${kb.toFixed(1)} KB in ${ms.toFixed(0)} ms`);
    assert.ok(kb <= 32, `${what}: ${kb.toFixed(1)} KB`);
    // About 100 ms here; the limit only catches a cost that grows out of hand on a busy machine.
    assert.ok(ms < 2000, `${what}: ${ms.toFixed(0)} ms`);
  }
});
