import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadingBlock } from '@poii/contracts';
import {
  BLOCKS_PER_PAGE, blockHasMark, coveringMark, filterParam, foldRuns, idParam, markStateOf, matchesFilter, pageCount, pageOf, pageParam, piecesOf,
  primaryMark, readingReturn, shownText,
} from '../src/lib/reading';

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

test('a block has a mark when a passage meets one of the slices it shows', () => {
  const block = { ranges: [[10, 20], [22, 30]] as Array<[number, number]> };
  assert.equal(blockHasMark(block, [mark('a', 15, 40)]), true);
  assert.equal(blockHasMark(block, [mark('a', 0, 11)]), true);
  assert.equal(blockHasMark(block, [mark('a', 20, 22)]), false, 'only the hidden "> " between two lines');
  assert.equal(blockHasMark(block, [mark('a', 30, 50), mark('b', 0, 10)]), false, 'touching the edges is not meeting');
  assert.equal(blockHasMark(block, [mark('a', 12, 12)]), false, 'an empty passage marks nothing');
  assert.equal(blockHasMark(block, []), false);
});

test('runs of two or more foldable blocks fold into one; a single one stays, and every block keeps its index', () => {
  const quiet = (b: string) => b.startsWith('q');
  const runs = foldRuns(['m0', 'q1', 'q2', 'q3', 'm4', 'q5', 'm6', 'q7', 'q8'], quiet);
  assert.deepEqual(runs, [
    { fold: false, block: 'm0', at: 0 },
    { fold: true, blocks: [{ block: 'q1', at: 1 }, { block: 'q2', at: 2 }, { block: 'q3', at: 3 }] },
    { fold: false, block: 'm4', at: 4 },
    { fold: false, block: 'q5', at: 5 },
    { fold: false, block: 'm6', at: 6 },
    { fold: true, blocks: [{ block: 'q7', at: 7 }, { block: 'q8', at: 8 }] },
  ]);
  assert.deepEqual(foldRuns([], quiet), []);
  assert.deepEqual(foldRuns(['q0'], quiet), [{ fold: false, block: 'q0', at: 0 }]);
  const all = ['q0', 'q1', 'q2'];
  const flat = foldRuns(all, quiet).flatMap(r => (r.fold ? r.blocks.map(b => b.block) : [r.block]));
  assert.deepEqual(flat, all, 'folding never drops or reorders a block');
});

test('the mark filters: a kind, or waiting for review; anything else shows every mark', () => {
  for (const f of ['decision', 'requirement', 'fact', 'question', 'waiting']) assert.equal(filterParam(f), f);
  for (const bad of [undefined, '', 'all', 'Decision', 'candidate', 'decision ', 'x']) assert.equal(filterParam(bad), undefined, String(bad));
  const m = (kind: 'decision' | 'fact', reviewState: 'candidate' | 'confirmed' | 'rejected') => ({ record: { kind, reviewState } });
  assert.equal(matchesFilter(m('decision', 'confirmed'), 'decision'), true);
  assert.equal(matchesFilter(m('fact', 'candidate'), 'decision'), false);
  assert.equal(matchesFilter(m('fact', 'candidate'), 'waiting'), true);
  assert.equal(matchesFilter(m('decision', 'confirmed'), 'waiting'), false);
  assert.equal(matchesFilter(m('decision', 'rejected'), 'waiting'), false);
});

test('the mark standing for a labelled passage: the one quoting exactly it, else the shortest one around it', () => {
  const marks = [mark('wide', 0, 100), mark('narrow', 10, 40), mark('exact', 20, 30), mark('apart', 50, 60)];
  assert.equal(coveringMark(marks, 20, 30)?.evidenceId, 'exact');
  assert.equal(coveringMark(marks, 15, 35)?.evidenceId, 'narrow');
  assert.equal(coveringMark(marks, 35, 55)?.evidenceId, 'wide');
  assert.equal(coveringMark(marks.slice(1), 35, 55), undefined, 'no mark covers all of it');
  assert.equal(coveringMark([], 0, 1), undefined);
});

test('an action in the reading view goes back to the reading view only, keeping the version, the queue and the filter', () => {
  const source = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  const revision = '1b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  const review = '2b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  const evidence = '3b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  const form = (fields: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    return fd;
  };
  assert.equal(readingReturn(form({ readSource: source }), 'passage-labelled'), `/sources/${source}/read?notice=passage-labelled`);
  assert.equal(
    readingReturn(form({ readSource: source, readRevision: revision, readReview: review, readShow: 'fact' }), 'passage-labelled'),
    `/sources/${source}/read?revision=${revision}&review=${review}&show=fact&notice=passage-labelled`,
  );
  assert.equal(
    readingReturn(form({ readSource: source, readMark: evidence }), 'confirmed'),
    `/sources/${source}/read?mark=${evidence}&notice=confirmed#mark-${evidence}`,
  );
  assert.equal(readingReturn(form({ readSource: source }), 'marked', evidence), `/sources/${source}/read?mark=${evidence}&notice=marked#mark-${evidence}`);
  // Anything that is not an id or a known filter is dropped; without a source there is no way back.
  assert.equal(
    readingReturn(form({ readSource: source, readRevision: '../x', readReview: 'https://elsewhere.example', readShow: 'everything' }), 'x'),
    `/sources/${source}/read?notice=x`,
  );
  assert.equal(readingReturn(form({ readSource: '../../admin' }), 'x'), null);
  assert.equal(readingReturn(form({}), 'x'), null);
});
