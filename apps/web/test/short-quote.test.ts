import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QUOTE_CHARS, shortQuote } from '../src/lib/short-quote';

test('a short passage is quoted whole, its whitespace collapsed', () => {
  assert.equal(shortQuote('  We keep\none   region\tfor now. '), 'We keep one region for now.');
});

test('a long passage is cut at a word past the halfway mark and ends with an ellipsis', () => {
  const words = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
  const quote = shortQuote(words);
  assert.ok(quote.endsWith('…'));
  assert.ok(quote.length <= QUOTE_CHARS + 1);
  assert.ok(words.startsWith(quote.slice(0, -1)), 'only whole words, from the start');
  assert.ok(!quote.slice(0, -1).endsWith(' '));
  assert.match(quote.slice(0, -1), /word\d+$/, 'it ends on a whole word');
});

test('with no space past the halfway mark it cuts at the limit', () => {
  const long = `a ${'x'.repeat(300)}`;
  assert.equal(shortQuote(long), `${long.slice(0, QUOTE_CHARS)}…`);
});
