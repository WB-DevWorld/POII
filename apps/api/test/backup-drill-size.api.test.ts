// The backup drill at size (docs/runbooks/backup-and-restore-drill.md §9), at a tiny size: a synthetic workspace with
// its originals stored (synthetic:workspace --originals) is backed up by the backup runner, encrypted with age to a
// test key, then restored into an empty install by the drill's own commands, run as the runbook runs them:
// `drill.ts verify … -` (no fixture state) and `drill.ts compare` (every table in digests, every original byte for
// byte, never-send reads and searches through the API). A changed never-send flag makes compare fail.
// The full size (2,000 sources, 1 GB) never runs here.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { LocalFsStorage } from '../src/adapters/local-fs.storage.js';
import { main as backupMain } from '../src/backup-cli.js';
import { createDb } from '../src/db/client.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { ageIdentityFile, newAgeKeyPair } from '../src/modules/backup/age-stage.js';
import { fillSyntheticWorkspace, type FillResult } from '../src/ops/synthetic-workspace.js';
import { createFreshDatabase, skipIntegration, startApi, type TestApi } from './helpers.js';

const run = promisify(execFile);
const apiDir = fileURLToPath(new URL('..', import.meta.url));
/** Runs a drill command as the runbook does; a failure carries what the command printed. */
async function drill(...args: string[]): Promise<{ stdout: string; stderr: string }> {
  try {
    return await run(process.execPath, ['--import', 'tsx', 'src/ops/drill.ts', ...args], { cwd: apiDir, maxBuffer: 16 * 1024 * 1024 });
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    throw Object.assign(new Error(`drill ${args[0]} failed: ${e.stderr ?? ''}
${(e.stdout ?? '').slice(-2000)}`), { stderr: e.stderr ?? '' });
  }
}

describe('backup drill at size, tiny (synthetic workspace with originals, runner, verify -, compare)', { skip: skipIntegration }, () => {
  let src: { url: string; drop: () => Promise<void> } | undefined;
  let dst: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let work: string;
  let filled: FillResult;

  before(async () => {
    work = mkdtempSync(join(tmpdir(), 'poii-drill-size-'));
    src = await createFreshDatabase();
    dst = await createFreshDatabase();
    filled = await fillSyntheticWorkspace(src.url, {
      sources: 30, mb: 0.3, seed: 'tiny', workers: 2, originals: new LocalFsStorage(join(work, 'storage-src')),
    });
    api = await startApi(dst.url);
    // The drill talks to a running API, which runs its own jobs (main.ts starts the runner).
    api.app.get(JobRunner).start();
  });

  after(async () => {
    await api?.close();
    await src?.drop();
    await dst?.drop();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  test('--originals stores every revision as an import does, under sources/<source>/<revision>', async () => {
    assert.ok(filled.neverSend >= 1, 'the seed gives at least one never-send source');
    assert.equal(filled.originals, filled.revisions);
    const db = createDb(src!.url, 1);
    try {
      const rows = (await db.pool.query<{ source_id: string; id: string; storage_key: string; content_sha256: string }>(
        'SELECT source_id, id, storage_key, content_sha256 FROM source_revision',
      )).rows;
      assert.equal(rows.length, filled.revisions);
      for (const r of rows) {
        assert.equal(r.storage_key, `sources/${r.source_id}/${r.id}`);
        const bytes = readFileSync(join(work, 'storage-src', 'sources', r.source_id, r.id));
        assert.equal(createHash('sha256').update(bytes).digest('hex'), r.content_sha256, 'the original holds the revision text');
      }
    } finally {
      await db.close();
    }
  });

  test('the runner backs it up encrypted; verify - restores it; compare finds it whole, never-send flags included', async () => {
    const { identity, recipient } = await newAgeKeyPair();
    const keyFile = join(work, 'test-key.txt');
    writeFileSync(keyFile, ageIdentityFile(identity, recipient, 'TEST key pair for this test only'));
    const backed = await backupMain({
      DATABASE_URL: src!.url, POII_STORAGE_LOCAL_DIR: join(work, 'storage-src'), POII_BACKUP_TARGET: 'local',
      POII_BACKUP_LOCAL_DIR: join(work, 'target'), POII_BACKUP_AGE_RECIPIENTS: recipient,
    }, () => undefined);
    assert.equal(backed.status, 'succeeded', backed.error ?? '');
    assert.equal(backed.pointer?.originals.count, filled.revisions);

    const verified = await drill('verify', api!.base, join(work, 'target'), '-', dst!.url, '--identity-file', keyFile);
    assert.match(verified.stdout, /"event":"drill\.verified"/);
    for (const step of ['decrypted and checked against the pointer', 'file checked on its own', 'uploaded', 'restore job finished']) {
      assert.ok(verified.stdout.includes(`"step":"${step}"`), `verify prints the step "${step}"`);
    }
    // The drill prints a job's phase when a poll (every 250 ms) sees it, and a job keeps only its latest progress, so
    // at this tiny size the "Indexing the restored texts for search" phase can start and end between two polls (main
    // CI run 49134347397). The last phase is always printed, because the poll that finds the job finished reads it:
    // "Indexed N texts for search", which only the indexing writes. At size the indexing runs for minutes and is seen.
    const phases = verified.stdout.split('\n').filter(l => l.includes('"event":"drill.job"') && l.includes('"kind":"backup.restore"'))
      .map(l => (JSON.parse(l) as { phase: string }).phase);
    assert.equal(phases.at(-1), 'Indexed', `the restore's last phase printed is the end of the indexing: ${phases.join(' | ')}`);
    // The longest part of a restore at size says how far it got, and ends with every text indexed.
    const progress = (await api!.db.pool.query<{ progress: unknown }>("SELECT progress FROM job WHERE kind = 'backup.restore'")).rows[0]!.progress;
    assert.deepEqual(progress, { done: filled.revisions, total: filled.revisions, message: `Indexed ${filled.revisions} texts for search` });

    const compared = await drill('compare', src!.url, dst!.url, api!.base, join(work, 'storage-src'), api!.storageDir);
    const tables = JSON.parse(compared.stdout.split('\n').find(l => l.includes('"drill.compared"'))!).tables as Record<string, number>;
    assert.equal(tables.source, 30);
    assert.equal(tables['source never-send'], filled.neverSend);
    assert.equal(tables.source_revision, filled.revisions);
    assert.equal(tables['source_passage (rebuilt)'], filled.passages);
    assert.match(compared.stdout, /"step":"originals compared byte for byte".*"originals":\d+/);
    assert.match(compared.stdout, /"step":"reads and searches through the API"/);

    // A never-send flag lost in a restore is caught.
    await api!.db.pool.query('UPDATE source SET ai_allowed = true WHERE id = (SELECT id FROM source WHERE NOT ai_allowed ORDER BY id LIMIT 1)');
    await assert.rejects(
      drill('compare', src!.url, dst!.url, api!.base, join(work, 'storage-src'), api!.storageDir),
      (error: { stderr?: string }) => /the restored install against the backed-up one/.test(error.stderr ?? ''),
    );
  });
});
