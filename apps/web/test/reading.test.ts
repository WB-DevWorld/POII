import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadingBlock } from '@poii/contracts';
import { BLOCKS_PER_PAGE, idParam, markStateOf, pageCount, pageOf, pageParam, piecesOf, primaryMark, shownText } from '../src/lib/reading';

const mark = (evidenceId: string, startChar: number, endChar: number) => ({ evidenceId, startChar, endChar });

test('a slice is cut where marks start and end; each piece names the marks covering it', () => {
  const marks = [mark('a', 5, 15), mark('b', 10, 30), mark('c', 40, 50)];
  assert.deepEqual(piecesOf([0, 20], marks), [
    { start: 0, end: 5, marks: [] },
    { start: 5, end: 10, marks: ['a'] },
    { start: 10, end: 15, marks: ['a', 'b'] },
    { start: 15, end: 20, marks: ['b'] },
  ]);
  assert.deepEqual(piecesOf([20, 25], marks), [{ start: 20, end: 25, marks: ['b'] }], 'a mark running across the slice');
  assert.deepEqual(piecesOf([30, 40], marks), [{ start: 30, end: 40, marks: [] }], 'marks that only touch the edges');
  assert.deepEqual(piecesOf([7, 7], marks), [{ start: 7, end: 7, marks: [] }], 'an empty line');
  assert.deepEqual(piecesOf([0, 10], [mark('z', 3, 3)]), [{ start: 0, end: 10, marks: [] }], 'an empty passage marks nothing');
});

test('the pieces of a slice put back together are the slice', () => {
  const text = 'The decision: we keep one region. Costs stay low.';
  const marks = [mark('a', 4, 12), mark('b', 14, 33), mark('c', 20, 40)];
  const pieces = piecesOf([0, text.length], marks);
  assert.equal(pieces.map(p => text.slice(p.start, p.end)).join(''), text);
});

test('of overlapping marks the shortest passage is shown', () => {
  const byId = new Map([['a', mark('a', 0, 50)], ['b', mark('b', 10, 20)]]);
  assert.equal(primaryMark(['a', 'b'], byId)?.evidenceId, 'b');
  assert.equal(primaryMark([], byId), undefined);
});

test('the state of a mark: replaced only when a confirmed successor exists', () => {
  assert.equal(markStateOf({ reviewState: 'candidate', supersededByReviewState: null }), 'candidate');
  assert.equal(markStateOf({ reviewState: 'confirmed', supersededByReviewState: null }), 'confirmed');
  assert.equal(markStateOf({ reviewState: 'confirmed', supersededByReviewState: 'candidate' }), 'confirmed');
  assert.equal(markStateOf({ reviewState: 'confirmed', supersededByReviewState: 'confirmed' }), 'replaced');
  assert.equal(markStateOf({ reviewState: 'rejected', supersededByReviewState: null }), 'rejected');
});

test('long texts are paged by blocks, and a mark opens the page that holds it', () => {
  const blocks: ReadingBlock[] = Array.from({ length: BLOCKS_PER_PAGE * 2 + 5 }, (_, i) => ({
    type: 'paragraph', start: i * 10, end: i * 10 + 8, ranges: [[i * 10, i * 10 + 8]],
  }));
  assert.equal(pageCount(blocks), 3);
  assert.equal(pageCount([]), 1);
  assert.equal(pageOf(blocks, 5), 1);
  assert.equal(pageOf(blocks, BLOCKS_PER_PAGE * 10 + 3), 2);
  assert.equal(pageOf(blocks, 999_999), 1, 'an offset outside every block opens the first page');
  assert.equal(pageParam('2', 3), 2);
  assert.equal(pageParam('9', 3), 3);
  for (const bad of [undefined, '', '0', '-1', '1.5', 'x']) assert.equal(pageParam(bad, 3), 1, String(bad));
});

test('the text shown for a block is its slices joined by line breaks', () => {
  const text = '> first line\n>\n> third';
  assert.equal(shownText(text, { ranges: [[2, 12], [14, 14], [17, 22]] }), 'first line\n\nthird');
});

test('only ids are accepted from the query string', () => {
  const id = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  assert.equal(idParam(id), id);
  assert.equal(idParam(id.toUpperCase()), id);
  for (const bad of [undefined, '', 'x', `${id}x`, '../records']) assert.equal(idParam(bad), undefined);
});
