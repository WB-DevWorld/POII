import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CreateRecordRequest, FileBroughtIn, FilePartView, FileReadAgain, FilesReadAgain, ImportItemPreview, ImportItemView, Locator, MAX_READ_AGAIN_LISTED,
  OrganisePendingQuery, OrganiseRunRequest, Place, READ_AGAIN_JOB, READ_ALL_AGAIN_JOB, ReadAgainOutcome, ReadingPart, RecordKind, SearchHit,
  SharedEvidence, SharedMark, SourceSpanView, StatementMode, filePartKinds, filePartStates, fileReadReasons, fileReadStates, placeKinds,
  STATED_NAME_MAX, StatedName, UpdateRecordRequest, statedRoles,
} from '../src/index.js';

test('vocabulary keeps attribution separate from approval', () => {
  assert.ok(statedRoles.includes('assistant'));
  assert.equal(RecordKind.safeParse('opinion').success, false);
  assert.equal(StatementMode.parse('pasted'), 'pasted');
});

test('a name as written in the source is optional text on one line, kept exactly as given', () => {
  for (const name of ['Mira', ' Mira  (site) ', 'x'.repeat(STATED_NAME_MAX)]) assert.equal(StatedName.parse(name), name);
  for (const name of ['', ' ', 'x'.repeat(STATED_NAME_MAX + 1), 'Mira\n', 'Mira\u2028Tobin']) assert.equal(StatedName.safeParse(name).success, false);
  const id = '019277a0-0000-7000-8000-000000000000';
  const create = { kind: 'fact', title: 'T', statementMode: 'quoted', evidence: [{ sourceId: id, startChar: 0, endChar: 1 }] };
  const plain = CreateRecordRequest.parse(create);
  assert.equal('statedName' in plain, false, 'left out stays left out');
  const named = CreateRecordRequest.parse({ ...create, statedName: 'Mira' });
  assert.deepEqual([named.statedName, named.statedRole, named.statedByActorId], ['Mira', 'unknown', undefined]);
  assert.equal(UpdateRecordRequest.parse({ statedName: null }).statedName, null);
});

test('locators require a hashed excerpt', () => {
  const sha = 'a'.repeat(64);
  assert.equal(Locator.safeParse({ revisionId: '019277a0-0000-7000-8000-000000000000', startChar: 0, endChar: 5,
    startLine: 1, endLine: 1, excerpt: 'hello', excerptSha256: sha }).success, true);
  assert.equal(Locator.safeParse({ revisionId: 'nope', startChar: 0, endChar: 5, startLine: 1, endLine: 1,
    excerpt: 'hello', excerptSha256: 'short' }).success, false);
});

test('the count of what is still to organise takes a list as a run does, or one source; a run takes one source by its id', () => {
  const id = '019277a0-0000-7000-8000-000000000000';
  assert.deepEqual(OrganisePendingQuery.parse({ from: `folder:${id}` }).from, { kind: 'folder', id });
  assert.deepEqual(OrganisePendingQuery.parse({ from: 'view:unfiled' }).from, { kind: 'view', view: 'unfiled' });
  assert.deepEqual(OrganisePendingQuery.parse({ from: `source:${id}` }).from, { kind: 'source', id });
  assert.equal(OrganisePendingQuery.safeParse({ from: 'source:nope' }).success, false);
  assert.equal(OrganiseRunRequest.safeParse({ from: { kind: 'source', id } }).success, false, 'a run’s `from` is a list');
  assert.equal(OrganiseRunRequest.safeParse({ sources: [id] }).success, true);
});

