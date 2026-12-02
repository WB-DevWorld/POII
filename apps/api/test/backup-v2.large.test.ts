// poii.backup v2 at size (ADR-0015 §8 "Backups at any size", "tested with a large synthetic workspace"): a fictional
// workspace of many large sources is backed up by the job, downloaded, uploaded in parts to an empty install and
// restored by the job, while the process's resident memory (process.memoryUsage().rss) is sampled every few ms. Memory
// must stay well below the size of the data: nothing holds the workspace, the file or an original whole.
//
// POII_BACKUP_LARGE_MB sets the size of text plus originals (default 24, so the suite stays quick; the PR's local run
// used 320). The numbers are printed as one `backup.large` JSON line.
//
// A second test runs the scheduled backup runner on the same workspace with age encryption on (ADR-0015 §8), to a local
// directory, then decrypts the file in a stream with the private key given at that moment, as the drill does. Both
// are measured the same way and printed as one `backup.large.encrypted` line. The key pair is made by the test.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, mkdtempSync, rmSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { after, before, describe, test } from 'node:test';
import { BackupView, JobView, RestoreJobResult } from '@poii/contracts';
import { newId } from '../src/common/util.js';
import { BackupService } from '../src/modules/backup/backup.service.js';
import { newAgeKeyPair } from '../src/modules/backup/age-stage.js';
import { AGE_MAGIC } from '../src/modules/backup/stream-format.js';
import { decryptBackupFile } from '../src/ops/age-files.js';
import { runBackup } from '../src/ops/backup-runner.js';
import { LocalDirTarget } from '../src/ops/backup-target.js';
import { checkBackupFile } from '../src/ops/drill.js';
import { source, sourceArrival, sourceRevision } from '../src/db/schema/index.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { revisionStorageKey } from '../src/modules/sources/sources.service.js';
import { ORIGINAL_PART_BYTES } from '../src/modules/backup/stream-format.js';
import { sha256, uploadFile } from './backup-helpers.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

const MB = 1024 * 1024;
const TOTAL_MB = Number(process.env.POII_BACKUP_LARGE_MB ?? 24);

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

/** A fictional vocabulary: few enough distinct words that PostgreSQL's tsvector of a large text stays under 1 MB. */
const WORDS = Array.from({ length: 400 }, (_, i) => `lanter${(i * 7919).toString(36)}`.slice(0, 6 + (i % 5)));

/** Separators that PostgreSQL's parser skips: noise that keeps the text from compressing too well. */
const NOISE = ';!?()[]{}*&%$#~^,+=|';

/** Deterministic pseudo-random text of about `bytes` bytes, in lines of words with punctuation noise between them. */
function text(bytes: number, seed: number): string {
  let x = seed * 2654435761 >>> 0;
  const next = () => (x = (Math.imul(x, 1103515245) + 12345) >>> 0);
  const out: string[] = [];
  let size = 0;
  let line: string[] = [];
  while (size < bytes) {
    let word = WORDS[next() % WORDS.length]!;
    for (let n = next() % 4; n > 0; n--) word += NOISE[next() % NOISE.length];
    line.push(word);
    size += word.length + 1;
    if (line.length === 14) {
      out.push(line.join(' '));
      line = [];
    }
  }
  out.push(line.join(' '));
  return `${out.join('\n')}\n`;
}

/** Samples RSS every few ms until stopped; returns the highest value seen. */
function sampleRss(): { stop: () => number } {
  let peak = process.memoryUsage().rss;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 5);
  return { stop: () => (clearInterval(timer), Math.max(peak, process.memoryUsage().rss)) };
}

async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

