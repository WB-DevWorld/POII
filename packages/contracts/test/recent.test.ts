// What a person opened last (ADR-0023 §9 item 2): the visit call's item, the read route's query and answer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenedPosition, RECENT_ITEMS_KEPT, RecentExtent, RecentItem, RecentQuery, RecentResponse, VisitRequest } from '../src/index.js';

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

test('the read route takes a limit and whether to say how far the person got, nothing else: no way to name another person', () => {
  assert.deepEqual(RecentQuery.parse({}), { limit: RECENT_ITEMS_KEPT, extent: 'false' });
  assert.deepEqual(RecentQuery.parse({ limit: '3' }), { limit: 3, extent: 'false' });
  assert.deepEqual(RecentQuery.parse({ limit: '3', extent: 'true' }), { limit: 3, extent: 'true' });
  for (const q of [
    { limit: '0' }, { limit: String(RECENT_ITEMS_KEPT + 1) }, { actorId: ID }, { person: 'someone' }, { extent: '1' }, { extent: 'yes' }, { extent: 'all' },
  ]) {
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

test('how far the person got: a page, a passage, a message or a chat\'s question, as two numbers and a unit', () => {
  for (const extent of [
    { unit: 'page', at: 3, of: null },
    { unit: 'passage', at: 5, of: 9 },
    { unit: 'message', at: 40, of: 212 },
    { unit: 'message', at: 212, of: 212 },
    { unit: 'turn', at: 4, of: 4 },
  ]) assert.deepEqual(RecentExtent.parse(extent), extent, JSON.stringify(extent));
  for (const extent of [
    { unit: 'passage', at: 10, of: 9 },
    { unit: 'passage', at: 0, of: 9 },
    { unit: 'message', at: 1, of: 0 },
    { unit: 'chars', at: 100, of: 2000 },
    { unit: 'page', at: 2.5, of: null },
    { unit: 'page', at: 2 },
    { unit: 'passage', of: 9 },
  ]) assert.equal(RecentExtent.safeParse(extent).success, false, JSON.stringify(extent));
});

test('an item says how far only when it was asked: absent, null, or the extent; never any of its text', () => {
  const base = { kind: 'source', id: ID, title: 'Hosting notes', openedAt: '2026-12-13T19:00:00.000Z', position: { startChar: 120 }, aiAllowed: true, archivedAt: null };
  assert.deepEqual(RecentItem.parse(base), base, 'without extent=true the answer is as before');
  assert.deepEqual(RecentItem.parse({ ...base, extent: null }), { ...base, extent: null });
  const placed = { ...base, extent: { unit: 'passage', at: 2, of: 7 } };
  assert.deepEqual(RecentItem.parse(placed), placed);
  // The extent is only numbers: anything else in it is dropped, so a stray copy of the text could never pass through.
  assert.deepEqual(RecentItem.parse({ ...base, extent: { unit: 'passage', at: 2, of: 7, text: 'We keep one queue.' } }), placed);
});
