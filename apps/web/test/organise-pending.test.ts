// ADR-0021 §2: the count next to "Suggest labels and folders" (src/lib/organise-pending.ts): who sees it, the API path
// of each list, every source the list holds as a run reads it, and the count in words, saying what it takes that the
// list on screen may not show. The counts in a browser: organise-entry.spec.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listedCount, mayOrganise, pendingApiPath, pendingWords } from '../src/lib/organise-pending';

const F = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
/** The most sources one run takes (ORGANISE_RUN_MAX_SOURCES, handed in by OrganiseLink). */
const RUN_MAX = 200;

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
});

test('every source the list holds: still to do, never send and nothing new', () => {
  assert.equal(listedCount({ sources: 12, neverSend: 2, nothingNew: 26 }), 40);
  assert.equal(listedCount({ sources: 0, neverSend: 0, nothingNew: 0 }), 0);
});

test('the count in words: ADR-0021 §2’s sentence, then what a run leaves out, never-send as a number only', () => {
  assert.deepEqual(pendingWords({ sources: 12, neverSend: 2, nothingNew: 26 }, { kind: 'files' }, RUN_MAX), {
    lead: '12 sources here have passages not organised yet.',
    rest: '26 with nothing new; 2 marked never send to AI, left out.',
  });
  assert.deepEqual(pendingWords({ sources: 1, neverSend: 0, nothingNew: 0 }, { kind: 'files' }, RUN_MAX), { lead: '1 source here has passages not organised yet.', rest: '' });
  assert.deepEqual(pendingWords({ sources: 0, neverSend: 1, nothingNew: 3 }, { kind: 'files' }, RUN_MAX), {
    lead: 'No source here has passages not organised yet.',
    rest: '3 with nothing new; 1 marked never send to AI, left out.',
  });
  assert.equal(pendingWords({ sources: 2, neverSend: 5, nothingNew: 0 }, { kind: 'files' }, RUN_MAX).rest, '5 marked never send to AI, left out.');
});

test('an import batch: the sources it brought in', () => {
  assert.deepEqual(pendingWords({ sources: 3, neverSend: 0, nothingNew: 1 }, { kind: 'import_batch' }, RUN_MAX), {
    lead: '3 sources brought in have passages not organised yet.',
    rest: '1 with nothing new.',
  });
  assert.equal(pendingWords({ sources: 0, neverSend: 0, nothingNew: 4 }, { kind: 'import_batch' }, RUN_MAX).lead, 'No source brought in has passages not organised yet.');
});

test('more than one run takes: how many wait for a later run, in the organising page’s words', () => {
  const over = RUN_MAX + 40;
  assert.equal(
    pendingWords({ sources: over, neverSend: 0, nothingNew: 0 }, { kind: 'files' }, RUN_MAX).rest,
    '40 more than one run takes, for a later run.',
  );
  assert.equal(pendingWords({ sources: RUN_MAX, neverSend: 0, nothingNew: 0 }, { kind: 'files' }, RUN_MAX).rest, '', 'exactly one run');
});

test('what the count takes that the list on screen does not show: the folders inside, and archived sources', () => {
  const p = { sources: 3, neverSend: 1, nothingNew: 0 };
  assert.equal(pendingWords(p, { kind: 'files', folders: 'inside_folder' }, RUN_MAX).rest, '1 marked never send to AI, left out. This counts the folders inside this one too.');
  assert.equal(pendingWords(p, { kind: 'files', folders: 'in_project' }, RUN_MAX).rest, '1 marked never send to AI, left out. This counts what is filed in its folders too.');
  assert.equal(
    pendingWords({ sources: 2, neverSend: 0, nothingNew: 0 }, { kind: 'files', archived: 'active' }, RUN_MAX).rest,
    'It counts archived sources too, as a run takes them; the list below shows active ones only.',
  );
  assert.equal(
    pendingWords({ sources: 2, neverSend: 0, nothingNew: 0 }, { kind: 'files', archived: 'archived' }, RUN_MAX).rest,
    'It counts sources in use too, as a run takes them; the list below shows archived ones only.',
  );
  assert.equal(pendingWords({ sources: 2, neverSend: 0, nothingNew: 0 }, { kind: 'files' }, RUN_MAX).rest, '', 'the list shows both: nothing to add');
});