describe(`poii.backup v2 with a large synthetic workspace (${TOTAL_MB} MB of text and originals)`, { skip: skipIntegration }, () => {
  let db1: { url: string; drop: () => Promise<void> } | undefined;
  let db2: { url: string; drop: () => Promise<void> } | undefined;
  let api1: TestApi | undefined;
  let api2: TestApi | undefined;
  let c1: Client;
  let c2: Client;
  let work: string;
  /** Set by the first test: the size of the workspace's text plus originals. */
  let dataBytes = 0;

  before(async () => {
    db1 = await createFreshDatabase();
    db2 = await createFreshDatabase();
    api1 = await startApi(db1.url);
    api2 = await startApi(db2.url);
    c1 = client(api1.base);
    c2 = client(api2.base);
    work = mkdtempSync(join(tmpdir(), 'poii-large-backup-'));
  });

  after(async () => {
    await api1?.close();
    await api2?.close();
    await db1?.drop();
    await db2?.drop();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  test('backup and restore stay well below the size of the data in memory, and reproduce every source and original', { timeout: 30 * 60_000 }, async () => {
    const me = (await c1.get('/v1/me')).body;
    const ws = me.workspace.id as string;
    const owner = me.actor.id as string;

    // Half the bytes are source text (in PostgreSQL), half the same bytes as originals (in storage). Most sources are
    // 2 MB; every tenth is 6 MB (an original in two parts); two sources share one original.
    const textBudget = (TOTAL_MB * MB) / 2;
    let textBytes = 0;
    let originalBytes = 0;
    let sources = 0;
    const started = Date.now();
    for (let i = 0; textBytes < textBudget; i++) {
      const size = i % 10 === 9 ? 6 * MB : 2 * MB;
      const content = i === 1 ? text(2 * MB, 0) : text(Math.min(size, textBudget - textBytes + 1024), i);
      const sourceId = newId();
      const revisionId = newId();
      const key = revisionStorageKey(sourceId, revisionId);
      const bytes = Buffer.from(content, 'utf8');
      const sha = sha256(bytes);
      await api1!.db.orm.insert(source).values({ id: sourceId, workspaceId: ws, title: `Depot ledger ${i}`, kind: 'upload', createdByActorId: owner });
      await api1!.db.orm.insert(sourceRevision).values({
        id: revisionId, sourceId, revisionNo: 1, contentText: content, contentSha256: sha, byteLength: bytes.byteLength,
        lineCount: content.split('\n').length - 1, storageKey: key, createdByActorId: owner,
      });
      await api1!.db.orm.insert(sourceArrival).values({
        id: newId(), workspaceId: ws, sourceId, revisionId, outcome: 'created', actorId: owner, kind: 'upload', title: `Depot ledger ${i}`,
        contentSha256: sha, byteLength: bytes.byteLength, aiAllowedRequested: true,
      });
      await api1!.ports.storage.put(key, bytes);
      textBytes += bytes.byteLength;
      originalBytes += bytes.byteLength;
      sources++;
    }
    dataBytes = textBytes + originalBytes;
    const seedSeconds = (Date.now() - started) / 1000;

    // Backup.
    gc();
    const backupBaseline = process.memoryUsage().rss;
    const backupSampler = sampleRss();
    const backupStarted = Date.now();
    const startedJob = JobView.parse((await c1.post('/v1/backups', {})).body);
    await api1!.app.get(JobRunner).drain();
    const backupPeak = backupSampler.stop();
    const backupSeconds = (Date.now() - backupStarted) / 1000;
    const backupJob = JobView.parse((await c1.get(`/v1/jobs/${startedJob.id}`)).body);
    assert.equal(backupJob.status, 'succeeded', JSON.stringify(backupJob));
    const backupId = String(backupJob.result!.backupId);
    const listed = BackupView.parse((await c1.get('/v1/backups')).body.find((b: { id: string }) => b.id === backupId));

    // Download, streamed to a file.
    const path = join(work, listed.fileName);
    const response = await fetch(`${api1!.base}/v1/backups/${backupId}/download`);
    assert.equal(response.status, 200);
    await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), createWriteStream(path));
    const fileBytes = statSync(path).size;
    assert.equal(fileBytes, listed.byteLength);
    assert.equal(await fileSha256(path), listed.sha256);

    // Upload in parts to an empty install, then restore.
    const upload = await uploadFile(api2!, c2, path);
    gc();
    const restoreBaseline = process.memoryUsage().rss;
    const restoreSampler = sampleRss();
    const restoreStarted = Date.now();
    const restoreJob = JobView.parse((await c2.post('/v1/restore', { uploadId: upload.id })).body);
    await api2!.app.get(JobRunner).drain();
    const restorePeak = restoreSampler.stop();
    const restoreSeconds = (Date.now() - restoreStarted) / 1000;
    const restored = JobView.parse((await c2.get(`/v1/jobs/${restoreJob.id}`)).body);
    assert.equal(restored.status, 'succeeded', JSON.stringify(restored));
    const result = RestoreJobResult.parse(restored.result);
    assert.equal(result.workspaceId, ws);
    assert.equal(result.restored.sources, sources);

    // Every revision's text and every original, compared without loading them into this process.
    const digest = async (api: TestApi) => (await api.db.pool.query<{ id: string; sha: string; md5: string; key: string }>(
      `SELECT r.id, r.content_sha256 AS sha, md5(r.content_text) AS md5, r.storage_key AS key
       FROM source_revision r JOIN source s ON s.id = r.source_id WHERE s.workspace_id = $1 ORDER BY r.id`, [ws])).rows;
    const before = await digest(api1!);
    const afterRestore = await digest(api2!);
    assert.equal(before.length, sources);
    assert.deepEqual(afterRestore, before);
    for (const row of before) {
      const a = await fileSha256(join(api1!.storageDir, ...row.key.split('/')));
      const b = await fileSha256(join(api2!.storageDir, ...row.key.split('/')));
      assert.equal(b, a, `original ${row.key}`);
      assert.equal(a, row.sha);
    }

    const numbers = {
      event: 'backup.large', sources, textMB: +(textBytes / MB).toFixed(1), originalsMB: +(originalBytes / MB).toFixed(1),
      dataMB: +(dataBytes / MB).toFixed(1), fileMB: +(fileBytes / MB).toFixed(1), originalPartMB: ORIGINAL_PART_BYTES / MB,
      seedSeconds, backupSeconds, restoreSeconds,
      backup: { baselineRssMB: +(backupBaseline / MB).toFixed(1), peakRssMB: +(backupPeak / MB).toFixed(1), growthMB: +((backupPeak - backupBaseline) / MB).toFixed(1) },
      restore: { baselineRssMB: +(restoreBaseline / MB).toFixed(1), peakRssMB: +(restorePeak / MB).toFixed(1), growthMB: +((restorePeak - restoreBaseline) / MB).toFixed(1) },
    };
    console.info(JSON.stringify(numbers));

    // Well below the size of the data: the growth while backing up or restoring is bounded by a few pages, parts and
    // batches (tens of MB), not by the workspace. Checked against the data size once it is large enough to tell.
    const bound = Math.max(160 * MB, dataBytes / 3);
    assert.ok(backupPeak - backupBaseline < bound, `backup grew RSS by ${numbers.backup.growthMB} MB for ${numbers.dataMB} MB of data`);
    assert.ok(restorePeak - restoreBaseline < bound, `restore grew RSS by ${numbers.restore.growthMB} MB for ${numbers.dataMB} MB of data`);
  });

  test('with age encryption on, the scheduled runner and the decryption stay flat in memory too', { timeout: 30 * 60_000 }, async () => {
    assert.ok(dataBytes > 0, 'the first test seeded the workspace');
    const { identity, recipient } = await newAgeKeyPair();
    const dir = join(work, 'encrypted');

    gc();
    const backupBaseline = process.memoryUsage().rss;
    const backupSampler = sampleRss();
    const backupStarted = Date.now();
    const result = await runBackup({
      db: api1!.db, backupService: api1!.app.get(BackupService), target: new LocalDirTarget(dir), keep: 30, encryption: { recipients: [recipient] },
    });
    const backupPeak = backupSampler.stop();
    const backupSeconds = (Date.now() - backupStarted) / 1000;
    assert.equal(result.status, 'succeeded', String(result.error));
    const stored = join(dir, result.objectKey!);
    assert.match(result.objectKey!, /.ndjson.gz.age$/);
    const head = Buffer.alloc(AGE_MAGIC.length);
    const handle = await open(stored, 'r');
    await handle.read(head, 0, head.byteLength, 0);
    await handle.close();
    assert.equal(head.toString('latin1'), AGE_MAGIC);

    gc();
    const decryptBaseline = process.memoryUsage().rss;
    const decryptSampler = sampleRss();
    const decryptStarted = Date.now();
    const plain = join(work, 'decrypted.ndjson.gz');
    const read = await decryptBackupFile(stored, plain, [identity]);
    const decryptPeak = decryptSampler.stop();
    const decryptSeconds = (Date.now() - decryptStarted) / 1000;
    assert.equal(read.byteLength, result.pointer!.byteLength);
    assert.equal(read.sha256, result.pointer!.sha256);
    const checked = await checkBackupFile(plain);
    assert.equal(checked.contentSha256, result.pointer!.contentSha256, 'the decrypted file is the backup the pointer describes');

    const numbers = {
      event: 'backup.large.encrypted', dataMB: +(dataBytes / MB).toFixed(1), fileMB: +(statSync(stored).size / MB).toFixed(1),
      plainFileMB: +(statSync(plain).size / MB).toFixed(1), backupSeconds, decryptSeconds,
      backup: { baselineRssMB: +(backupBaseline / MB).toFixed(1), peakRssMB: +(backupPeak / MB).toFixed(1), growthMB: +((backupPeak - backupBaseline) / MB).toFixed(1) },
      decrypt: { baselineRssMB: +(decryptBaseline / MB).toFixed(1), peakRssMB: +(decryptPeak / MB).toFixed(1), growthMB: +((decryptPeak - decryptBaseline) / MB).toFixed(1) },
    };
    console.info(JSON.stringify(numbers));
    const bound = Math.max(160 * MB, dataBytes / 3);
    assert.ok(backupPeak - backupBaseline < bound, `encrypted backup grew RSS by ${numbers.backup.growthMB} MB for ${numbers.dataMB} MB of data`);
    assert.ok(decryptPeak - decryptBaseline < bound, `decryption grew RSS by ${numbers.decrypt.growthMB} MB for ${numbers.dataMB} MB of data`);
  });
});
