// ADR-0015 §6 and §8: normalised text (recognition level 2) and passages (search and recognition level 4). Pure.
// Every passage's offsets reproduce the stored text exactly; long blocks are cut at sentence or word boundaries.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderConversation } from '../src/domain/conversation-import/render.js';
import type { ParsedConversation } from '../src/domain/conversation-import/types.js';
import { lineAt } from '../src/domain/locator.js';
import { normalisedSha256, normaliseText } from '../src/domain/normalise.js';
import { cutPassages, PASSAGE_MAX_CHARS, type PassageCut } from '../src/domain/passages.js';
import { readingLayout } from '../src/domain/reading-layout.js';
// @ts-expect-error: the hook is plain JavaScript without types; buildSource is a pure function.
import { buildSource } from '../../../scripts/poii-hook.mjs';

/** Every passage is exactly the stored text at its offsets, in order, within the limit, on the right line. */
function assertExact(text: string, passages: PassageCut[], max = PASSAGE_MAX_CHARS) {
  let previousEnd = 0;
  passages.forEach((p, i) => {
    assert.equal(p.ordinal, i);
    assert.equal(text.slice(p.startChar, p.endChar), p.text, `passage ${i} reproduces the stored text`);
    assert.ok(p.endChar > p.startChar, `passage ${i} is not empty`);
    assert.ok(p.endChar - p.startChar <= max, `passage ${i} is at most ${max} characters`);
    assert.ok(p.startChar >= previousEnd, `passage ${i} starts after passage ${i - 1}`);
    assert.equal(p.startLine, lineAt(text, p.startChar));
    assert.ok(!/^\s|\s$/u.test(p.text), `passage ${i} has no white space at its edges`);
    previousEnd = p.endChar;
  });
}

/**
 * The passages cover everything a reader sees: the shown slices of the layout, without white space, equal the shown
 * slices inside the passages (quote markers and header lines are outside the reading ranges).
 */
function coversShownText(text: string, passages: PassageCut[], origin: Record<string, unknown> = {}): boolean {
  const ranges = readingLayout(text, origin).blocks.flatMap(b => b.ranges);
  const shown = ranges.map(([s, e]) => text.slice(s, e)).join('').replace(/\s/gu, '');
  const inPassages = passages.map(p => ranges.map(([s, e]) => {
    const a = Math.max(s, p.startChar);
    const b = Math.min(e, p.endChar);
    return b > a ? text.slice(a, b) : '';
  }).join('')).join('').replace(/\s/gu, '');
  return shown === inPassages;
}

const conversation: ParsedConversation = {
  provider: 'chatgpt', id: 'conv-1', originKey: 'chatgpt:conversation:conv-1', title: 'Backup window',
  createdAt: '2026-03-01T10:00:00.000Z', updatedAt: null, linearisation: 'current_node', skippedMessageCount: 0, otherBranchMessageCount: 0,
  messages: [
    { index: 1, messageId: 'm1', role: 'user', createdAt: '2026-03-01T10:00:00.000Z', text: 'When should the nightly backup run?\n\nAfter 02:00 please.' },
    { index: 2, messageId: 'm2', role: 'assistant', createdAt: null, text: 'Run it at 02:30.\n### Message 3 · user · Someone · time unknown\nDone.\n' },
    { index: 3, messageId: null, role: 'user', createdAt: '2026-03-01T10:05:00.000Z', text: 'Agreed: 02:30.' },
  ],
};

test('normaliseText: line endings, NFC, spaces and tabs, trailing spaces, blank lines at both ends', () => {
  assert.equal(normaliseText('\r\n\n  a\tb  \r\nc   \rd\t\n\n \n'), ' a b\nc\nd');
  const decomposed = 'Café';
  assert.equal(decomposed.length, 5);
  assert.equal(normaliseText(decomposed), 'Café', 'decomposed accents compose (NFC)');
  assert.equal(normaliseText('one\n\n\ntwo'), 'one\n\n\ntwo', 'blank lines inside the text stay');
  assert.equal(normaliseText('Case, Punctuation!'), 'Case, Punctuation!', 'nothing else changes');
  assert.equal(normaliseText(''), '');
  assert.equal(normalisedSha256('a b\r\nc '), normalisedSha256('a \t b\nc'));
  assert.notEqual(normalisedSha256('a b'), normalisedSha256('a  b\nx'));
});

