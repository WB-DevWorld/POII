// ADR-0021 §2: the count next to "Suggest labels and folders" (src/lib/organise-pending.ts): who sees it, the API path
// of each list and of one source, every source the list holds as a run reads it, and the count in words, saying what it
// takes that the list on screen may not show, and when a list goes on past what a run reads. The counts in a browser:
// organise-entry.spec.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listedCount, mayOrganise, pendingApiPath, pendingWords } from '../src/lib/organise-pending';

const F = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
/** The most sources one run takes (ORGANISE_RUN_MAX_SOURCES, handed in by OrganiseLink). */
const RUN_MAX = 200;
/** The most sources a list is read to (ORGANISE_FROM_MAX_SOURCES, handed in by OrganiseLink). */
const FROM_MAX = 10_000;
/** An answer of the API: still to do, never send, nothing new; `limited` when the list goes on past FROM_MAX. */
const n = (sources: number, neverSend: number, nothingNew: number, limited = false) => ({ sources, neverSend, nothingNew, limited });

test('the count is shown only to someone who may start organising, while AI is on, as a list’s button is', () => {
  assert.equal(mayOrganise({ aiEnabled: true, allowed: ['read', 'propose', 'confirm', 'ai_execute'] }), true);
  assert.equal(mayOrganise({ aiEnabled: false, allowed: ['read', 'ai_execute'] }), false, 'AI off');
  assert.equal(mayOrganise({ aiEnabled: true, allowed: ['read', 'propose', 'confirm'] }), false, 'an approver without an AI allowance');
  assert.equal(mayOrganise({ aiEnabled: true, allowed: ['read'] }), false, 'a viewer or a token');
  assert.equal(mayOrganise({ aiEnabled: true }), false, 'nothing said: nothing shown');
  assert.equal(mayOrganise(null), false);
  assert.equal(mayOrganise(undefined), false);
});

test('the API path: a list as the organising page writes it', () => {
  assert.equal(pendingApiPath({ kind: 'folder', id: F }), `/v1/ai/organise/pending?from=folder%3A${F}`);
  assert.equal(pendingApiPath({ kind: 'project', id: F }), `/v1/ai/organise/pending?from=project%3A${F}`);
  assert.equal(pendingApiPath({ kind: 'import_batch', id: F }), `/v1/ai/organise/pending?from=import_batch%3A${F}`);
  assert.equal(pendingApiPath({ kind: 'view', view: 'unfiled' }), '/v1/ai/organise/pending?from=view%3Aunfiled');
  // One source, the Reader's: a run takes it by its id, so the organising page has no `from` for it.
  assert.equal(pendingApiPath({ kind: 'source', id: F }), `/v1/ai/organise/pending?from=source%3A${F}`);
});

test('every source the list holds: still to do, never send and nothing new', () => {
  assert.equal(listedCount(n(12, 2, 26)), 40);
  assert.equal(listedCount(n(0, 0, 0)), 0);
});

test('the count in words: ADR-0021 §2’s sentence, then what a run leaves out, never-send as a number only', () => {
  assert.deepEqual(pendingWords(n(12, 2, 26), { kind: 'files' }, RUN_MAX, FROM_MAX), {
    lead: '12 sources here have passages not organised yet.',
    rest: '26 with nothing new; 2 marked never send to AI, left out.',
  });
  assert.deepEqual(pendingWords(n(1, 0, 0), { kind: 'files' }, RUN_MAX, FROM_MAX), { lead: '1 source here has passages not organised yet.', rest: '' });
  assert.deepEqual(pendingWords(n(0, 1, 3), { kind: 'files' }, RUN_MAX, FROM_MAX), {
    lead: 'No source here has passages not organised yet.',
    rest: '3 with nothing new; 1 marked never send to AI, left out.',
  });
  assert.equal(pendingWords(n(2, 5, 0), { kind: 'files' }, RUN_MAX, FROM_MAX).rest, '5 marked never send to AI, left out.');
});

