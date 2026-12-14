import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrowseResponse, ChatView, ImportBatchView } from '@poii/contracts';
import { sinceCountWords } from '../src/lib/home';
import {
  chatStops, exportsSince, exportStep, exportStops, exportTitle, fileStops, filedInProject, filedInWords, knownFrom, placeWords, STOP_CAPS, STOP_ROWS,
  whereYouStopped, type StopRow,
} from '../src/lib/home-lists';
import { importBatchStatusTerms, importDecisionTerms, importItemStatusTerms, sourceKindTerms } from '../src/lib/labels';

// Home's two lists (ADR-0023 §4, §9 item 2): the pure parts. The page is tested in the browser (test/home-lists.spec.ts).

type Item = BrowseResponse['items'][number];
const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000002';
const P = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const F = '1b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const day = (d: number, h = 10) => `2026-12-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00.000Z`;

function item(n: number, over: Record<string, unknown> = {}, filing: Partial<Item['filing']> = {}): Item {
  return {
    source: {
      id: id(n), title: `Item ${n}`, kind: 'paste', origin: null, createdAt: day(n), createdByActorId: ME, archivedAt: null,
      aiAllowed: true, candidateCount: 0, ...over,
    },
    filing: { sourceId: id(n), projects: [], folders: [], ...filing },
  } as unknown as Item;
}

function chat(n: number, over: Partial<ChatView> = {}): ChatView {
  return {
    id: id(n), title: `Question ${n}?`, scope: { kind: 'workspace', sourceId: null }, createdByActorId: ME, createdByDisplayName: 'Owner',
    provider: null, tier: null, aiAllowed: true, aiAllowedRequested: true, archivedAt: null, turnCount: 1, createdAt: day(n), updatedAt: day(n),
    mode: 'records', turnLimitUsd: null, ...over,
  };
}

const progress = { total: 0, undecided: 0, bringIn: 0, skip: 0, later: 0, imported: 0, failed: 0, reviewed: 0 };
function batch(n: number, over: Partial<ImportBatchView> = {}, p: Partial<ImportBatchView['progress']> = {}): ImportBatchView {
  return {
    id: id(n), status: 'ready', uploads: [{ uploadId: id(100 + n), fileName: `export-${n}.zip`, sha256: 'a'.repeat(64), byteLength: 10 }],
    readJobId: null, counts: { conversations: 3, documents: 0, unreadable: 0 }, notRead: [], problems: [], projects: [],
    progress: { ...progress, ...p }, error: null, createdAt: day(n), readAt: day(n, 11), ...over,
  };
}

test('where a source is filed, in words: the folder\'s path, the project alone, or nothing', () => {
  assert.equal(placeWords({ sourceId: id(1), projects: [], folders: [] }), null);
  assert.equal(placeWords({ sourceId: id(1), projects: [{ id: P, name: 'Garden', isHome: true, filedByRule: false }], folders: [] }), 'Garden');
  assert.equal(placeWords({
    sourceId: id(1), projects: [{ id: P, name: 'Garden', isHome: true, filedByRule: false }],
    folders: [{ id: F, name: 'Plans', projectId: P, path: ['Garden', 'Plans'] }],
  }), 'Garden › Plans');
});

test('a chat: its first question leads, then where it is filed and when it was last used; archived and empty chats are left out', () => {
  const known = knownFrom([item(2, { kind: 'chat' }, { projects: [{ id: P, name: 'Garden', isHome: true, filedByRule: false }] })]);
  const rows = chatStops([
    chat(1, { updatedAt: day(5) }),
    chat(2, { updatedAt: day(3) }),
    chat(3, { archivedAt: day(4) }),
    chat(4, { turnCount: 0 }),
  ], known);
  // Last used first, whenever the chat was started.
  assert.deepEqual(rows.map(r => r.id), [id(1), id(2)]);
  const [first, second] = rows as [StopRow, StopRow];
  assert.equal(first.href, `/ask/${id(1)}`);
  assert.equal(first.title, 'Question 1?');
  assert.equal(first.atWords, 'last used');
  assert.equal(first.at, day(5));
  // Not in the list POII read: where it is filed is not known yet, and nothing is claimed.
  assert.equal(first.place, undefined);
  assert.equal(second.place, 'Garden');
  assert.deepEqual(first.tag, { label: sourceKindTerms.chat.label, code: 'chat', title: `${sourceKindTerms.chat.meaning} (code: chat)`, tone: 'source' });
});

