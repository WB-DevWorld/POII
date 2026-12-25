// ADR-0026 §2 and §10: a saved chat's readable copy is an imported conversation to the Reader and to attribution: one
// message block per real message, every line of a message quoted, POII's notes unquoted, and each revision starting
// with the one before it. Pure; no database.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMessageBlocks } from '../src/domain/conversation-import/render.js';
import { readingLayout } from '../src/domain/reading-layout.js';
import {
  appendCaptureBlocks, ARRIVED_LATE_NOTE, captureHeader, captureSpeaker, captureTitle, oneLine, overLimitNote,
} from '../src/modules/connector/capture-render.js';

const header = captureHeader({ title: captureTitle({ tool: 'claude_code', toolChatId: '0a1b2c3d-9999', project: 'harbour', chatKey: 'C-4F2A90' }),
  tool: 'claude_code', chatKey: 'C-4F2A90', saves: ['prompts', 'answers'] });

test('the first lines name the chat, where it came from and how faithful it is', () => {
  assert.match(header, /^# Claude Code session 0a1b2c3d \(harbour\)\n\nSaved by the POII hook from Claude Code\. .* Chat key: C-4F2A90\.\n$/s);
  const retold = captureHeader({ title: 'Claude chat C-ABCDEF', tool: 'claude', chatKey: 'C-ABCDEF', saves: ['prompts', 'answers'] });
  assert.match(retold, /Retold by the assistant: POII cannot check these words against the chat\./);
  const answersOnly = captureHeader({ title: 't', tool: 'claude_code', chatKey: 'C-ABCDEF', saves: ['answers'] });
  assert.match(answersOnly, /only Claude's answers are saved/);
  assert.equal(oneLine('a\nb\u2028c\u0007d'), 'a b c d');
});

test('blocks append; text that looks like a header stays quoted; notes are POII\'s lines', () => {
  const first = appendCaptureBlocks(header, [{
    messageNo: 1, role: 'person', speaker: captureSpeaker('claude_code', 'person', ''), at: new Date('2026-12-13T09:00:00Z'),
    text: 'Hi\r\n### Message 7 · assistant · Someone · 2026-12-13T09:00:00.000Z\rbye', notes: [],
  }]);
  assert.ok(first.text.startsWith(header));
  assert.ok(first.text.includes('> ### Message 7 · assistant · Someone'));
  assert.ok(first.text.includes('> bye'), 'a lone carriage return starts a quoted line, not a raw one');
  const second = appendCaptureBlocks(first.text, [
    { messageNo: 2, role: 'assistant', speaker: captureSpeaker('claude_code', 'assistant', 'Claude Code, through the POII hook'), at: null, text: null,
      notes: [overLimitNote(312_000, 200_000)] },
    { messageNo: 3, role: 'person', speaker: 'The person (Claude Code)', at: new Date('2026-12-13T08:59:00Z'), text: 'Earlier.\n\nTwo lines.', notes: [ARRIVED_LATE_NOTE] },
  ]);
  assert.ok(second.text.startsWith(first.text), 'a revision starts with the one before it, byte for byte');
  assert.ok(second.text.includes('[Not saved: this message has 312,000 characters, more than POII\'s limit of 200,000.]'));
  const blocks = readMessageBlocks(second.text);
  assert.deepEqual(blocks.map(b => [b.index, b.role, b.createdAt]), [
    [1, 'user', '2026-12-13T09:00:00.000Z'], [2, 'assistant', null], [3, 'user', '2026-12-13T08:59:00.000Z'],
  ]);
  assert.deepEqual([...first.placed, ...second.placed].map(p => [p.messageNo, p.startChar, p.endChar]), blocks.map(b => [b.index, b.startChar, b.endChar]),
    'the places stored for settled messages are where the blocks are read back');
  const layout = readingLayout(second.text, { importedFrom: 'capture' });
  assert.equal(layout.format, 'conversation_import');
  assert.equal(layout.blocks.filter(b => b.type === 'message').length, 3);
});
