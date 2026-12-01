// Removing a backup's file from this install's storage (ADR-0015 §8): backups made from the Backup page would otherwise
// pile up. The file goes; the record that the backup was made stays, with when and by whom, and the audit log says so.
// Nothing is mocked: real PostgreSQL, real storage directory.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { BackupView } from '@poii/contracts';
import { and, eq } from 'drizzle-orm';
import { newId } from '../src/common/util.js';
import { auditEvent, exportRun } from '../src/db/schema/index.js';
import { makeBackup } from './backup-helpers.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

describe('removing a backup file (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let c: Client;

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url);
    c = client(api.base);
    assert.equal((await c.post('/v1/sources', { title: 'Something to keep', kind: 'paste', content: `A note worth a backup ${newId()}` })).status, 201);
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  const list = async () => ((await c.get('/v1/backups')).body as unknown[]).map(b => BackupView.parse(b));

  test('the file goes, the record stays; a token cannot remove one, and removing twice is refused', async () => {
    const { backupId: older } = await makeBackup(api!, c);
    const { backupId: newer } = await makeBackup(api!, c);
    const key = (await api!.db.orm.select({ k: exportRun.storageKey }).from(exportRun).where(eq(exportRun.id, older)))[0]!.k!;
    assert.ok(existsSync(join(api!.storageDir, ...key.split('/'))), 'the file is in storage');

    // An owner token may read and propose, never remove a backup.
    const made = await c.post('/v1/tokens', { name: 'reader', scopes: ['read', 'propose'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal((await c.del(`/v1/backups/${older}/file`, undefined, { authorization: `Bearer ${made.body.secret}` })).status, 403);

    assert.equal((await c.del(`/v1/backups/${older}/file`)).status, 204);
    assert.ok(!existsSync(join(api!.storageDir, ...key.split('/'))), 'the file is gone from storage');
    const after = await list();
    const removed = after.find(b => b.id === older)!;
    assert.equal(removed.available, false);
    assert.ok(removed.fileRemovedAt, 'the record says when');
    assert.equal(after.find(b => b.id === newer)!.available, true, 'the other backup is untouched');
    assert.equal((await c.get(`/v1/backups/${older}/download`)).status, 404);

    const again = await c.del(`/v1/backups/${older}/file`);
    assert.equal(again.status, 409);
    assert.equal(again.body.error, 'backup_file_removed');
    assert.equal((await c.del(`/v1/backups/${newId()}/file`)).status, 404);

    const audited = await api!.db.orm.select().from(auditEvent)
      .where(and(eq(auditEvent.action, 'backup.file_removed'), eq(auditEvent.targetId, older)));
    assert.equal(audited.length, 1);
  });
});
