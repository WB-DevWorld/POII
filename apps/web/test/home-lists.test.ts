import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrowseResponse, ChangeView, ChatView, ImportBatchView, RecentItem, RecordSummary } from '@poii/contracts';
import { sinceCountWords } from '../src/lib/home';
import {
  chatStops, exportsSince, exportStep, exportStops, exportTitle, filedInProject, filedInWords, knownFrom, knownRecords, openedStops, placeWords,
  reachedWords, recordPlaceWords, recordStops, STOP_CAPS, STOP_ROWS, whereYouStopped, type StopRow,
} from '../src/lib/home-lists';
import {
  changeKindTerms, importBatchStatusTerms, importDecisionTerms, importItemStatusTerms, openedKindTerms, recordKindTerms, reviewStateTerms, sourceKindTerms,
} from '../src/lib/labels';

// Home's two lists (ADR-0023 §4, §9 item 2): the pure parts. The page is tested in the browser (test/home-lists.spec.ts).

type Item = BrowseResponse['items'][number];
const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const P = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const F = '1b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const MARK = '2b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const day = (d: number, h = 10) => `2026-12-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00.000Z`;
const GARDEN = { projects: [{ id: P, name: 'Garden', isHome: true, filedByRule: false }] };
const GARDEN_PLANS = { ...GARDEN, folders: [{ id: F, name: 'Plans', projectId: P, path: ['Garden', 'Plans'] }] };
const IN_GARDEN_PLANS = [{ projectId: P, projectName: 'Garden', home: true, folderId: F, folderPath: 'Plans' }];

function item(n: number, over: Record<string, unknown> = {}, filing: Partial<Item['filing']> = {}): Item {
  return {
    source: {
      id: id(n), title: `Item ${n}`, kind: 'paste', origin: null, createdAt: day(n), createdByActorId: ME, archivedAt: null,
      aiAllowed: true, candidateCount: 0, ...over,
    },
    filing: { sourceId: id(n), projects: [], folders: [], ...filing },
  } as unknown as Item;
}

function opened(n: number, kind: RecentItem['kind'], over: Partial<RecentItem> = {}): RecentItem {
  return { kind, id: id(n), title: `Opened ${n}`, openedAt: day(n), position: null, aiAllowed: true, archivedAt: null, ...over };
}

function chat(n: number, over: Partial<ChatView> = {}): ChatView {
  return {
    id: id(n), title: `Question ${n}?`, scope: { kind: 'workspace', sourceId: null }, createdByActorId: ME, createdByDisplayName: 'Owner',
    provider: null, tier: null, aiAllowed: true, aiAllowedRequested: true, archivedAt: null, turnCount: 1, createdAt: day(n), updatedAt: day(n),
    lastUsedAt: day(n), mode: 'records', turnLimitUsd: null, ...over,
  };
}

function summary(n: number, over: Partial<RecordSummary> = {}): RecordSummary {
  return { id: id(n), kind: 'decision', title: `Record ${n}`, reviewState: 'confirmed', aiAllowed: true, ...over } as unknown as RecordSummary;
}

function change(n: number, at: string, over: Partial<ChangeView> = {}, record: Partial<RecordSummary> = {}): ChangeView {
  return {
    versionNo: 1, changeKind: 'create', changedAt: at, changedByDisplayName: 'Owner', note: null, record: summary(n, record), filedIn: [], ...over,
  } as unknown as ChangeView;
}

const progress = { total: 0, undecided: 0, bringIn: 0, skip: 0, later: 0, imported: 0, failed: 0, reviewed: 0 };
function batch(n: number, over: Partial<ImportBatchView> = {}, p: Partial<ImportBatchView['progress']> = {}): ImportBatchView {
  return {
    id: id(n), status: 'ready', uploads: [{ uploadId: id(100 + n), fileName: `export-${n}.zip`, sha256: 'a'.repeat(64), byteLength: 10 }],
    readJobId: null, counts: { conversations: 3, documents: 0, unreadable: 0 }, notRead: [], problems: [], projects: [],
    firstProvider: null, progress: { ...progress, ...p }, error: null, createdAt: day(n), readAt: day(n, 11), lastDecidedAt: null, ...over,
  };
}

