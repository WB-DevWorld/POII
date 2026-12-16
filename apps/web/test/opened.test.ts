// The item a page shows, read from its address for the visit call (lib/opened.ts, ADR-0023 §9 item 2): what Home's
// "Where you stopped" and the menu's Recent will list. Every item named here must pass the contract the API checks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { showsMenu } from '../src/lib/navigation';
import { isOfflinePage } from '../src/lib/offline';
import { openedItemOf } from '../src/lib/opened';

// The contracts package exports ESM only and these tests run as CommonJS, so it is loaded with import().
const contracts = () => import('@poii/contracts');

const ID = '019277a0-0000-7000-8000-000000000001';
const MARK = '019277a0-0000-7000-8000-0000000000aa';

test('a source on its page, in the Reader, a record and a chat are named; the API takes each as it is', async () => {
  const { VisitRequest } = await contracts();
  const cases: Array<[string, unknown]> = [
    [`/sources/${ID}`, { kind: 'source', id: ID }],
    [`/sources/${ID}/read`, { kind: 'source', id: ID }],
    [`/records/${ID}`, { kind: 'record', id: ID }],
    [`/ask/${ID}`, { kind: 'chat', id: ID }],
    [`/sources/${ID.toUpperCase()}/`, { kind: 'source', id: ID }],
    [`/records/${ID}?ok=confirmed#history`, { kind: 'record', id: ID }],
  ];
  for (const [path, item] of cases) {
    const opened = openedItemOf(path);
    assert.deepEqual(opened, item, path);
    assert.ok(VisitRequest.safeParse({ opened }).success, path);
    // The root layout makes the visit call only on a page with the menu that is not an offline page.
    assert.ok(showsMenu(path.split(/[?#]/, 1)[0]!) && !isOfflinePage(path), `${path} is a page the layout notes as a visit`);
  }
});

test('where in a source: a passage, a picked passage, a page past the first, the open mark', async () => {
  const { VisitRequest } = await contracts();
  const cases: Array<[string, unknown]> = [
    [`/sources/${ID}?start=120&end=180#span`, { startChar: 120, endChar: 180 }],
    [`/sources/${ID}/read?start=0&end=9`, { startChar: 0, endChar: 9 }],
    [`/sources/${ID}/read?select=40-75#new-mark`, { startChar: 40, endChar: 75 }],
    [`/sources/${ID}/read?page=3`, { page: 3 }],
    [`/sources/${ID}/read?show=decision&mark=${MARK}&page=2#mark-${MARK}`, { page: 2, markId: MARK }],
    [`/sources/${ID}/read?mark=${MARK.toUpperCase()}`, { markId: MARK }],
    [`/sources/${ID}/read?select=40-75&cite=1&find=queue`, { startChar: 40, endChar: 75 }],
  ];
  for (const [path, position] of cases) {
    const opened = openedItemOf(path);
    assert.deepEqual(opened, { kind: 'source', id: ID, position }, path);
    assert.ok(VisitRequest.safeParse({ opened }).success, path);
  }
});

test('no position when the address does not say where, or names an earlier version, or says it wrongly', () => {
  for (const path of [
    `/sources/${ID}/read?page=1`,
    `/sources/${ID}/read?page=0`,
    `/sources/${ID}/read?page=two`,
    `/sources/${ID}?start=180&end=120`,
    `/sources/${ID}?start=5`,
    `/sources/${ID}?start=-1&end=4`,
    `/sources/${ID}/read?select=75-40`,
    `/sources/${ID}/read?select=a-b`,
    `/sources/${ID}/read?mark=not-an-id`,
    `/sources/${ID}/read?revision=${MARK}&page=3&select=1-5`,
    `/sources/${ID}?page=3&mark=${MARK}`,
    `/sources/${ID}/read?start=1&end=99999999999`,
  ]) assert.deepEqual(openedItemOf(path), { kind: 'source', id: ID }, path);
});

test('every other page names nothing', () => {
  for (const path of [
    null, undefined, '', '/', '/start', '/home', '/files', '/sources', '/sources/new', '/records', '/ask', '/search?q=queue',
    `/sources/${ID}/ai`, `/sources/${ID}/ai/sent/${MARK}`, `/records/${ID}/supersede`, `/ask/${ID}/turns/1/preview`,
    `/ask/${ID}/turns/1/sent`, `/labels/${ID}`, `/sharing/${ID}`, `/offline/source/${ID}`, `/offline/record/${ID}`,
    `/imports/library/${ID}/items/${MARK}`, '/sources/not-an-id', '/records/123', `//evil.example/sources/${ID}`,
    `sources/${ID}`, `/s/${ID}`,
  ]) assert.equal(openedItemOf(path), null, String(path));
});
