// ADR-0023 §8, "the readable copy is made from it and can be made again": for every fixture conversation, the exact
// bytes the streaming reader cuts out of the export render to exactly the text the importer stores for it, whatever
// the file's spacing; and the reader gives each conversation's bytes and where they sit, wherever the stream is cut.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseConversationExport, renderConversation } from '../src/domain/conversation-import/index.js';
import { readableFromRawExport } from '../src/domain/export-library.js';
import { jsonArrayElements, type ArrayElement } from '../src/domain/json-array-stream.js';

const exportsDir = fileURLToPath(new URL('../../../fixtures/exports/', import.meta.url));
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

async function* chunks(bytes: Uint8Array, size: number) {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}

async function elementsOf(bytes: Uint8Array, size = 1 << 20): Promise<ArrayElement[]> {
  const out: ArrayElement[] = [];
  for await (const element of jsonArrayElements(chunks(bytes, size))) out.push(element);
  return out;
}

for (const name of ['chatgpt', 'claude'] as const) {
  test(`every ${name} fixture conversation: its raw bytes render to exactly the text the importer stores`, async () => {
    const text = readFileSync(join(exportsDir, `${name}-conversations.json`), 'utf8');
    const stored = new Map(parseConversationExport(JSON.parse(text)).conversations.map(c => [c.id, renderConversation(c).content]));
    assert.ok(stored.size >= 2, 'the fixture holds conversations');
    // The fixture as it is, and spelled two other ways: the text made from the bytes never depends on their spelling.
    const conversations = JSON.parse(text) as unknown[];
    const spellings = [text, JSON.stringify(conversations), `[\n${conversations.map(c => JSON.stringify(c, null, 3)).join(',\n')}\n]`];
    for (const spelling of spellings) {
      const bytes = Buffer.from(spelling, 'utf8');
      const elements = await elementsOf(bytes);
      assert.equal(elements.length, conversations.length);
      const seen = new Set<string>();
      for (const element of elements) {
        assert.ok(bytes.subarray(element.byteStart, element.byteEnd).equals(element.bytes), 'the bytes are where the reader says');
        const again = readableFromRawExport(element.bytes);
        assert.ok(again.ok, again.ok ? '' : again.reason);
        assert.equal(again.provider, name);
        assert.equal(again.content, stored.get(again.parsed.id), `conversation ${again.parsed.id}`);
        assert.equal(again.contentSha256, sha(again.content));
        seen.add(again.parsed.id);
      }
      assert.deepEqual([...seen].sort(), [...stored.keys()].sort(), 'every conversation');
    }
  });
}

test('bytes that are not one conversation make no readable copy', () => {
  for (const bytes of ['', '{', '[]', '42', '{"hello":"world"}', '[{"uuid":"x"}]']) {
    const made = readableFromRawExport(Buffer.from(bytes, 'utf8'));
    assert.equal(made.ok, false, JSON.stringify(bytes));
  }
});

test('each element comes out as its exact bytes, with where they start and end, wherever the stream is cut', async () => {
  // Spaces and line ends of both kinds around elements, a byte-order mark, an escape and a character of four bytes.
  const elements = ['{"a":"caf\\u00e9 ☕ 😀","b":[1, 2 ,3]}', '{ "x" : { "y" : "]},[" } }', '7', '"s"'];
  const file = `﻿ \r\n[\t${elements[0]} ,\r\n  ${elements[1]},${elements[2]} , ${elements[3]}\n]\n`;
  const bytes = Buffer.from(file, 'utf8');
  for (const size of [1, 2, 3, 4, 7, 64, 1 << 20]) {
    const got = await elementsOf(bytes, size);
    assert.deepEqual(got.map(e => e.bytes.toString('utf8')), elements, `chunks of ${size} bytes`);
    for (const element of got) {
      assert.ok(bytes.subarray(element.byteStart, element.byteEnd).equals(element.bytes), `chunks of ${size}: element ${element.index} is at its range`);
      assert.equal(element.text, element.bytes.toString('utf8'));
    }
  }
});

test('bytes that are not valid UTF-8 inside a string are kept as they are, never replaced', async () => {
  const head = Buffer.from('[{"a":"', 'utf8');
  const odd = Buffer.from([0xff, 0xc3]);
  const tail = Buffer.from('"}]', 'utf8');
  const bytes = Buffer.concat([head, odd, tail]);
  for (const size of [1, 2, 5, 1 << 20]) {
    const [element] = await elementsOf(bytes, size);
    assert.ok(element);
    assert.ok(element.bytes.equals(bytes.subarray(1, bytes.length - 1)), `chunks of ${size}: the bytes as they were`);
    assert.ok(element.bytes.includes(odd));
  }
});
