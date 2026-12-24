// Group proposals and votes (owner request 2026-12-23): the list's address and the closing time.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closesAtFor, votesHref } from '../src/lib/votes';

test('a closing time is the chosen days ahead; "when someone closes it" and anything unknown give none', () => {
  const now = new Date('2026-12-23T10:00:00.000Z');
  assert.equal(closesAtFor('7', now), '2026-12-30T10:00:00.000Z');
  assert.equal(closesAtFor('none', now), null);
  assert.equal(closesAtFor('0', now), null);
  assert.equal(closesAtFor('90', now), null);
});

test('the address keeps the state, the page and the record, and carries only a notice key or an error code', () => {
  assert.equal(votesHref({}), '/votes');
  assert.equal(votesHref({ state: 'closed', offset: 20 }), '/votes?state=closed&offset=20');
  assert.equal(votesHref({ record: 'r', problem: 'vote_closed' }), '/votes?record=r&problem=vote_closed');
});
