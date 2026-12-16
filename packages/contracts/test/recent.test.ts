// What a person opened last (ADR-0023 §9 item 2): the visit call's item, the read route's query and answer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenedPosition, RECENT_ITEMS_KEPT, RecentQuery, RecentResponse, VisitRequest } from '../src/index.js';

const ID = '019277a0-0000-7000-8000-000000000000';

test('the visit call names at most one item: a source with where the person was, a record or a chat', () => {
  assert.deepEqual(VisitRequest.parse({}), {});
  for (const opened of [
    { kind: 'source', id: ID },
    { kind: 'source', id: ID, position: { startChar: 10, endChar: 42 } },
    { kind: 'source', id: ID, position: { startChar: 0 } },
    { kind: 'source', id: ID, position: { page: 3 } },
    { kind: 'source', id: ID, position: { markId: ID } },
    { kind: 'record', id: ID },
    { kind: 'chat', id: ID },
  ]) assert.deepEqual(VisitRequest.parse({ opened }), { opened }, JSON.stringify(opened));
});

test('anything else is refused: unknown fields, other kinds, a position on a record, a passage that ends before it starts', () => {
  for (const body of [
    { opened: { kind: 'label', id: ID } },
    { opened: { kind: 'source', id: 'not-an-id' } },
    { opened: { kind: 'record', id: ID, position: { page: 2 } } },
    { opened: { kind: 'source', id: ID, title: 'a title is never sent: it is read as it is now' } },
    { opened: { kind: 'source', id: ID, position: { endChar: 5 } } },
    { opened: { kind: 'source', id: ID, position: { startChar: 5, endChar: 5 } } },
    { opened: { kind: 'source', id: ID, position: { startChar: -1 } } },
    { opened: { kind: 'source', id: ID, position: { page: 0 } } },
    { opened: { kind: 'source', id: ID, position: { startChar: 1.5 } } },
    { opened: { kind: 'source', id: ID, position: { revisionId: ID } } },
    { actorId: ID },
  ]) assert.equal(VisitRequest.safeParse(body).success, false, JSON.stringify(body));
  assert.equal(OpenedPosition.safeParse({ startChar: 20_000_001 }).success, false);
});

test('the read route takes a limit and nothing else: no way to name another person', () => {
  assert.deepEqual(RecentQuery.parse({}), { limit: RECENT_ITEMS_KEPT });
  assert.deepEqual(RecentQuery.parse({ limit: '3' }), { limit: 3 });
  for (const q of [{ limit: '0' }, { limit: String(RECENT_ITEMS_KEPT + 1) }, { actorId: ID }, { person: 'someone' }]) {
    assert.equal(RecentQuery.safeParse(q).success, false, JSON.stringify(q));
  }
  assert.equal(RECENT_ITEMS_KEPT, 10);
});

test('an answer lists items with their title as it is now, and counts those left out', () => {
  const answer = {
    items: [
      { kind: 'source', id: ID, title: 'Hosting notes', openedAt: '2026-12-13T19:00:00.000Z', position: { page: 2 }, aiAllowed: false, archivedAt: null },
      { kind: 'record', id: ID, title: 'We deploy to one box', openedAt: '2026-12-13T18:00:00.000Z', position: null, aiAllowed: true, archivedAt: null },
    ],
    leftOut: 1,
  };
  assert.deepEqual(RecentResponse.parse(answer), answer);
  assert.equal(RecentResponse.safeParse({ items: [], leftOut: -1 }).success, false);
});
