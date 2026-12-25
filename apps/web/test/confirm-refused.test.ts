import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../src/lib/api';
import { confirmRefused, insteadOf } from '../src/lib/confirm-refused';

const [ME, NEWEST, SAVED] = ['1', '2', '3'].map(n => `00000000-0000-7000-8000-00000000000${n}`) as [string, string, string];
const refused = (error: string, details: unknown = {}) => new ApiError(409, { error, message: 'The API said so.', requestId: 'r', details });
const already = refused('already_replaced', { antecedentRecordId: SAVED, replacedBy: { id: NEWEST, title: 'Sale on Sunday', kind: 'decision' } });

test('already replaced: names the record that did it and offers to replace that one', () => {
  const problem = confirmRefused(already, ME);
  assert.match(problem.plain!, /already replaced by “Sale on Sunday”, so nothing was confirmed\.$/);
  assert.deepEqual(problem.link, { href: `/records/${ME}?instead=${NEWEST}#review-now`, text: 'Replace that one instead' });
  assert.equal(problem.code, 'already_replaced');
});

test('after a suggestion was written, every refusal leads to it, so that nobody writes it twice', () => {
  for (const error of [already, refused('replacement_loop'), refused('cannot_supersede_rejected'), new TypeError('fetch failed')]) {
    assert.deepEqual(confirmRefused(error, ME, SAVED).link, { href: `/records/${SAVED}`, text: 'Open the suggestion' });
  }
});

test('the rejected record is the earlier one, not this one; other refusals keep their own words', () => {
  assert.match(confirmRefused(refused('cannot_supersede_rejected'), ME).plain!, /^The record this one would replace was rejected/);
  assert.match(confirmRefused(refused('replacement_loop'), ME).plain!, /itself replaced this one/);
  assert.equal(confirmRefused(refused('already_confirmed'), ME).plain, undefined);
  // Details of another shape are not trusted: the API's own message stays.
  for (const details of [null, {}, { replacedBy: { id: '../x', title: 'x' } }]) assert.equal(confirmRefused(refused('already_replaced', details), ME).link, undefined);
});

test('only an id is taken from the address', () => {
  assert.equal(insteadOf(NEWEST.toUpperCase()), NEWEST);
  for (const bad of [undefined, '', '../me', `${NEWEST}/x`]) assert.equal(insteadOf(bad), null);
});
