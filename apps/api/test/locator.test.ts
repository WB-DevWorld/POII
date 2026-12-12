import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { Locator } from '@poii/contracts';
import { AppError } from '../src/common/errors.js';
import { computeLocator, lineAt, MAX_EXCERPT_CHARS, reanchor } from '../src/domain/locator.js';
import { countLines } from '../src/domain/text.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const REV = '01900000-0000-7000-8000-000000000001';

test('locator: offsets, 1-based lines, exact excerpt and hash', () => {
  const text = 'line one\nline two\nline three\n';
  const start = text.indexOf('two');
  const end = text.indexOf('three') + 'three'.length;
  const locator = computeLocator(text, REV, start, end);
  assert.deepEqual(locator, {
    revisionId: REV, startChar: start, endChar: end, startLine: 2, endLine: 3,
    excerpt: 'two\nline three', excerptSha256: sha('two\nline three'),
  });
  Locator.parse(locator);
  assert.equal(lineAt(text, 0), 1);
  assert.equal(lineAt(text, text.indexOf('line two')), 2);
});

test('locator: a span ending with its newline stays on its last line', () => {
  const text = 'a\nb\nc';
  const locator = computeLocator(text, REV, 2, 4); // "b\n"
  assert.equal(locator.startLine, 2);
  assert.equal(locator.endLine, 2);
});

test('locator: offsets are UTF-16 code units', () => {
  const text = 'emoji 😀 then ü and 中文';
  const start = text.indexOf('then');
  const locator = computeLocator(text, REV, start, text.length);
  assert.equal(start, 9); // the emoji is two code units
  assert.equal(locator.excerpt, 'then ü and 中文');
  assert.equal(locator.excerptSha256, sha('then ü and 中文'));
});

test('locator: excerpt is truncated to 4000 chars, hash covers the full span', () => {
  const text = 'x'.repeat(5000) + '\nend';
  const locator = computeLocator(text, REV, 0, text.length);
  assert.equal(locator.excerpt.length, MAX_EXCERPT_CHARS);
  assert.equal(locator.excerptSha256, sha(text));
  assert.equal(locator.endLine, 2);
});

test('locator: empty or out-of-range spans are refused with invalid_span', () => {
  for (const [s, e] of [[3, 3], [5, 2], [0, 100], [-1, 2]] as const) {
    assert.throws(() => computeLocator('short', REV, s, e), (error: unknown) => error instanceof AppError && error.code === 'invalid_span' && error.status === 400);
  }
});

test('re-anchoring: exact, moved (nearest occurrence) and lost', () => {
  const v1 = 'alpha line\nbeta line\ngamma line\n';
  const v2 = 'alpha line\nNEW intro text\ngamma line\n';
  const alpha = { s: 0, e: 'alpha line'.length };
  assert.deepEqual(reanchor(v1, alpha.s, alpha.e, v2), { result: 'exact', startChar: 0, endChar: 10 });
  const gs = v1.indexOf('gamma line');
  assert.deepEqual(reanchor(v1, gs, gs + 10, v2), { result: 'moved', startChar: v2.indexOf('gamma line'), endChar: v2.indexOf('gamma line') + 10 });
  const bs = v1.indexOf('beta line');
  assert.deepEqual(reanchor(v1, bs, bs + 9, v2), { result: 'lost' });
  // Several occurrences: the one nearest the old offset wins.
  const old = 'aaa X bbb';
  const next = 'pre aaa X bbb post X';
  assert.deepEqual(reanchor(old, 4, 5, next), { result: 'moved', startChar: 8, endChar: 9 });
});

test('countLines ignores a trailing newline', () => {
  assert.equal(countLines(''), 0);
  assert.equal(countLines('one'), 1);
  assert.equal(countLines('one\n'), 1);
  assert.equal(countLines('one\ntwo'), 2);
  assert.equal(countLines('one\n\n'), 2);
});

// The character-by-character count the locator used before it walked from newline to newline (CodeQL
// js/loop-bound-injection): kept here as the reference the new count must match exactly.
function referenceLineAt(text: string, offset: number): number {
  let line = 1;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}
