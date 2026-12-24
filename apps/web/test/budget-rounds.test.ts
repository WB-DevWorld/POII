// The page budget check's rounds and broken answers (test/budget-rounds.ts). Pure; nothing mocked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { brokenAnswer, rounds, type BudgetCall } from './budget-rounds';

const call = (start: number, end: number, over: Partial<BudgetCall> = {}): BudgetCall =>
  ({ method: 'GET', path: '/v1/x', status: 200, bytes: 1, start, end, ...over });

test('a chain of three calls, each started after the last ended, is three rounds, even a few ms apart', () => {
  assert.deepEqual(rounds([call(0, 5), call(6, 12), call(13, 20)]), [1, 2, 3]);
  assert.deepEqual(rounds([call(0, 61), call(62, 123), call(124, 185)]), [1, 2, 3]);
});

test('calls started together are one round; one that waits for the first of them is the second', () => {
  assert.deepEqual(rounds([call(0, 61), call(1, 62), call(3, 64)]), [1, 1, 1]);
  assert.deepEqual(rounds([call(0, 61), call(1, 90), call(62, 123)]), [1, 1, 2]);
  assert.deepEqual(rounds([]), []);
});

test('the order the calls are listed in does not matter', () => {
  assert.deepEqual(rounds([call(13, 20), call(0, 5), call(6, 12)]), [3, 1, 2]);
});

test('an answer of 500 or above is broken, except AI switched off', () => {
  assert.equal(brokenAnswer(call(0, 1, { status: 500 })), true);
  assert.equal(brokenAnswer(call(0, 1, { status: 502, error: 'proxy' })), true);
  assert.equal(brokenAnswer(call(0, 1, { status: 503, error: 'ai_disabled' })), false);
  assert.equal(brokenAnswer(call(0, 1, { status: 503, error: 'not_ready' })), true);
  assert.equal(brokenAnswer(call(0, 1, { status: 404 })), false);
});