test('an import batch: the sources it brought in', () => {
  assert.deepEqual(pendingWords(n(3, 0, 1), { kind: 'import_batch' }, RUN_MAX, FROM_MAX), {
    lead: '3 sources brought in have passages not organised yet.',
    rest: '1 with nothing new.',
  });
  assert.equal(pendingWords(n(0, 0, 4), { kind: 'import_batch' }, RUN_MAX, FROM_MAX).lead, 'No source brought in has passages not organised yet.');
});

test('more than one run takes: how many wait for a later run, in the organising page’s words', () => {
  const over = RUN_MAX + 40;
  assert.equal(
    pendingWords(n(over, 0, 0), { kind: 'files' }, RUN_MAX, FROM_MAX).rest,
    '40 more than one run takes, for a later run.',
  );
  assert.equal(pendingWords(n(RUN_MAX, 0, 0), { kind: 'files' }, RUN_MAX, FROM_MAX).rest, '', 'exactly one run');
});

test('what the count takes that the list on screen does not show: the folders inside, and archived sources', () => {
  const p = n(3, 1, 0);
  assert.equal(pendingWords(p, { kind: 'files', folders: 'inside_folder' }, RUN_MAX, FROM_MAX).rest, '1 marked never send to AI, left out. This counts the folders inside this one too.');
  assert.equal(pendingWords(p, { kind: 'files', folders: 'in_project' }, RUN_MAX, FROM_MAX).rest, '1 marked never send to AI, left out. This counts what is filed in its folders too.');
  assert.equal(
    pendingWords(n(2, 0, 0), { kind: 'files', archived: 'active' }, RUN_MAX, FROM_MAX).rest,
    'It counts archived sources too, as a run takes them; the list below shows active ones only.',
  );
  assert.equal(
    pendingWords(n(2, 0, 0), { kind: 'files', archived: 'archived' }, RUN_MAX, FROM_MAX).rest,
    'It counts sources in use too, as a run takes them; the list below shows archived ones only.',
  );
  assert.equal(pendingWords(n(2, 0, 0), { kind: 'files' }, RUN_MAX, FROM_MAX).rest, '', 'the list shows both: nothing to add');
});

test('a list longer than a run reads: it says the count is of the newest 10,000 (a batch’s first 10,000 items)', () => {
  assert.equal(
    pendingWords(n(3, 1, 9_996, true), { kind: 'files', folders: 'inside_folder' }, RUN_MAX, FROM_MAX).rest,
    '9,996 with nothing new; 1 marked never send to AI, left out. This counts the folders inside this one too. A run reads the newest 10,000 sources here, so this counts those.',
  );
  assert.equal(
    pendingWords(n(0, 0, 10_000, true), { kind: 'import_batch' }, RUN_MAX, FROM_MAX).rest,
    '10,000 with nothing new. A run reads the first 10,000 items brought in, so this counts those.',
  );
  assert.ok(!pendingWords(n(0, 0, 10_000), { kind: 'files' }, RUN_MAX, FROM_MAX).rest.includes('A run reads'), 'exactly 10,000: nothing past it');
});

test('one source (the Reader): whether it has anything new, in its own words', () => {
  assert.deepEqual(pendingWords(n(1, 0, 0), { kind: 'source' }, RUN_MAX, FROM_MAX), { lead: 'This source has passages not organised yet.', rest: '' });
  assert.deepEqual(pendingWords(n(0, 0, 1), { kind: 'source' }, RUN_MAX, FROM_MAX), {
    lead: 'This source has nothing new to organise.',
    rest: 'Everything in it was organised before, or it has no text.',
  });
  assert.deepEqual(pendingWords(n(0, 1, 0), { kind: 'source' }, RUN_MAX, FROM_MAX), { lead: 'This source is marked never send to AI.', rest: 'Nothing in it is sent.' });
});
