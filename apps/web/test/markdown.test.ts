import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markdownSpans, styledRuns, type MdSpan } from '../src/lib/markdown';

const show = (text: string, spans: MdSpan[]) => spans.map(s => `${s.kind}:${text.slice(s.start, s.end)}`);

test('strong, emphasis and inline code are styled with their markers kept as syntax', () => {
  const text = 'Each token is limited to **100 requests per minute** with a `Retry-After` header, *always*.';
  assert.deepEqual(show(text, markdownSpans(text)), [
    'syntax:**', 'strong:100 requests per minute', 'syntax:**',
    'syntax:`', 'code:Retry-After', 'syntax:`',
    'syntax:*', 'em:always', 'syntax:*',
  ]);
});

test('underscores, lone asterisks, multiplication and markers inside code are left alone', () => {
  const text = 'flag RL_RETRY_AFTER=false, 2 * 3 * 4, a * b, `**not bold**` and __init__';
  assert.deepEqual(show(text, markdownSpans(text)), ['syntax:`', 'code:**not bold**', 'syntax:`']);
});

test('a fenced block: its fence lines are syntax and the lines between are code, across paragraphs', () => {
  const text = ['Part B', '```', 'gateway: starting', '', 'service: ready **not bold**', '```', 'After **the** block'].join('\n');
  assert.deepEqual(show(text, markdownSpans(text)), [
    'syntax:```', 'code:gateway: starting', 'code:service: ready **not bold**', 'syntax:```',
    'syntax:**', 'strong:the', 'syntax:**',
  ]);
});

test('an unclosed fence makes the rest of the text code, and offsets always point into the text', () => {
  const text = 'a\n~~~ text\nx = 1\r\ny = 2';
  const spans = markdownSpans(text);
  assert.deepEqual(show(text, spans), ['syntax:~~~ text', 'code:x = 1\r', 'code:y = 2']);
  for (const s of spans) assert.ok(s.start >= 0 && s.end <= text.length && s.start < s.end);
});

test('styledRuns cuts a range at the spans and covers every character exactly once', () => {
  const text = 'say **this** now';
  const spans = markdownSpans(text);
  assert.deepEqual(styledRuns(0, text.length, spans), [
    { start: 0, end: 4, kind: null },
    { start: 4, end: 6, kind: 'syntax' },
    { start: 6, end: 10, kind: 'strong' },
    { start: 10, end: 12, kind: 'syntax' },
    { start: 12, end: 16, kind: null },
  ]);
  // A mark that starts inside the bold text: the run starts where the piece does.
  assert.deepEqual(styledRuns(8, 14, spans), [
    { start: 8, end: 10, kind: 'strong' },
    { start: 10, end: 12, kind: 'syntax' },
    { start: 12, end: 14, kind: null },
  ]);
  assert.deepEqual(styledRuns(3, 3, spans), [{ start: 3, end: 3, kind: null }]);
});
