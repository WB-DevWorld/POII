import assert from 'node:assert/strict';
import { test } from 'node:test';
import { finished, formatBytes, formatLabel, holdsLine, isEncryptedBackupName, percent, restoreMessage, restoreTechnical } from '../src/lib/backup';
import { explainCode } from '../src/lib/format';

test('sizes read in plain units', () => {
  assert.equal(formatBytes(980), '980 bytes');
  assert.equal(formatBytes(12_700), '12.4 KB');
  assert.equal(formatBytes(3.25 * 1024 * 1024), '3.3 MB');
  assert.equal(formatBytes(75.4 * 1024 * 1024), '75.4 MB');
  assert.equal(formatBytes(1.2 * 1024 ** 3), '1.20 GB');
  assert.equal(formatBytes(null), 'size not recorded');
});

test('what a backup holds, and its format, in words', () => {
  assert.equal(holdsLine({ sources: 1, records: 9, approvals: 7 }), '1 source, 9 records, 7 confirmations');
  assert.equal(holdsLine({}), '0 sources, 0 records, 0 confirmations');
  assert.equal(formatLabel({ formatVersion: 2 }), 'current format (.ndjson.gz)');
  assert.equal(formatLabel({ formatVersion: 1 }), 'older format (.json)');
});

test('a finished restore says what came back in plain words; a repeat says nothing changed; the ids are for "Technical details"', () => {
  const restored = { sources: 3, revisions: 1, records: 9, approvals: 2, evidence: 4, versions: 5, actors: 1, tombstones: 0, auditEvents: 7, sourceArrivals: 3 };
  assert.equal(
    restoreMessage({ workspaceId: 'w1', restored }),
    'Restore finished into this workspace: 3 sources, 1 source version, 9 records, 2 confirmations, 4 quoted passages, 5 record versions, ' +
      '1 person or program, 0 notes of deletions, 7 log entries, 3 arrivals.',
  );
  assert.equal(
    restoreMessage({ workspaceId: 'w1', restored: { sources: 0 }, alreadyRestored: true }),
    'This backup was already restored into this workspace; nothing changed: 0 sources.',
  );
  // A count this page does not know yet is shown under the API's name, never dropped.
  assert.equal(restoreMessage({ workspaceId: 'w1', restored: { sources: 1, somethingNew: 2 } }), 'Restore finished into this workspace: 1 source, 2 somethingNew.');
  // No id and none of the API's names for the counts in the message; all of them one step away.
  assert.doesNotMatch(restoreMessage({ workspaceId: 'w1', restored }), /w1|approvals|auditEvents|tombstones|revisions/);
  assert.deepEqual(restoreTechnical({ workspaceId: 'w1', restored: { sources: 3, approvals: 2 }, formatVersion: 2, backupSha256: 'ab12' }), [
    ['Workspace id', 'w1'],
    ['Format version', '2'],
    ['SHA-256 of the backup', 'ab12'],
    ['Rows restored', 'sources: 3, approvals: 2'],
  ]);
  assert.deepEqual(restoreTechnical({ workspaceId: 'w1', restored: {} }), [['Workspace id', 'w1'], ['Rows restored', '']]);
});

test('job progress as a share, and when a job is over', () => {
  assert.equal(percent({ progress: { done: 25, total: 200 } }), 12);
  assert.equal(percent({ progress: { done: 5 } }), null);
  assert.equal(percent({ progress: { done: 300, total: 200 } }), 100);
  assert.equal(finished({ status: 'running' }), false);
  for (const status of ['succeeded', 'failed', 'cancelled'] as const) assert.equal(finished({ status }), true);
});

test('a refused backup file is explained in plain words', () => {
  for (const code of ['truncated', 'hash_mismatch', 'count_mismatch', 'original_mismatch', 'not_a_backup', 'unknown_table', 'workspace_not_empty', 'encrypted']) {
    assert.match(explainCode(code) ?? '', /nothing was changed/i, code);
  }
});

test('an encrypted backup (.age) is recognised by its name, and the page says to decrypt it first without asking for a key', () => {
  for (const name of ['poii-backup-w-2026-12-02T03-15-00-000Z.ndjson.gz.age', 'BACKUP.AGE', 'x.age ']) assert.equal(isEncryptedBackupName(name), true, name);
  for (const name of ['poii-backup-w.ndjson.gz', 'old.json', 'storage.ndjson.gz', 'age.json']) assert.equal(isEncryptedBackupName(name), false, name);
  const help = explainCode('encrypted') ?? '';
  assert.match(help, /decrypt the file on your own computer first/i);
  assert.match(help, /never asks for the private key/i);
  assert.match(help, /.ndjson.gz/);
});