const none = { sources: new Map(), records: new Map() };

test('where a source or a record is filed, in words: the folder\'s path, the project alone, or nothing', () => {
  assert.equal(placeWords({ sourceId: id(1), projects: [], folders: [] }), null);
  assert.equal(placeWords({ sourceId: id(1), ...GARDEN, folders: [] }), 'Garden');
  assert.equal(placeWords({ sourceId: id(1), ...GARDEN_PLANS }), 'Garden › Plans');
  // A record's place (`filedIn`): the same words; undefined when the API did not say, null when filed nowhere.
  assert.equal(recordPlaceWords(undefined), undefined);
  assert.equal(recordPlaceWords([]), null);
  assert.equal(recordPlaceWords([{ projectId: P, projectName: 'Garden', home: true, folderId: null, folderPath: null }]), 'Garden');
  assert.equal(recordPlaceWords(IN_GARDEN_PLANS), 'Garden › Plans');
});

test('what you opened: a source at the place you were, its title without its app, how it came in, where it is filed', () => {
  const sources = knownFrom([
    item(1, { title: 'ChatGPT · Plant sale', kind: 'import', origin: { provider: 'chatgpt' }, candidateCount: 2 }, GARDEN_PLANS),
    item(2, { kind: 'chat', title: 'What did we decide about the beds?' }, GARDEN),
  ]);
  const rows = openedStops([
    opened(1, 'source', { title: 'ChatGPT · Plant sale', position: { startChar: 10, endChar: 40 } }),
    opened(2, 'source', { title: 'What did we decide about the beds?' }),
    opened(3, 'source', { title: 'Claude · Roof repair', position: { markId: MARK } }),
    opened(4, 'chat', { title: 'When is the market?' }),
  ], { sources, records: new Map() });
  assert.deepEqual(rows[0], {
    kind: 'file', id: id(1), href: `/sources/${id(1)}/read?start=10&end=40#span`, title: 'Plant sale', place: 'Garden › Plans', progress: null,
    reached: null, at: day(1), atWords: 'opened', tag: { label: 'ChatGPT', code: 'import', title: `${sourceKindTerms.import.meaning} (code: import)`, tone: 'source' },
    also: [], waiting: 2,
  });
  // A chat opened in the Reader is still a chat, and opens where it was opened.
  assert.equal(rows[1]!.kind, 'chat');
  assert.equal(rows[1]!.href, `/sources/${id(2)}/read`);
  assert.equal(rows[1]!.place, 'Garden');
  assert.equal(rows[1]!.tag.code, 'chat');
  // Not in the lists the page read: its title as stored, where it is filed not known yet (nothing is claimed), and
  // the plain word for what it is.
  assert.equal(rows[2]!.title, 'Claude · Roof repair');
  assert.equal(rows[2]!.href, `/sources/${id(3)}/read?mark=${MARK}#mark-${MARK}`);
  assert.equal(rows[2]!.place, undefined);
  assert.deepEqual(rows[2]!.tag, { label: openedKindTerms.source.label, code: 'source', title: `${openedKindTerms.source.meaning} (code: source)`, tone: 'source' });
  assert.deepEqual([rows[3]!.kind, rows[3]!.href, rows[3]!.tag.label], ['chat', `/ask/${id(4)}`, sourceKindTerms.chat.label]);
  for (const row of rows) assert.doesNotMatch(row.title, /[0-9a-f]{8}-[0-9a-f]{4}-/);
});

