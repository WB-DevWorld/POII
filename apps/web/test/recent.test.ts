// Where an item a person opened leads back to (lib/recent.ts, ADR-0023 §9 item 2): Home's "Where you stopped" and the
// menu's Recent. Every address it gives is one the visit call names the same item from again (lib/opened.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RecentItem } from '@poii/contracts';
import { openedItemOf } from '../src/lib/opened';
import { recentHref } from '../src/lib/recent';

const ID = '019277a0-0000-7000-8000-000000000001';
const MARK = '019277a0-0000-7000-8000-0000000000aa';
const item = (kind: RecentItem['kind'], position: RecentItem['position'] = null) => ({ kind, id: ID, position });

test('a record opens on its page, a chat in Ask POII, a source in the Reader at its top', () => {
  assert.equal(recentHref(item('record')), `/records/${ID}`);
  assert.equal(recentHref(item('chat')), `/ask/${ID}`);
  assert.equal(recentHref(item('source')), `/sources/${ID}/read`);
  assert.equal(recentHref(item('source', {})), `/sources/${ID}/read`);
});

test('a source opens where the person was: the open mark first, then the passage with its page, then the page', () => {
  assert.equal(recentHref(item('source', { markId: MARK, startChar: 4, endChar: 9, page: 3 })), `/sources/${ID}/read?mark=${MARK}#mark-${MARK}`);
  assert.equal(recentHref(item('source', { startChar: 120, endChar: 180 })), `/sources/${ID}/read?start=120&end=180#span`);
  assert.equal(recentHref(item('source', { startChar: 120, endChar: 180, page: 2 })), `/sources/${ID}/read?start=120&end=180&page=2#span`);
  assert.equal(recentHref(item('source', { page: 4 })), `/sources/${ID}/read?page=4`);
  // A point with no end, and the first page, are the top.
  assert.equal(recentHref(item('source', { startChar: 30 })), `/sources/${ID}/read`);
  assert.equal(recentHref(item('source', { page: 1 })), `/sources/${ID}/read`);
});

test('every address leads back to the same item, at the same place, as the visit call names it', () => {
  const cases: RecentItem['position'][] = [null, { markId: MARK }, { startChar: 0, endChar: 9 }, { startChar: 5, endChar: 50, page: 2 }, { page: 7 }];
  for (const position of cases) {
    const opened = openedItemOf(recentHref(item('source', position)));
    assert.deepEqual(opened, position && Object.keys(position).length ? { kind: 'source', id: ID, position } : { kind: 'source', id: ID }, JSON.stringify(position));
  }
  assert.deepEqual(openedItemOf(recentHref(item('record'))), { kind: 'record', id: ID });
  assert.deepEqual(openedItemOf(recentHref(item('chat'))), { kind: 'chat', id: ID });
});