const referenceNewlines = (text: string) => referenceLineAt(text, text.length) - 1;

test('lineAt matches the character count at every offset, before and past the text', () => {
  const texts = ['', '\n', '\n\n', 'a', 'a\n', '\na', 'a\nb\nc', 'a\r\nb\r\nc\r\n', 'x\n\n\ny', '😀\nü\n中文'];
  for (const text of texts) {
    for (let offset = -2; offset <= text.length + 2; offset++) {
      assert.equal(lineAt(text, offset), referenceLineAt(text, offset), `${JSON.stringify(text)} at ${offset}`);
    }
    for (const offset of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1.5]) {
      assert.equal(lineAt(text, offset), referenceLineAt(text, offset), `${JSON.stringify(text)} at ${offset}`);
    }
  }
});

test('locator: CRLF text counts lines by the newline, the carriage return stays on its line', () => {
  const text = 'one\r\ntwo\r\nthree';
  assert.equal(lineAt(text, text.indexOf('\r')), 1);
  assert.equal(lineAt(text, text.indexOf('two')), 2);
  assert.equal(lineAt(text, text.indexOf('three')), 3);
  const whole = computeLocator(text, REV, 0, text.length);
  assert.equal(whole.startLine, 1);
  assert.equal(whole.endLine, 3);
  const firstLine = computeLocator(text, REV, 0, text.indexOf('two')); // "one\r\n"
  assert.equal(firstLine.endLine, 1);
});

test('locator: text with no newline is all line 1', () => {
  const text = 'just one line';
  assert.equal(lineAt(text, 0), 1);
  assert.equal(lineAt(text, text.length), 1);
  const locator = computeLocator(text, REV, 5, text.length);
  assert.equal(locator.startLine, 1);
  assert.equal(locator.endLine, 1);
});

test('lineAt: offset 0 is line 1, an offset past the end counts every newline', () => {
  assert.equal(lineAt('', 0), 1);
  assert.equal(lineAt('\nx', 0), 1);
  assert.equal(lineAt('\nx', 1), 2);
  assert.equal(lineAt('a\nb\n', 100), 3);
  assert.equal(lineAt('a\nb', Number.POSITIVE_INFINITY), 2);
  assert.equal(lineAt('a\nb', -5), 1);
});

test('locator: spans ending on a newline stay on the line that newline ends', () => {
  const text = 'a\n\nb\r\nc';
  const onlyNewline = computeLocator(text, REV, 2, 3); // "\n" on the empty line 2
  assert.equal(onlyNewline.startLine, 2);
  assert.equal(onlyNewline.endLine, 2);
  const twoNewlines = computeLocator(text, REV, 1, 3); // "\n\n"
  assert.equal(twoNewlines.startLine, 1);
  assert.equal(twoNewlines.endLine, 2);
  const crlf = computeLocator(text, REV, 3, 6); // "b\r\n"
  assert.equal(crlf.startLine, 3);
  assert.equal(crlf.endLine, 3);
});

test('locator: a 200k-character text gives the same lines as the character count', () => {
  const text = ('x'.repeat(49) + '\n').repeat(4000);
  assert.equal(text.length, 200_000);
  for (const offset of [0, 1, 49, 50, 51, 99_999, 100_000, 100_001, 199_999, 200_000, 250_000]) {
    assert.equal(lineAt(text, offset), referenceLineAt(text, offset), `offset ${offset}`);
  }
  const whole = computeLocator(text, REV, 0, text.length);
  assert.equal(whole.startLine, 1);
  assert.equal(whole.endLine, 1 + referenceNewlines(text.slice(0, text.length - 1)));
  assert.equal(whole.endLine, 4000);
  const middle = computeLocator(text, REV, 12_345, 187_654);
  assert.equal(middle.startLine, referenceLineAt(text, 12_345));
  assert.equal(middle.endLine, referenceLineAt(text, 187_653));
});

test('lineAt: a value that is not a string is line 1, whatever length it claims', () => {
  for (const value of [undefined, null, ['\n', '\n'], { length: 1e12 }, 42]) {
    assert.equal(lineAt(value as unknown as string, 1e12), 1);
  }
});
