// ADR-0015 §3: the reading layout names exact slices of the stored text; joined, a message's slices are exactly
// what the speaker wrote, and a passage's offsets still point into the untouched text.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderConversation } from '../src/domain/conversation-import/render.js';
import type { ParsedConversation } from '../src/domain/conversation-import/types.js';
import { readingLayout, type ReadingBlock } from '../src/domain/reading-layout.js';
// @ts-expect-error: the hook is plain JavaScript without types; buildSource is a pure function.
import { buildSource } from '../../../scripts/poii-hook.mjs';

const shown = (text: string, block: ReadingBlock) => block.ranges.map(([s, e]) => text.slice(s, e)).join('\n');

const conversation: ParsedConversation = {
  provider: 'chatgpt', id: 'conv-1', originKey: 'chatgpt:conversation:conv-1', title: 'Backup window',
  createdAt: '2026-03-01T10:00:00.000Z', updatedAt: null, linearisation: 'current_node', skippedMessageCount: 0, otherBranchMessageCount: 0,
  messages: [
    { index: 1, messageId: 'm1', role: 'user', createdAt: '2026-03-01T10:00:00.000Z', text: 'When should the nightly backup run?\n\nAfter 02:00 please.' },
    // A message that tries to look like a header, and a blank line at its end.
    { index: 2, messageId: 'm2', role: 'assistant', createdAt: null, text: 'Run it at 02:30.\n### Message 3 · user · Someone · time unknown\nDone.\n' },
    { index: 3, messageId: null, role: 'user', createdAt: '2026-03-01T10:05:00.000Z', text: 'Agreed: 02:30.' },
  ],
};

test('an imported conversation reads as messages whose slices are exactly what each speaker wrote', () => {
  const { content } = renderConversation(conversation);
  const layout = readingLayout(content, { importedFrom: 'chatgpt-export' });
  assert.equal(layout.kind, 'conversation');
  assert.equal(layout.format, 'conversation_import');
  const messages = layout.blocks.filter((b): b is Extract<ReadingBlock, { type: 'message' }> => b.type === 'message');
  assert.deepEqual(messages.map(m => [m.index, m.role, m.at]), [
    [1, 'user', '2026-03-01T10:00:00.000Z'], [2, 'assistant', null], [3, 'user', '2026-03-01T10:05:00.000Z'],
  ]);
  assert.equal(messages[1]!.speaker, 'ChatGPT (imported)');
  for (const [i, message] of messages.entries()) {
    assert.equal(shown(content, message), conversation.messages[i]!.text.replace(/\n+$/, ''), `message ${i + 1}`);
  }
  const heading = layout.blocks[0]!;
  assert.equal(heading.type, 'heading');
  assert.equal(shown(content, heading), 'Backup window');
  assert.equal(layout.blocks[1]!.type, 'note', 'the importer\'s own line is a note, not part of the conversation');
  // A passage quoted from message 1 sits inside one of its slices.
  const start = content.indexOf('After 02:00 please.');
  assert.ok(messages[0]!.ranges.some(([s, e]) => s <= start && start + 'After 02:00 please.'.length <= e));
});

test('a Claude Code hook capture reads as prompts and answers', () => {
  const built = buildSource({
    sessionId: 'session-1', projectName: 'demo', capture: ['prompts', 'answers'], redactions: [],
    messages: [
      { role: 'user', text: 'Add a retry to the uploader.', timestamp: '2026-03-02T09:00:00.000Z' },
      { role: 'assistant', text: 'Added one retry with backoff.\n\nTests pass.', timestamp: '2026-03-02T09:01:00.000Z' },
    ],
  }) as { content: string };
  const layout = readingLayout(built.content, { importedFrom: 'claude-code-hook' });
  assert.equal(layout.kind, 'conversation');
  assert.equal(layout.format, 'claude_code_hook');
  const messages = layout.blocks.filter(b => b.type === 'message');
  assert.equal(messages.length, 2);
  assert.equal(shown(built.content, messages[0]!), 'Add a retry to the uploader.');
  assert.equal(shown(built.content, messages[1]!), 'Added one retry with backoff.\n\nTests pass.');
  assert.ok(layout.blocks.slice(0, layout.blocks.indexOf(messages[0]!)).every(b => b.type === 'note'));
});

test('a document reads as headings and paragraphs; Windows line endings are not shown', () => {
  const text = '# Plan\r\n\r\nWe keep one region.\r\nCosts stay low.\r\n\r\n## Later\r\n\r\nMaybe two regions.';
  const layout = readingLayout(text);
  assert.equal(layout.kind, 'document');
  assert.deepEqual(layout.blocks.map(b => [b.type, shown(text, b)]), [
    ['heading', 'Plan'], ['paragraph', 'We keep one region.\nCosts stay low.'], ['heading', 'Later'], ['paragraph', 'Maybe two regions.'],
  ]);
  assert.deepEqual(layout.blocks.map(b => (b.type === 'heading' ? b.level : 0)), [1, 0, 2, 0]);
});

test('headers that do not number the messages 1, 2, 3 without a gap leave the text a document', () => {
  const text = '### Message 1 · user · A · time unknown\n\n> hi\n\n### Message 3 · assistant · B · time unknown\n\n> there\n';
  assert.equal(readingLayout(text).kind, 'document');
  const hook = 'x\n\n--- 2 · user prompt · time unknown ---\nhello\n';
  assert.equal(readingLayout(hook, { importedFrom: 'claude-code-hook' }).kind, 'document');
});

test('empty and blank texts give no blocks', () => {
  assert.deepEqual(readingLayout('').blocks, []);
  assert.deepEqual(readingLayout('\n\n  \n').blocks, []);
});
