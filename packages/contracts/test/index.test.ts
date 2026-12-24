import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Locator, OrganisePendingQuery, OrganiseRunRequest, RecordKind, StatementMode, statedRoles } from '../src/index.js';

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
