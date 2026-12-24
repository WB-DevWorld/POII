// A backup never reads as a good one when the database is newer than this version (after a rollback). A newer
// version's migrations add tables, and columns to tables this version knows; this version would copy neither, and the
// file might restore in no version. So the backup is refused before anything is written: the job fails with
// `database_newer`, the scheduled run is marked failed, `latest.json` and the files already kept stay as they were (no
// older good backup is pruned), and the message says what to do. The last good backup still restores.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { BackupView, HealthVersion, JobView, RestoreJobResult } from '@poii/contracts';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { main as backupMain } from '../src/backup-cli.js';
import { exportRun } from '../src/db/schema/index.js';
import { newerDatabase, newerDatabaseMessage, shippedMigrations } from '../src/modules/backup/newer-database.js';
import { NOT_BACKED_UP } from '../src/modules/backup/registry.js';
import { LATEST_POINTER, type BackupPointer } from '../src/ops/backup-runner.js';
import { makeBackup, runJob, uploadFile } from './backup-helpers.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

type Fresh = { url: string; drop: () => Promise<void> };

// What a newer version adds, as its migrations would: a migration row, new tables, and a new column on a table this
// version backs up. Tables this version leaves out on purpose (NOT_BACKED_UP, with the reason) are never reported.
const NEWER_MIGRATION = '0099_from_a_newer_version';
const NEWER_TABLES = ['meeting_note_from_a_newer_version', 'vote_from_a_newer_version'];
const NEWER_COLUMN = { table: 'record', column: 'review_due_at' };

