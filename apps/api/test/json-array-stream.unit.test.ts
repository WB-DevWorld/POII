// The streaming JSON array reader (ADR-0015 §4): every element comes out exactly as written, wherever the bytes
// are cut, and anything that is not a well-formed array is refused plainly.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jsonArrayElements, NotAJsonArray, type ArrayElement } from '../src/domain/json-array-stream.js';

async function* chunks(bytes: Uint8Array, sizes: number[]) {
  let at = 0;
  let i = 0;
  while (at < bytes.length) {
    const size = sizes[i++ % sizes.length]!;
    yield bytes.subarray(at, at + size);
    at += size;
  }
}

async function all(text: string, sizes = [1 << 20]): Promise<ArrayElement[]> {
  const out: ArrayElement[] = [];
  for await (const e of jsonArrayElements(chunks(Buffer.from(text, 'utf8'), sizes))) out.push(e);
  return out;
}

const elements = [
  '{"title":"He said \\"hi\\" {not a brace}","mapping":{"a":{"children":["b","c"]}},"n":[1,[2,[3]]]}',
  '{"emoji":"Grüße 😀 – ok","escaped":"back\\\\slash\\\\"}',
  '[1,2,{"x":"]"}]',
  '42',
  'true',
  'null',
  '"just a string, with a comma"',
];
const sample = `﻿  [\n  ${elements.join(' ,\n  ')}\n]\n`;

test('every element comes out exactly as written, wherever the bytes are cut (including inside a character)', async () => {
  for (const size of [1, 2, 3, 5, 7, 13, 64, 1 << 20]) {
    const got = await all(sample, [size]);
    assert.deepEqual(got.map(e => e.text), elements, `chunks of ${size} bytes`);
    assert.deepEqual(got.map(e => e.index), elements.map((_, i) => i));
    assert.deepEqual(got.map(e => ('value' in e ? e.value : undefined)), elements.map(t => JSON.parse(t)));
  }
});

test('an element that does not parse is reported with its position, and reading goes on', async () => {
  const got = await all('[{"a":1}, {"b": tru}, {"c":3}]');
  assert.equal(got.length, 3);
  assert.ok('value' in got[0]!);
  assert.ok('error' in got[1]! && got[1].index === 1);
  assert.deepEqual('value' in got[2]! ? got[2].value : null, { c: 3 });
});

test('an empty array gives nothing; anything else that is not a closed array is refused', async () => {
  assert.deepEqual(await all('[ ]'), []);
  for (const bad of ['', '   ', '{"a":1}', '"x"', '[{"a":1}', '[{"a":1}] trailing', 'garbage']) {
    await assert.rejects(all(bad), NotAJsonArray, JSON.stringify(bad));
  }
});

test('an element larger than the limit is refused', async () => {
  const big = `[${JSON.stringify({ text: 'x'.repeat(5000) })}]`;
  await assert.rejects(async () => {
    for await (const _ of jsonArrayElements(chunks(Buffer.from(big), [100]), 1000)) {
      // reading
    }
  }, NotAJsonArray);
});