test('an export stands at the step where its person stopped, and leads to that part of the import library', () => {
  const at = (p: Partial<ImportBatchView['progress']>, over: Partial<ImportBatchView> = {}) => exportStep(batch(1, over, p));
  const base = `/imports/library/${id(1)}`;
  assert.deepEqual(at({}, { status: 'reading', readAt: null }), {
    href: base, progress: 'being read now', tag: { label: importBatchStatusTerms.reading.label, code: 'reading', title: `${importBatchStatusTerms.reading.meaning} (code: reading)`, tone: 'open' },
  });
  const choose = at({ total: 40, undecided: 12, bringIn: 20, skip: 8 })!;
  assert.equal(choose.href, `${base}?decision=undecided`);
  assert.equal(choose.progress, '12 of 40 still to choose');
  assert.equal(choose.tag.label, importDecisionTerms.undecided.label);
  const chosen = at({ total: 40, bringIn: 30, skip: 10, imported: 28, failed: 1 })!;
  assert.equal(chosen.href, `${base}?decision=bring_in&importStatus=not_imported`);
  assert.equal(chosen.progress, '1 item chosen, not brought in yet');
  assert.equal(chosen.tag.label, importItemStatusTerms.not_imported.label);
  const later = at({ total: 40, bringIn: 30, skip: 5, later: 5, imported: 30 })!;
  assert.equal(later.href, `${base}?decision=later`);
  assert.equal(later.progress, '5 items set aside for later');
  assert.equal(later.tag.code, 'later');
  const review = at({ total: 40, bringIn: 40, imported: 40, reviewed: 38 })!;
  assert.equal(review.href, `${base}/review`);
  assert.equal(review.progress, '2 items brought in, not reviewed yet');
  assert.equal(review.tag.label, importItemStatusTerms.imported.label);
  // Nothing left to do, or it could not be read: not work to carry on.
  assert.equal(at({ total: 40, bringIn: 30, skip: 10, imported: 30, reviewed: 30 }), null);
  assert.equal(at({ total: 0 }, { status: 'failed' }), null);
});

test('exports: named by their files, newest first, finished ones left out', () => {
  assert.equal(exportTitle(batch(1)), 'export-1.zip');
  assert.equal(exportTitle(batch(1, { uploads: [] })), 'An export');
  assert.equal(exportTitle(batch(1, { uploads: [
    { uploadId: id(7), fileName: 'conversations-000.json', sha256: 'a'.repeat(64), byteLength: 1 },
    { uploadId: id(8), fileName: 'conversations-001.json', sha256: 'a'.repeat(64), byteLength: 1 },
  ] })), 'conversations-000.json, conversations-001.json');
  const rows = exportStops([batch(1, {}, { total: 3, undecided: 3 }), batch(3, {}, { total: 3, skip: 3 }), batch(2, {}, { total: 3, undecided: 1, skip: 2 })]);
  assert.deepEqual(rows.map(r => [r.id, r.kind, r.atWords, r.at, r.place]), [[id(2), 'export', 'opened', day(2), undefined], [id(1), 'export', 'opened', day(1), undefined]]);
});

test('files: only what the person brought in, never a chat or an archived one, as Home draws a file', () => {
  const rows = fileStops([
    item(1, { title: 'ChatGPT · Plant sale', kind: 'import', origin: { provider: 'chatgpt' }, candidateCount: 2 },
      { projects: [{ id: P, name: 'Garden', isHome: true, filedByRule: false }] }),
    item(2, { createdByActorId: OTHER }),
    item(3, { kind: 'chat' }),
    item(4, { archivedAt: day(5) }),
    item(5, { kind: 'upload', origin: { platform: 'Slack' } }),
  ], ME);
  assert.deepEqual(rows.map(r => r.id), [id(1), id(5)]);
  assert.deepEqual(rows[0], {
    kind: 'file', id: id(1), href: `/sources/${id(1)}/read`, title: 'Plant sale', place: 'Garden', progress: null, at: day(1), atWords: 'brought in',
    tag: { label: 'ChatGPT', code: 'import', title: `${sourceKindTerms.import.meaning} (code: import)`, tone: 'source' }, waiting: 2,
  });
  assert.equal(rows[1]!.place, null);
  assert.equal(rows[1]!.tag.label, 'Slack');
  assert.deepEqual(fileStops([item(1)], OTHER), []);
});

