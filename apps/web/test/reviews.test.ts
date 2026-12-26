// Checking records again (owner request 2026-12-23): the next-check choices and the list's address.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NEXT_CHECK_CHOICES, nextCheckAt, reviewsHref } from '../src/lib/reviews';

test('the next check is the chosen number of months ahead; "No date" and anything unknown give no date', () => {
  const now = new Date('2026-12-23T10:00:00.000Z');
  assert.equal(nextCheckAt('3', now), '2027-03-23T10:00:00.000Z');
  assert.equal(nextCheckAt('12', now), '2027-12-23T10:00:00.000Z');
  assert.equal(nextCheckAt('none', now), null);
  assert.equal(nextCheckAt('0', now), null);
  assert.equal(nextCheckAt('36', now), null);
  assert.equal(nextCheckAt('', now), null);
  for (const c of NEXT_CHECK_CHOICES) assert.equal(nextCheckAt(c.value, now) === null, c.value === 'none', c.value);
});

test('the list keeps its page and carries only a notice key or an error code', () => {
  assert.equal(reviewsHref({}), '/reviews');
  assert.equal(reviewsHref({ offset: 50, notice: 'reviewed' }), '/reviews?offset=50&notice=reviewed');
  assert.equal(reviewsHref({ problem: 'record_not_current' }), '/reviews?problem=record_not_current');
});