describe('backup: refused on a database newer than this version, never a partial good one (integration)', { skip: skipIntegration }, () => {
  const dbs: Fresh[] = [];
  const apis: TestApi[] = [];
  let db: Fresh;
  let api: TestApi;
  let c: Client;
  let backupDir: string;
  let raw: pg.Client;
  const runnerEnv = (keep: string) => ({
    DATABASE_URL: db.url, POII_STORAGE_LOCAL_DIR: api.storageDir, POII_BACKUP_TARGET: 'local', POII_BACKUP_LOCAL_DIR: backupDir, POII_BACKUP_KEEP: keep,
  });
  const quiet = () => undefined;

  before(async () => {
    db = await createFreshDatabase();
    dbs.push(db);
    api = await startApi(db.url);
    apis.push(api);
    c = client(api.base);
    backupDir = mkdtempSync(join(tmpdir(), 'poii-newer-db-'));
    raw = new pg.Client({ connectionString: db.url });
    await raw.connect();
    assert.equal((await c.post('/v1/sources', { title: 'a note', kind: 'paste', content: 'A note to back up.' })).status, 201);
  });

  after(async () => {
    await raw?.end();
    for (const a of apis) await a.close();
    for (const d of dbs) await d.drop();
    if (backupDir) rmSync(backupDir, { recursive: true, force: true });
  });

  /** Starts a backup job from the Backup page and runs it. */
  const pageBackup = async () => {
    const started = await c.post('/v1/backups', {});
    assert.equal(started.status, 202, JSON.stringify(started.body));
    return runJob(api, c, JobView.parse(started.body).id);
  };
  const backupCount = async () => (await api.db.orm.select().from(exportRun).where(eq(exportRun.kind, 'backup'))).length;

  test('a database this version made is not newer: nothing found, backups work', async () => {
    assert.ok(shippedMigrations()!.size >= 20, 'the shipped migrations are read');
    assert.deepEqual(await newerDatabase(api.db.orm), { migrations: [], tables: [], columns: [] });
    for (const name of ['job', 'auth_session', 'source_passage', 'poii_migrations']) assert.ok(name in NOT_BACKED_UP, `${name} is left out on purpose`);
    await makeBackup(api, c);
    const good = await backupMain(runnerEnv('1'), quiet);
    assert.equal(good.status, 'succeeded', String(good.error));
  });

  for (const kind of ['migrations', 'tables', 'columns'] as const) {
    test(`refused when the database has ${kind} this version does not know`, async () => {
      const undo: string[] = [];
      if (kind === 'migrations') {
        await raw.query(`INSERT INTO poii_migrations(name, sha256) VALUES ($1, 'x')`, [`${NEWER_MIGRATION}.sql`]);
        undo.push(`DELETE FROM poii_migrations WHERE name = '${NEWER_MIGRATION}.sql'`);
      } else if (kind === 'tables') {
        for (const name of NEWER_TABLES) {
          await raw.query(`CREATE TABLE ${name} (id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspace(id))`);
          undo.push(`DROP TABLE ${name}`);
        }
      } else {
        await raw.query(`ALTER TABLE ${NEWER_COLUMN.table} ADD COLUMN ${NEWER_COLUMN.column} timestamptz`);
        undo.push(`ALTER TABLE ${NEWER_COLUMN.table} DROP COLUMN ${NEWER_COLUMN.column}`);
      }
      try {
        const found = await newerDatabase(api.db.orm);
        const expected = { migrations: [] as string[], tables: [] as string[], columns: [] as string[] };
        if (kind === 'migrations') expected.migrations = [NEWER_MIGRATION];
        if (kind === 'tables') expected.tables = NEWER_TABLES;
        if (kind === 'columns') expected.columns = [`${NEWER_COLUMN.table}.${NEWER_COLUMN.column}`];
        assert.deepEqual(found, expected);
        const message = newerDatabaseMessage(found);
        for (const name of [...found.migrations, ...found.tables, ...found.columns]) assert.ok(message.includes(name), name);
        assert.match(message, /^No backup was made: .*Keep the last backup made by the newer version\. .*pg_dump.*storage volume\. After updating, make a new backup\.$/);

        // From the Backup page: the job fails with the reason, and no backup is listed or kept.
        const before = await backupCount();
        const job = await pageBackup();
        assert.equal(job.status, 'failed', JSON.stringify(job));
        assert.equal(job.error?.code, 'database_newer');
        assert.equal(job.error?.message, message);
        assert.equal(await backupCount(), before);
        assert.equal(BackupView.array().parse((await c.get('/v1/backups')).body).length, before);
        // The v1 document is refused too.
        const v1 = await c.post('/v1/backup', {});
        assert.equal(v1.status, 409, JSON.stringify(v1.body));
        assert.equal(v1.body.error, 'database_newer');

        // The scheduled runner, with retention 1: failed, nothing written, nothing pruned, latest.json unchanged.
        const files = readdirSync(backupDir).sort();
        const pointer = readFileSync(join(backupDir, LATEST_POINTER), 'utf8');
        const run = await backupMain(runnerEnv('1'), quiet);
        assert.equal(run.status, 'failed');
        assert.equal(run.error, message);
        assert.equal(run.objectKey, null);
        assert.deepEqual(run.deleted, []);
        assert.deepEqual(readdirSync(backupDir).sort(), files);
        assert.equal(readFileSync(join(backupDir, LATEST_POINTER), 'utf8'), pointer);
        const version = HealthVersion.parse(await (await fetch(`${api.base}/health/version`)).json());
        assert.equal(version.backup?.lastStatus, 'failed', 'status pages show no new good backup');
      } finally {
        for (const statement of undo.reverse()) await raw.query(statement);
      }
      assert.deepEqual(await newerDatabase(api.db.orm), { migrations: [], tables: [], columns: [] }, 'undone');
    });
  }

  test('the last good backup, which the refused runs left in place, restores into an empty install', async () => {
    const pointer = JSON.parse(readFileSync(join(backupDir, LATEST_POINTER), 'utf8')) as BackupPointer;
    const fresh = await createFreshDatabase();
    dbs.push(fresh);
    const empty = await startApi(fresh.url);
    apis.push(empty);
    const c2 = client(empty.base);
    const upload = await uploadFile(empty, c2, readFileSync(join(backupDir, pointer.objectKey)));
    const started = await c2.post('/v1/restore', { uploadId: upload.id });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const job = await runJob(empty, c2, JobView.parse(started.body).id);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    const restored = RestoreJobResult.parse(job.result);
    assert.deepEqual(restored.restored, pointer.counts);
    assert.equal(restored.backupSha256, pointer.contentSha256);
    // And once rolled forward (nothing newer any more), backups work again.
    const again = await backupMain(runnerEnv('1'), quiet);
    assert.equal(again.status, 'succeeded', String(again.error));
  });
});