test('what you opened: a record with its kind, where it is filed and whether it waits, as the other lists say; archived and never-send said in words', () => {
  const records = knownRecords({
    work: [change(1, day(2), { filedIn: IN_GARDEN_PLANS }, { reviewState: 'candidate', kind: 'requirement' })],
    decided: [{ record: summary(2), filedIn: [] } as never],
    waiting: [summary(3, { reviewState: 'candidate', kind: 'question' })],
  });
  const rows = openedStops([
    opened(1, 'record'), opened(2, 'record'), opened(3, 'record'), opened(4, 'record', { aiAllowed: false }),
    opened(5, 'source', { archivedAt: day(5), aiAllowed: false }),
  ], { sources: new Map(), records });
  assert.deepEqual(rows.map(r => [r.kind, r.href, r.tag.label, r.place, r.also.map(t => t.code)]), [
    ['record', `/records/${id(1)}`, recordKindTerms.requirement.label, 'Garden › Plans', ['candidate']],
    ['record', `/records/${id(2)}`, recordKindTerms.decision.label, null, []],
    ['record', `/records/${id(3)}`, recordKindTerms.question.label, undefined, ['candidate']],
    ['record', `/records/${id(4)}`, openedKindTerms.record.label, undefined, ['never_send_to_ai']],
    ['file', `/sources/${id(5)}/read`, openedKindTerms.source.label, undefined, ['archived', 'never_send_to_ai']],
  ]);
  assert.equal(rows[0]!.also[0]!.label, reviewStateTerms.candidate.label);
  assert.deepEqual(rows[4]!.also.map(t => t.label), ['Archived', 'Never sent to AI']);
});

test('your chats: in the API\'s order of last use, dated by it; archived, empty and undated chats are left out', () => {
  const known = knownFrom([item(2, { kind: 'chat' }, GARDEN)]);
  const rows = chatStops([
    // As `order=last_used` lists them: the oldest started, continued today, first.
    chat(1, { createdAt: day(1), updatedAt: day(1), lastUsedAt: day(9) }),
    // Renamed after it was last used: the API still dates it by its last question.
    chat(2, { updatedAt: day(8), lastUsedAt: day(3) }),
    chat(3, { archivedAt: day(4) }),
    chat(4, { turnCount: 0 }),
    chat(5, { lastUsedAt: undefined }),
    chat(6, { aiAllowed: false, lastUsedAt: day(2) }),
  ], known);
  assert.deepEqual(rows.map(r => [r.id, r.at, r.atWords]), [[id(1), day(9), 'last used'], [id(2), day(3), 'last used'], [id(6), day(2), 'last used']]);
  const [first, second, third] = rows as [StopRow, StopRow, StopRow];
  assert.equal(first.href, `/ask/${id(1)}`);
  assert.equal(first.title, 'Question 1?');
  assert.equal(first.place, undefined);
  assert.equal(second.place, 'Garden');
  assert.deepEqual(first.tag, { label: sourceKindTerms.chat.label, code: 'chat', title: `${sourceKindTerms.chat.meaning} (code: chat)`, tone: 'source' });
  assert.deepEqual(third.also.map(t => t.code), ['never_send_to_ai']);
});