test('the list: at most so many of each kind, then the newest of them all', () => {
  const row = (kind: StopRow['kind'], n: number, at: string): StopRow => ({
    kind, id: id(n), href: '/', title: `${kind} ${n}`, place: null, progress: null, at, atWords: 'opened', waiting: 0,
    tag: { label: 'x', code: 'x', title: undefined, tone: 'source' },
  });
  // Each kind newest first, as its helper gives it; every file newer than every export, every export than every chat.
  const files = [1, 2, 3, 4, 5, 6, 7].map(n => row('file', n, day(28 - n)));
  const exports = [1, 2, 3].map(n => row('export', n, day(14 - n)));
  const chats = [1, 2, 3, 4].map(n => row('chat', n, day(5 - n)));
  const rows = whereYouStopped({ chats, exports, files });
  assert.equal(rows.length, STOP_ROWS);
  assert.ok(rows.filter(r => r.kind === 'file').length <= STOP_CAPS.file);
  // Newer files cannot crowd the person's exports and chats out of the list.
  assert.deepEqual(rows.map(r => r.title), ['file 1', 'file 2', 'file 3', 'export 1', 'export 2', 'chat 1']);
  assert.deepEqual(rows.map(r => r.at), [...rows.map(r => r.at)].sort().reverse());
  assert.deepEqual(whereYouStopped({ chats: [], exports: [], files: [] }), []);
});

test('"Since your last visit": exports read since then, and those that could not be read, newest first', () => {
  const since = day(5);
  const news = exportsSince([
    batch(4, { readAt: day(4) }),
    batch(6, { readAt: day(6), counts: { conversations: 1, documents: 2, unreadable: 0 } }),
    batch(7, { readAt: day(7), counts: { conversations: 0, documents: 0, unreadable: 1 } }),
    batch(8, { status: 'failed', readAt: null, createdAt: day(8) }),
    batch(9, { status: 'reading', readAt: null, createdAt: day(9) }),
  ], since);
  assert.deepEqual(news.map(n => [n.id, n.words, n.atWords, n.tag.code]), [
    [id(8), 'the import library says why', 'opened', 'failed'],
    [id(7), 'nothing in it to bring in', 'read', 'ready'],
    [id(6), '1 conversation and 2 documents to go through', 'read', 'ready'],
  ]);
  assert.equal(news[0]!.href, `/imports/library/${id(8)}`);
  assert.equal(news[0]!.tag.label, importBatchStatusTerms.failed.label);
  assert.equal(news[1]!.tag.label, importBatchStatusTerms.ready.label);
});

test('"brought in, filed in …" only when everything brought in is filed in one place', () => {
  const garden = { projects: [{ id: P, name: 'Garden', isHome: true, filedByRule: false }] };
  assert.equal(filedInWords([item(1, {}, garden), item(2, {}, garden)]), ', filed in Garden');
  assert.equal(filedInWords([item(1, {}, garden), item(2)]), '');
  assert.equal(filedInWords([item(1), item(2)]), '');
  assert.equal(filedInWords([]), '');
  // The project to open from the row: only when every one of them is in it.
  assert.deepEqual(filedInProject([item(1, {}, garden), item(2, {}, garden)]), { id: P, name: 'Garden' });
  assert.equal(filedInProject([item(1, {}, garden), item(2)]), null);
  assert.equal(filedInProject([]), null);
});

test('the count line names the exports read and those that could not be read', () => {
  const none = { changed: 0, changedLimit: 100, broughtIn: 0, broughtInLimit: 50, checks: 0 };
  assert.equal(sinceCountWords({ ...none, exportsRead: 0, exportsFailed: 0 }), null);
  assert.equal(sinceCountWords({ ...none, exportsRead: 1 }), '1 export was read.');
  assert.equal(sinceCountWords({ ...none, exportsRead: 2, exportsFailed: 1 }), '2 exports were read and 1 export could not be read.');
  assert.equal(sinceCountWords({ ...none, changed: 3, broughtIn: 2, exportsRead: 1, checks: 1 }),
    '3 records changed, 2 sources were brought in, 1 export was read and 1 decision is worth a check.');
});
