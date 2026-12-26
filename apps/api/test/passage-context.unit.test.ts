import assert from 'node:assert/strict';
import { test } from 'node:test';
import { passageContext } from '../src/domain/passage-context.js';
import type { ReadingBlock } from '../src/domain/reading-layout.js';

test('where a passage sits: the words around it in its block, and the message it is in', () => {
  const text = 'Title line\nuser prompt: We said we would ship on Friday, not on Monday, because of the review.\nassistant: Fine.';
  const start = text.indexOf('ship on Friday');
  const end = start + 'ship on Friday'.length;
  const header = 'user prompt: '.length;
  const msgStart = text.indexOf('user prompt');
  const msgEnd = text.indexOf('\nassistant');
  const blocks: ReadingBlock[] = [
    { type: 'note', start: 0, end: 10, ranges: [[0, 10]] },
    { type: 'message', index: 1, role: 'user', speaker: 'user prompt', at: '2026-12-04T09:00:00.000Z', start: msgStart, end: msgEnd, ranges: [[msgStart + header, msgEnd]] },
    { type: 'message', index: 2, role: 'assistant', speaker: 'assistant', at: null, start: msgEnd + 1, end: text.length, ranges: [[msgEnd + 12, text.length]] },
  ];
  const at = passageContext(text, blocks, start, end);
  assert.deepEqual(at, {
    before: 'We said we would ',
    after: ', not on Monday, because of the review.',
    message: { index: 1, speaker: 'user prompt', at: '2026-12-04T09:00:00.000Z' },
  }, 'the message’s header line is left out');
  const short = passageContext(text, blocks, start, end, 10);
  assert.equal(short?.before, '…we would ', 'long words around it are shortened at a space');
  assert.equal(short?.after, ', not on…');
  assert.equal(passageContext('plain words here', [{ type: 'paragraph', start: 0, end: 16, ranges: [[0, 16]] }], 6, 11)?.message, null, 'a document has no message');
  assert.equal(passageContext(text, [], start, end), null, 'no block holds it');
});