test('the records you worked on: once each at your latest change, what you did, where it is filed, whether it waits', () => {
  const rows = recordStops([
    change(1, day(9), { changeKind: 'confirm', versionNo: 2, filedIn: IN_GARDEN_PLANS }),
    change(2, day(8), { filedIn: [] }, { reviewState: 'candidate', aiAllowed: false }),
    change(1, day(7), { changeKind: 'create', filedIn: IN_GARDEN_PLANS }),
    change(3, day(6), { changeKind: 'supersede', filedIn: undefined }),
  ]);
  assert.deepEqual(rows.map(r => r.id), [id(1), id(2), id(3)]);
  assert.deepEqual(rows[0], {
    kind: 'record', id: id(1), href: `/records/${id(1)}`, title: 'Record 1', place: 'Garden › Plans', progress: null, reached: null, at: day(9),
    atWords: 'worked on',
    tag: { label: changeKindTerms.confirm!.label, code: 'confirm', title: `${changeKindTerms.confirm!.meaning} (code: confirm)`, tone: 'confirmed' },
    also: [], waiting: 0,
  });
  assert.deepEqual([rows[1]!.place, rows[1]!.tag.code, rows[1]!.also.map(t => t.code)], [null, 'create', ['candidate', 'never_send_to_ai']]);
  assert.deepEqual([rows[2]!.place, rows[2]!.tag.tone], [undefined, 'open']);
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

test('exports: named by their files, dated by when an item was last chosen (else when opened), newest first, finished ones left out', () => {
  assert.equal(exportTitle(batch(1)), 'export-1.zip');
  assert.equal(exportTitle(batch(1, { uploads: [] })), 'An export');
  assert.equal(exportTitle(batch(1, { uploads: [
    { uploadId: id(7), fileName: 'conversations-000.json', sha256: 'a'.repeat(64), byteLength: 1 },
    { uploadId: id(8), fileName: 'conversations-001.json', sha256: 'a'.repeat(64), byteLength: 1 },
  ] })), 'conversations-000.json, conversations-001.json');
  const rows = exportStops([
    // Opened first, and worked on last: it leads.
    batch(1, { lastDecidedAt: day(9) }, { total: 3, undecided: 2, skip: 1 }),
    batch(3, {}, { total: 3, skip: 3 }),
    batch(2, {}, { total: 3, undecided: 3 }),
  ]);
  assert.deepEqual(rows.map(r => [r.id, r.kind, r.atWords, r.at, r.place]), [[id(1), 'export', 'worked on', day(9), undefined], [id(2), 'export', 'opened', day(2), undefined]]);
  // An older API, without the field: dated by when it was opened.
  assert.deepEqual(exportStops([batch(4, { lastDecidedAt: undefined }, { total: 1, undecided: 1 })]).map(r => [r.atWords, r.at]), [['opened', day(4)]]);
});

const row = (kind: StopRow['kind'], n: number, at: string, place: StopRow['place'] = null): StopRow => ({
  kind, id: id(n), href: '/', title: `${kind} ${n}`, place, progress: null, reached: null, at, atWords: 'opened', waiting: 0, also: [],
  tag: { label: 'x', code: 'x', title: undefined, tone: 'source' },
});

test('the list: one item once at its newest moment, at most so many of each kind, then the newest of them all', () => {
  // Each kind newest first, as its helper gives it; every file newer than every record, every record than every export,
  // every export than every chat.
  const files = [1, 2, 3, 4, 5].map(n => row('file', n, day(28 - n)));
  const records = [11, 12, 13].map(n => row('record', n, day(22 - (n - 10))));
  const exports = [21, 22, 23].map(n => row('export', n, day(18 - (n - 20))));
  const chats = [31, 32].map(n => row('chat', n, day(10 - (n - 30))));
  const rows = whereYouStopped({ opened: files, chats, records, exports });
  assert.equal(rows.length, STOP_ROWS);
  assert.ok(rows.filter(r => r.kind === 'file').length <= STOP_CAPS.file);
  // Newer files cannot crowd the person's records and exports out of the list.
  assert.deepEqual(rows.map(r => r.title), ['file 1', 'file 2', 'file 3', 'record 11', 'record 12', 'export 21']);
  assert.deepEqual(rows.map(r => r.at), [...rows.map(r => r.at)].sort().reverse());
  assert.deepEqual(whereYouStopped({ opened: [], chats: [], records: [], exports: [] }), []);

  // A chat you opened after you last asked in it shows once, as opened, with the place its other row knew; a record
  // you confirmed after you opened it shows once, as worked on.
  const merged = whereYouStopped({
    opened: [{ ...row('chat', 1, day(9)), place: undefined }, { ...row('record', 2, day(3)), place: undefined }],
    chats: [{ ...row('chat', 1, day(5), 'Garden'), atWords: 'last used' }],
    records: [{ ...row('record', 2, day(7), 'Garden › Plans'), atWords: 'worked on' }],
    exports: [],
  });
  assert.deepEqual(merged.map(r => [r.id, r.at, r.atWords, r.place]), [[id(1), day(9), 'opened', 'Garden'], [id(2), day(7), 'worked on', 'Garden › Plans']]);

  // How far you got comes with the newest row, else from the other one (an answer that did not say how far).
  const reached = whereYouStopped({
    opened: [{ ...row('chat', 1, day(9)), reached: null }, { ...row('chat', 2, day(9)), reached: 'Question 3 in this chat' }],
    chats: [{ ...row('chat', 1, day(5)), reached: 'Question 2 in this chat' }, { ...row('chat', 2, day(5)), reached: 'Question 2 in this chat' }],
    records: [],
    exports: [],
  });
  assert.deepEqual(reached.map(r => r.reached), ['Question 2 in this chat', 'Question 3 in this chat']);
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
  assert.equal(filedInWords([item(1, {}, GARDEN), item(2, {}, GARDEN)]), ', filed in Garden');
  assert.equal(filedInWords([item(1, {}, GARDEN), item(2)]), '');
  assert.equal(filedInWords([item(1), item(2)]), '');
  assert.equal(filedInWords([]), '');
  // The project to open from the row: only when every one of them is in it.
  assert.deepEqual(filedInProject([item(1, {}, GARDEN), item(2, {}, GARDEN)]), { id: P, name: 'Garden' });
  assert.equal(filedInProject([item(1, {}, GARDEN), item(2)]), null);
  assert.equal(filedInProject([]), null);
});

test('the count line names the exports read and those that could not be read', () => {
  const nothing = { changed: 0, changedLimit: 100, broughtIn: 0, broughtInLimit: 50, checks: 0 };
  assert.equal(sinceCountWords({ ...nothing, exportsRead: 0, exportsFailed: 0 }), null);
  assert.equal(sinceCountWords({ ...nothing, exportsRead: 1 }), '1 export was read.');
  assert.equal(sinceCountWords({ ...nothing, exportsRead: 2, exportsFailed: 1 }), '2 exports were read and 1 export could not be read.');
  assert.equal(sinceCountWords({ ...nothing, changed: 3, broughtIn: 2, exportsRead: 1, checks: 1 }),
    '3 records changed, 2 sources were brought in, 1 export was read and 1 decision is worth a check.');
});

test('nothing is known of an item the page did not read: no place is claimed, and the plain word says what it is', () => {
  const [source, record] = openedStops([opened(1, 'source'), opened(2, 'record')], none);
  assert.deepEqual([source!.place, source!.tag.code, record!.place, record!.tag.code], [undefined, 'source', undefined, 'record']);
});

test('how far you got, in a sentence (owner decision 24): a page, a passage, a message, a chat\'s question; the start; or nothing', () => {
  const source = (position: RecentItem['position'], extent?: RecentItem['extent']) => reachedWords({ kind: 'source', position, extent });
  assert.equal(source({ page: 3 }, { unit: 'page', at: 3, of: 12 }), 'Page 3 of 12');
  assert.equal(source({ page: 3 }, { unit: 'page', at: 3, of: null }), 'Page 3', 'only the Reader counts its pages: the page alone');
  assert.equal(source({ startChar: 900 }, { unit: 'message', at: 40, of: 212 }), 'Message 40 of 212');
  assert.equal(source({ markId: MARK }, { unit: 'passage', at: 5, of: 9 }), 'Passage 5 of 9');
  assert.equal(reachedWords({ kind: 'chat', position: null, extent: { unit: 'turn', at: 4, of: 4 } }), 'Question 4 in this chat');
  // No position: opened at the top. A position the API could not place, a record, a chat with no question: nothing.
  assert.equal(source(null, null), 'Opened at the start');
  assert.equal(source(null), 'Opened at the start', 'an answer without extents still knows a source opened at its top');
  assert.equal(source({ startChar: 900 }, null), null);
  assert.equal(source({ startChar: 900 }), null);
  assert.equal(reachedWords({ kind: 'record', position: null, extent: null }), null);
  assert.equal(reachedWords({ kind: 'chat', position: null, extent: null }), null);
});

test('what you opened and your chats say how far you got; a record and an export do not', () => {
  const rows = openedStops([
    opened(1, 'source', { position: { startChar: 10 }, extent: { unit: 'passage', at: 2, of: 7 } }),
    opened(2, 'source', { position: null, extent: null }),
    opened(3, 'chat', { extent: { unit: 'turn', at: 4, of: 4 } }),
    opened(4, 'record', { extent: null }),
    opened(5, 'source', { position: { page: 4 }, extent: { unit: 'page', at: 4, of: null } }),
  ], none);
  assert.deepEqual(rows.map(r => r.reached), ['Passage 2 of 7', 'Opened at the start', 'Question 4 in this chat', null, 'Page 4']);
  assert.deepEqual(chatStops([chat(1, { turnCount: 6 })], new Map()).map(r => r.reached), ['Question 6 in this chat']);
  assert.equal(recordStops([change(1, day(2))])[0]!.reached, null);
  assert.equal(exportStops([batch(1, {}, { total: 3, undecided: 3 })])[0]!.reached, null);
});