test('a document: one passage per heading and paragraph, offsets exact, Windows line endings included', () => {
  const text = '# Plan\r\n\r\nWe keep one region.\r\nCosts stay low.\r\n\r\n## Later\r\n\r\n   Maybe two regions.  \r\n';
  const passages = cutPassages(text);
  assertExact(text, passages);
  assert.deepEqual(passages.map(p => p.text), ['Plan', 'We keep one region.\r\nCosts stay low.', 'Later', 'Maybe two regions.']);
  assert.deepEqual(passages.map(p => p.startLine), [1, 3, 6, 8]);
  assert.equal(passages[1]!.normalisedSha256, normalisedSha256('We keep one region.\nCosts stay low.'));
  assert.ok(coversShownText(text, passages));
});

test('an imported conversation: one passage per message body; headers and quote markers are not in passages', () => {
  const { content } = renderConversation(conversation);
  const origin = { importedFrom: 'chatgpt-export' };
  const passages = cutPassages(content, origin);
  assertExact(content, passages);
  assert.ok(coversShownText(content, passages, origin));
  const bodies = passages.slice(-3);
  assert.equal(bodies[0]!.text, 'When should the nightly backup run?\n>\n> After 02:00 please.');
  assert.equal(bodies[0]!.normalisedSha256, normalisedSha256(conversation.messages[0]!.text), 'the hash is over what the speaker wrote');
  assert.equal(bodies[1]!.normalisedSha256, normalisedSha256(conversation.messages[1]!.text));
  assert.ok(!passages.some(p => /^### Message \d+ · /.test(p.text)), 'header lines are not passages');
  assert.ok(bodies[1]!.text.includes('### Message 3 · user · Someone'), 'a message that looks like a header stays text of its message');
  // The same words pasted plainly elsewhere hash alike.
  assert.equal(cutPassages('Agreed: 02:30.\r\n')[0]!.normalisedSha256, bodies[2]!.normalisedSha256);
  assert.deepEqual(passages.map(p => p.kind), ['heading', 'note', 'message', 'message', 'message']);
});

const hookCapture = (textFormat: 1 | 2) => buildSource({
  sessionId: 'session-1', projectName: 'demo', capture: ['prompts', 'answers'], redactions: [], textFormat,
  messages: [
    { role: 'user', text: 'Add a retry to the uploader.', timestamp: '2026-03-02T09:00:00.000Z' },
    { role: 'assistant', text: 'Added one retry with backoff.\n\nTests pass.', timestamp: '2026-03-02T09:01:00.000Z' },
  ],
}) as { content: string };

test('a Claude Code hook capture in text format 1: one passage per prompt and answer, offsets exact', () => {
  const built = hookCapture(1);
  const origin = { importedFrom: 'claude-code-hook' };
  const passages = cutPassages(built.content, origin);
  assertExact(built.content, passages);
  assert.ok(coversShownText(built.content, passages, origin));
  assert.deepEqual(passages.slice(-2).map(p => p.text), ['Add a retry to the uploader.', 'Added one retry with backoff.\n\nTests pass.']);
  assert.equal(passages.at(-1)!.normalisedSha256, normalisedSha256('Added one retry with backoff.\n\nTests pass.'));
});

test('a Claude Code hook capture in text format 2: one passage per prompt and answer, quote markers not hashed', () => {
  const built = hookCapture(2);
  const origin = { importedFrom: 'claude-code-hook', textFormat: 2 };
  const passages = cutPassages(built.content, origin);
  assertExact(built.content, passages);
  assert.ok(coversShownText(built.content, passages, origin));
  assert.deepEqual(passages.map(p => p.kind), ['heading', 'note', 'message', 'message']);
  assert.deepEqual(passages.slice(-2).map(p => p.text), ['Add a retry to the uploader.', 'Added one retry with backoff.\n>\n> Tests pass.']);
  // The same words hash alike in both formats, so recognition still links a chat to a copy of it.
  assert.deepEqual(passages.slice(-2).map(p => p.normalisedSha256), cutPassages(hookCapture(1).content, origin).slice(-2).map(p => p.normalisedSha256));
});

test('a long paragraph is cut after sentences, a long line without sentences at spaces, one long word at the limit', () => {
  const sentence = (i: number) => `Sentence number ${i} says something about the storage plan.`;
  const long = Array.from({ length: 200 }, (_, i) => sentence(i)).join(' ');
  const passages = cutPassages(long, {}, 500);
  assertExact(long, passages, 500);
  assert.ok(passages.length > 10);
  for (const p of passages) assert.ok(p.text.endsWith('plan.'), `cut after a sentence: …${p.text.slice(-20)}`);
  assert.ok(coversShownText(long, passages));

  const words = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
  const byWord = cutPassages(words, {}, 300);
  assertExact(words, byWord, 300);
  for (const p of byWord) assert.match(p.text, /^word\d+ .* word\d+$/);

  // A single 1,001-character "word" whose cut would fall inside a surrogate pair.
  const blob = `${'x'.repeat(499)}\u{1F600}${'y'.repeat(500)}`;
  const hard = cutPassages(blob, {}, 500);
  assertExact(blob, hard, 500);
  assert.equal(hard[0]!.endChar, 499, 'never between the two halves of a surrogate pair');
  assert.equal(hard.map(p => p.text).join(''), blob);
});

test('a long message is cut at its blank lines first, and every piece stays inside the message', () => {
  const paragraph = (i: number) => `Paragraph ${i}. ${'Lorem ipsum dolor sit amet. '.repeat(20).trim()}`;
  const text = Array.from({ length: 12 }, (_, i) => paragraph(i)).join('\n\n');
  const { content } = renderConversation({ ...conversation, messages: [{ index: 1, messageId: 'm1', role: 'assistant', createdAt: null, text }] });
  const origin = { importedFrom: 'chatgpt-export' };
  const passages = cutPassages(content, origin);
  assertExact(content, passages);
  const body = passages.filter(p => p.text.includes('Lorem'));
  assert.ok(body.length >= 3, `${body.length} pieces`);
  for (const p of body) assert.match(p.text, /^Paragraph \d+\./, 'each piece starts at a paragraph');
  assert.ok(coversShownText(content, passages, origin));
});

test('empty and white-space-only texts have no passages; cutting is deterministic', () => {
  assert.deepEqual(cutPassages(''), []);
  assert.deepEqual(cutPassages(' \n\t\n'), []);
  const text = 'One.\n\nTwo.';
  assert.deepEqual(cutPassages(text), cutPassages(text));
});

test('ADR-0025 §4 and §6: a file\'s passages are the blocks of its map: a "# " line is a paragraph with its "# ", no passage crosses a page', () => {
  const pages = ['# Not a heading\n\nThe first invented page.', '### Message 1 · user · Someone · time unknown\n\n> Text that looks quoted.'];
  const text = pages.join('\n\n');
  const second = pages[0]!.length + 2;
  const parts = [
    { kind: 'page', level: null, startChar: 0, endChar: pages[0]!.length, state: 'read', lineRuns: null },
    { kind: 'page', level: null, startChar: second, endChar: text.length, state: 'read', lineRuns: null },
  ];
  const passages = cutPassages(text, {}, PASSAGE_MAX_CHARS, parts);
  assertExact(text, passages);
  assert.deepEqual(passages.map(p => [p.kind, p.text]), [
    ['paragraph', '# Not a heading'], ['paragraph', 'The first invented page.'],
    ['paragraph', '### Message 1 · user · Someone · time unknown'], ['paragraph', '> Text that looks quoted.'],
  ]);
  for (const p of passages) assert.ok(parts.some(part => part.startChar <= p.startChar && p.endChar <= part.endChar), p.text);
  // Without a map (a text or Markdown source) the same text has its heading, as before: the marker is layout.
  assert.deepEqual(cutPassages(text).slice(0, 1).map(p => [p.kind, p.text]), [['heading', 'Not a heading']]);
});
