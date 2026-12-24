import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FileBroughtIn, Locator, OrganisePendingQuery, OrganiseRunRequest, Place, ReadingPart, RecordKind, StatementMode, filePartKinds,
  filePartStates, fileReadReasons, fileReadStates, placeKinds, statedRoles,
} from '../src/index.js';

test('vocabulary keeps attribution separate from approval', () => {
  assert.ok(statedRoles.includes('assistant'));
  assert.equal(RecordKind.safeParse('opinion').success, false);
  assert.equal(StatementMode.parse('pasted'), 'pasted');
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
