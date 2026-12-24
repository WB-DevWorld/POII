// ADR-0015 §3, "replace an earlier decision", in sight when a decision is confirmed (first-use findings, ADR-0015
// step 9): which decisions are offered, and what the decisions in force replaced. Pure; nothing mocked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REPLACE_FOUND, REPLACE_SHOWN, replaceChoices, replacedStateOf } from '../src/lib/replacing';

const decided = (id: string, title: string) => ({ record: { id, title } });

test('every decision in force but the one being confirmed is offered, newest first, the newest few without words', () => {
  const current = Array.from({ length: REPLACE_SHOWN + 3 }, (_, i) => decided(`d${i}`, `Decision ${i}`));
  const { total, shown } = replaceChoices(current, 'd1');
  assert.equal(total, REPLACE_SHOWN + 2);
  assert.equal(shown.length, REPLACE_SHOWN);
  assert.deepEqual(shown.map(d => d.record.id).slice(0, 2), ['d0', 'd2']);
  assert.ok(!shown.some(d => d.record.id === 'd1'));
});

test('words narrow the choice to titles holding every word, in any case', () => {
  const current = [decided('a', 'Plant sale on Saturday 14 June'), decided('b', 'Hall booking'), decided('c', 'Plant labels')];
  assert.deepEqual(replaceChoices(current, 'x', 'plant SALE').shown.map(d => d.record.id), ['a']);
  assert.deepEqual(replaceChoices(current, 'x', '  plant ').shown.map(d => d.record.id), ['a', 'c']);
  assert.equal(replaceChoices(current, 'x', 'nothing like it').shown.length, 0);
  assert.equal(replaceChoices(current, 'x', 'nothing like it').total, 3);
  const many = Array.from({ length: REPLACE_FOUND + 5 }, (_, i) => decided(`m${i}`, `Rule ${i}`));
  assert.equal(replaceChoices(many, 'x', 'rule').shown.length, REPLACE_FOUND);
});

test('nothing to offer when no other decision is in force', () => {
  assert.deepEqual(replaceChoices([decided('a', 'Only one')], 'a'), { total: 0, shown: [] });
  assert.deepEqual(replaceChoices([], 'a'), { total: 0, shown: [] });
});

type Kind = 'decision' | 'fact';
const mark = (recordId: string, kind: Kind, reviewState: 'candidate' | 'confirmed' | 'rejected', supersededByReviewState: 'candidate' | 'confirmed' | null = null) =>
  ({ recordId, record: { kind, reviewState, supersededByReviewState } });

test('a confirmed decision an approval replaced reads Replaced; every other mark as its record says', () => {
  // "c" was confirmed as replacing "b" (named in its approval only): the record "b" itself still says confirmed.
  const stateOf = replacedStateOf(new Map([['a', true], ['b', true]]));
  assert.equal(stateOf(mark('b', 'decision', 'confirmed')), 'replaced', 'named in the approval only');
  assert.equal(stateOf(mark('a', 'decision', 'confirmed')), 'replaced', 'in the chain');
  assert.equal(stateOf(mark('c', 'decision', 'confirmed')), 'confirmed', 'the decision in force');
  assert.equal(stateOf(mark('x', 'decision', 'confirmed', 'confirmed')), 'replaced', 'replaced by a confirmed successor, as its record says');
  assert.equal(stateOf(mark('x', 'decision', 'confirmed', 'candidate')), 'confirmed', 'a successor awaiting review replaces nothing');
  assert.equal(stateOf(mark('b', 'decision', 'candidate')), 'candidate', 'only a confirmed record reads Replaced');
  assert.equal(stateOf(mark('b', 'decision', 'rejected')), 'rejected');
});

test('without the decisions in force (not asked for, or not read), every mark reads as its record says', () => {
  const stateOf = replacedStateOf(new Map());
  assert.equal(stateOf(mark('b', 'decision', 'confirmed')), 'confirmed');
  assert.equal(stateOf(mark('a', 'decision', 'confirmed', 'confirmed')), 'replaced');
  assert.equal(stateOf(mark('f', 'fact', 'candidate')), 'candidate');
});
