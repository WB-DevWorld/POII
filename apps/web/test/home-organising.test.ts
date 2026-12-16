// Home's line for the organising suggestions that wait (src/lib/home-organising.ts, ADR-0021 §10): its words, one and
// many. On Home in a browser: home.spec.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { organisingWaitingWords } from '../src/lib/home-organising';

test('the waiting organising suggestions in words, apart from records awaiting review', () => {
  assert.equal(organisingWaitingWords(1), '1 suggestion for labels and folders waits for a person to confirm or reject it.');
  assert.equal(organisingWaitingWords(12), '12 suggestions for labels and folders wait for a person to confirm or reject them.');
  assert.doesNotMatch(organisingWaitingWords(3), /review/, 'never in the words of "Waiting for review"');
});