test('ADR-0025 §3: a locator may name the place of a file it lies in; a text locator names none', () => {
  const sha = 'a'.repeat(64);
  const base = { revisionId: '019277a0-0000-7000-8000-000000000000', startChar: 0, endChar: 5, startLine: 1, endLine: 1, excerpt: 'hello', excerptSha256: sha };
  assert.equal(Locator.safeParse(base).success, true, 'unchanged for text sources');
  assert.equal('place' in Locator.parse(base), false);
  for (const place of [
    { kind: 'page', from: 4, to: 4 },
    { kind: 'page', from: 4, to: 5 },
    { kind: 'sheet', sheet: 'Prices', range: 'B2:D9' },
    { kind: 'sheet', sheet: 'Prices', range: 'XFD1048576' },
    { kind: 'slide', from: 7, to: 7, notes: true },
    { kind: 'paragraph', from: 12, to: 12, heading: 'Pricing' },
    { kind: 'paragraph', from: 1, to: 3, heading: null },
  ]) {
    assert.deepEqual(Locator.parse({ ...base, place }).place, place, JSON.stringify(place));
  }
  for (const place of [
    { kind: 'page', from: 5, to: 4 },
    { kind: 'page', from: 0, to: 1 },
    { kind: 'sheet', sheet: '', range: 'B2' },
    { kind: 'sheet', sheet: 'Prices', range: 'b2:d9' },
    { kind: 'sheet', sheet: 'Prices', range: 'B0' },
    { kind: 'sheet', sheet: 'Prices', range: 'B2:' },
    { kind: 'slide', from: 7, to: 7 },
    { kind: 'paragraph', from: 2, to: 1, heading: null },
    { kind: 'cell', from: 1, to: 1 },
  ]) {
    assert.equal(Place.safeParse(place).success, false, JSON.stringify(place));
    assert.equal(Locator.safeParse({ ...base, place }).success, false, JSON.stringify(place));
  }
});

test('ADR-0025 §1: the codes of files that are not text', () => {
  assert.deepEqual([...fileReadStates], ['read', 'read_in_part', 'not_read']);
  assert.deepEqual([...fileReadReasons], ['no_text', 'locked', 'damaged', 'too_large', 'type_not_read', 'stopped']);
  assert.deepEqual([...filePartKinds], ['page', 'sheet', 'slide', 'notes', 'heading']);
  assert.deepEqual([...filePartStates], ['read', 'no_text']);
  assert.deepEqual([...placeKinds], ['page', 'sheet', 'slide', 'paragraph']);
});

test('ADR-0025 §1: a bring-in result says whether the name disagreed with the content, and how evidence re-anchored', () => {
  const id = '01900000-0000-7000-8000-000000000001';
  const base = {
    sourceId: id, revisionId: id, outcome: 'created', deduplicated: false, neverSendTightened: false, mediaType: 'application/pdf',
    reading: { state: 'read_in_part', reason: null },
  };
  assert.equal(FileBroughtIn.safeParse(base).success, false, 'nameDisagrees is always said');
  assert.equal(FileBroughtIn.parse({ ...base, nameDisagrees: true }).nameDisagrees, true);
  const added = { ...base, outcome: 'revision_added', nameDisagrees: false, reanchored: { exact: 2, moved: 1, lost: 0 } };
  assert.deepEqual(FileBroughtIn.parse(added).reanchored, { exact: 2, moved: 1, lost: 0 });
  assert.equal(FileBroughtIn.safeParse({ ...added, reanchored: { exact: -1, moved: 0, lost: 0 } }).success, false);
});

test('ADR-0025 §4: a reading view may carry the parts of a file; each part is where it sits in the text layer', () => {
  const page = { kind: 'page', number: 3, name: null, level: null, hidden: false, startChar: 120, endChar: 120, state: 'no_text', lineRuns: null };
  assert.deepEqual(ReadingPart.parse(page), page);
  const sheet = { kind: 'sheet', number: 1, name: 'Prices', level: null, hidden: true, startChar: 0, endChar: 40, state: 'read', lineRuns: [[2, 2, 3]] };
  assert.deepEqual(ReadingPart.parse(sheet), sheet);
  for (const bad of [
    { ...page, number: 0 },
    { ...page, kind: 'chapter' },
    { ...page, state: 'unread' },
    { ...page, startChar: -1 },
    { ...sheet, lineRuns: [[0, 1, 1]] },
    { ...sheet, lineRuns: [[1, 1]] },
    { ...page, level: 10 },
  ]) {
    assert.equal(ReadingPart.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

test('ADR-0025 §5: reading a file again names what it did, and the owner\'s run lists what changed', () => {
  assert.deepEqual([...ReadAgainOutcome.options], ['unchanged', 'revision_added', 'not_stored', 'source_changed']);
  assert.deepEqual([READ_AGAIN_JOB, READ_ALL_AGAIN_JOB], ['source.read_again', 'source.read_all_again']);
  const id = '019277a0-0000-7000-8000-000000000000';
  const unchanged = {
    sourceId: id, readRevisionId: id, outcome: 'unchanged', revisionId: null, textMadeBy: { name: 'poii.pdf-text', version: 1 },
    reading: { state: 'read', reason: null }, code: null,
  };
  assert.deepEqual(FileReadAgain.parse(unchanged), unchanged);
  const added = { ...unchanged, outcome: 'revision_added', revisionId: id, reanchored: { exact: 1, moved: 0, lost: 2 } };
  assert.deepEqual(FileReadAgain.parse(added), added);
  assert.equal(FileReadAgain.safeParse({ ...unchanged, outcome: 'read_again' }).success, false);
  const run = { files: 2, unchanged: 1, revisionsAdded: 1, notStored: 0, sourceChanged: 0, changed: [added], more: false };
  assert.deepEqual(FilesReadAgain.parse(run), run);
  assert.equal(FilesReadAgain.safeParse({ ...run, changed: Array(MAX_READ_AGAIN_LISTED + 1).fill(added) }).success, false);
});

test('ADR-0025 §9: search hits and spans name the place of a file; a text source names none', () => {
  const rev = '019277a0-0000-7000-8000-000000000000';
  const hit = {
    type: 'source', id: '019277a0-0000-7000-8000-000000000001', title: 'Prices', headline: 'Crane', rank: 0.1, reviewState: null, kind: null,
    span: { revisionId: rev, startChar: 11, endChar: 16, startLine: 2 },
    passage: { revisionId: rev, ordinal: 0, startChar: 0, endChar: 20, startLine: 1 },
    matchingPassages: 1,
  };
  const parsed = SearchHit.parse(hit);
  assert.equal('place' in parsed.span!, false, 'a text source’s span is unchanged');
  assert.equal('place' in parsed.passage!, false, 'a text source’s passage is unchanged');
  const sheet = SearchHit.parse({
    ...hit,
    span: { ...hit.span, place: { kind: 'sheet', sheet: 'Prices', range: 'B2' } },
    passage: { ...hit.passage, place: { kind: 'sheet', sheet: 'Prices', range: 'B1:C2' } },
  });
  assert.deepEqual(sheet.span!.place, { kind: 'sheet', sheet: 'Prices', range: 'B2' });
  assert.deepEqual(sheet.passage!.place, { kind: 'sheet', sheet: 'Prices', range: 'B1:C2' });
  assert.equal(SearchHit.safeParse({ ...hit, passage: { ...hit.passage, place: { kind: 'page', from: 2, to: 1 } } }).success, false);

  const span = {
    sourceId: '019277a0-0000-7000-8000-000000000001', sourceTitle: 'Report', revisionId: rev, revisionNo: 1, isCurrentRevision: true,
    revisionContentSha256: 'a'.repeat(64), startChar: 0, endChar: 5, startLine: 1, endLine: 1, text: 'hello', textSha256: 'b'.repeat(64),
  };
  assert.equal('place' in SourceSpanView.parse(span), false);
  assert.deepEqual(SourceSpanView.parse({ ...span, place: { kind: 'slide', from: 7, to: 7, notes: true } }).place, { kind: 'slide', from: 7, to: 7, notes: true });
});

test('ADR-0025 §7: a shared passage of a file names its place; a text source’s names none', () => {
  const evidence = {
    sourceTitle: 'Report', revisionNo: 1, role: 'primary', anchorResult: 'exact', available: true, startLine: 3, endLine: 3, excerpt: 'Crane',
  };
  assert.equal('place' in SharedEvidence.parse(evidence), false, 'a text source’s evidence is unchanged');
  assert.deepEqual(SharedEvidence.parse({ ...evidence, place: { kind: 'page', from: 4, to: 5 } }).place, { kind: 'page', from: 4, to: 5 });
  assert.equal(SharedEvidence.safeParse({ ...evidence, place: { kind: 'sheet', sheet: 'Prices', range: 'B2:' } }).success, false);
  const mark = {
    record: {
      kind: 'decision', title: 'Crane', reviewState: 'confirmed', lifecycleStatus: 'unknown', statedRole: 'owner', statementMode: 'quoted',
      statedByDisplayName: 'Owner', recordedAt: '2026-12-13T10:00:00.000Z', effectiveAt: null, effectiveAtStatus: 'unknown', observedAt: null,
      observedAtStatus: 'not_applicable', body: '',
    },
    approval: null,
    spans: [{ startChar: 0, endChar: 5, anchorResult: 'exact', role: 'primary' }],
  };
  assert.equal('place' in SharedMark.parse(mark).spans[0]!, false);
  const placed = SharedMark.parse({ ...mark, spans: [{ ...mark.spans[0], place: { kind: 'slide', from: 7, to: 7, notes: true } }] });
  assert.deepEqual(placed.spans[0]!.place, { kind: 'slide', from: 7, to: 7, notes: true });
});

test('ADR-0025 §9: an import library item may be a file, with how much of it was read; its preview may carry the map', () => {
  const id = '019277a0-0000-7000-8000-000000000000';
  const item = {
    id, batchId: id, position: 0, kind: 'document', provider: null, externalId: null, originKey: null, title: 'report.pdf',
    fileName: 'docs/report.pdf', createdAt: null, updatedAt: null, projectId: null, messageCount: null, charLength: 0, preview: '',
    existingState: 'new', existingSourceId: null, decision: 'undecided', importStatus: 'not_imported', sourceId: null, importOutcome: null,
    importError: null, reviewedAt: null,
  };
  assert.equal(ImportItemView.safeParse(item).success, true, 'an item without `file` parses as before');
  assert.equal(ImportItemView.parse({ ...item, file: null }).file, null);
  const file = { mediaType: 'application/pdf', sha256: 'a'.repeat(64), byteLength: 1670, reading: { state: 'not_read', reason: 'no_text' } };
  assert.deepEqual(ImportItemView.parse({ ...item, file }).file, file);
  assert.equal(ImportItemView.safeParse({ ...item, file: { ...file, reading: { state: 'unread', reason: null } } }).success, false);
  assert.equal(ImportItemView.safeParse({ ...item, file: { ...file, byteLength: 0 } }).success, false);

  const preview = { item, text: 'Page one.', layout: { kind: 'document', format: 'plain', blocks: [] } };
  assert.equal(ImportItemPreview.parse(preview).parts, undefined, 'a preview without `parts` parses as before');
  const parts = [{ kind: 'page', number: 1, name: null, level: null, startChar: 0, endChar: 9, state: 'read', hidden: false }];
  assert.deepEqual(ImportItemPreview.parse({ ...preview, parts }).parts, parts);
  assert.equal(ImportItemPreview.safeParse({ ...preview, parts: [{ ...parts[0], kind: 'chapter' }] }).success, false);
  // A sheet's line runs come with the map, so the preview draws it as the Reader does; null on a page, absent before.
  const sheet = { ...parts[0], kind: 'sheet', name: 'Prices', lineRuns: [[1, 1, 2]] };
  assert.deepEqual(ImportItemPreview.parse({ ...preview, parts: [sheet, { ...parts[0], lineRuns: null }] }).parts?.map(p => p.lineRuns), [[[1, 1, 2]], null]);
  assert.equal(ImportItemPreview.safeParse({ ...preview, parts: [{ ...sheet, lineRuns: [[0, 1, 2]] }] }).success, false);
  assert.equal(FilePartView.safeParse({ kind: 'heading', number: 3, name: 'Pricing', level: 2, startChar: 4, endChar: 11, state: 'read', hidden: false }).success, true);
  assert.equal(FilePartView.safeParse({ kind: 'heading', number: 3, name: 'Pricing', level: 10, startChar: 4, endChar: 11, state: 'read', hidden: false }).success, false);
});
