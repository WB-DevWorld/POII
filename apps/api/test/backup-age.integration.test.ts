// age-encrypted backups (ADR-0015 §8) against real PostgreSQL (fresh databases, dropped afterwards): the backup runner
// with POII_BACKUP_AGE_RECIPIENTS writes `….ndjson.gz.age` objects to a local directory and to an S3-compatible bucket
// (MOCKED: a local HTTP server standing in for the bucket, no real provider is contacted), latest.json names the
// public keys, retention handles the new suffix, the restore drill decrypts with a key pair made by the test and
// restores into an empty install, and the API refuses an encrypted file because it never holds the private key.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { JobView, RestoreJobResult } from '@poii/contracts';
import { main as backupMain } from '../src/backup-cli.js';
import { exportRun, opsBackupRun } from '../src/db/schema/index.js';
import { ageIdentityFile, newAgeKeyPair } from '../src/modules/backup/age-stage.js';
import { AGE_MAGIC, BackupFormatError } from '../src/modules/backup/stream-format.js';
import { decryptBackupFile } from '../src/ops/age-files.js';
import { backupObjectName, LATEST_POINTER, type BackupPointer } from '../src/ops/backup-runner.js';
import { checkBackupFile, plainFile } from '../src/ops/drill.js';
import { runJob, uploadFile } from './backup-helpers.js';
import { client, createFreshDatabase, fixture, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

/** A bucket on a local HTTP server: PutObject, GetObject, DeleteObject and ListObjectsV2, path-style, auth not checked. */
async function fakeBucket(): Promise<{ endpoint: string; objects: Map<string, { body: Buffer; type: string }>; requests: string[]; close: () => Promise<void> }> {
  const objects = new Map<string, { body: Buffer; type: string }>();
  const requests: string[] = [];
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://bucket');
    const [, bucket, ...rest] = url.pathname.split('/').map(decodeURIComponent);
    const key = rest.join('/');
    requests.push(`${request.method} ${key || `?${url.searchParams.toString()}`}`);
    if (bucket !== 'backups' || !request.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')) return void response.writeHead(403).end();
    const pieces: Buffer[] = [];
    request.on('data', piece => pieces.push(piece as Buffer));
    request.on('end', () => {
      if (request.method === 'PUT') {
        objects.set(key, { body: Buffer.concat(pieces), type: String(request.headers['content-type']) });
        return void response.writeHead(200).end();
      }
      if (request.method === 'DELETE') {
        objects.delete(key);
        return void response.writeHead(204).end();
      }
      if (request.method === 'GET' && key) {
        const object = objects.get(key);
        return void (object ? response.writeHead(200).end(object.body) : response.writeHead(404).end());
      }
      const prefix = url.searchParams.get('prefix') ?? '';
      const contents = [...objects.entries()].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, o]) => `<Contents><Key>${k}</Key><Size>${o.body.byteLength}</Size><LastModified>2026-12-02T00:00:00.000Z</LastModified></Contents>`);
      response.writeHead(200, { 'content-type': 'application/xml' })
        .end(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>${contents.join('')}</ListBucketResult>`);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { endpoint: `http://127.0.0.1:${port}`, objects, requests, close: () => new Promise(resolve => server.close(() => resolve())) };
}

describe('age-encrypted backups from the runner (integration, fresh databases)', { skip: skipIntegration }, () => {
  let db1: { url: string; drop: () => Promise<void> } | undefined;
  let db2: { url: string; drop: () => Promise<void> } | undefined;
  let api1: TestApi | undefined;
  let api2: TestApi | undefined;
  let c1: Client;
  let c2: Client;
  let work: string;
  let backupDir: string;
  let keyFile: string;
  let owner: { identity: string; recipient: string };
  let other: { identity: string; recipient: string };
  const quiet = () => undefined;
  const local = (keep = '30') => ({
    DATABASE_URL: db1!.url, POII_STORAGE_LOCAL_DIR: api1!.storageDir, POII_BACKUP_TARGET: 'local', POII_BACKUP_LOCAL_DIR: backupDir,
    POII_BACKUP_KEEP: keep, POII_BACKUP_AGE_RECIPIENTS: `${owner.recipient}, ${other.recipient}`,
  });

  before(async () => {
    owner = await newAgeKeyPair();
    other = await newAgeKeyPair();
    db1 = await createFreshDatabase();
    db2 = await createFreshDatabase();
    api1 = await startApi(db1.url);
    api2 = await startApi(db2.url);
    c1 = client(api1.base);
    c2 = client(api2.base);
    work = mkdtempSync(join(tmpdir(), 'poii-age-int-'));
    backupDir = join(work, 'backups');
    // The drill's key file, as the owner would point at theirs. Made by this test; removed with `work`.
    keyFile = join(work, 'drill-key.txt');
    writeFileSync(keyFile, ageIdentityFile(owner.identity, owner.recipient, 'TEST key made by this test'), { mode: 0o600 });
    const source = await c1.post('/v1/sources', { title: 'decision-chain', kind: 'paste', content: fixture('decision-chain', 'age') });
    assert.equal(source.status, 201);
  });

  after(async () => {
    await api1?.close();
    await api2?.close();
    await db1?.drop();
    await db2?.drop();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  test('to a local directory: a .ndjson.gz.age file, a pointer naming the public keys, and the run recorded', async () => {
    const events: Array<Record<string, unknown>> = [];
    const result = await backupMain(local(), event => events.push(event));
    assert.equal(result.status, 'succeeded', String(result.error));
    assert.match(result.objectKey!, /^poii-backup-[0-9a-f-]{36}-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.ndjson\.gz\.age$/);
    assert.deepEqual(readdirSync(backupDir).sort(), [LATEST_POINTER, result.objectKey].sort());
    assert.deepEqual(events[0]!.encryption, { scheme: 'age', recipients: 2 });
    assert.equal(events[1]!.encrypted, true);
    assert.ok(!JSON.stringify(events).includes('AGE-SECRET-KEY'), 'no private key is anywhere near the runner');

    const bytes = readFileSync(join(backupDir, result.objectKey!));
    assert.equal(bytes.subarray(0, AGE_MAGIC.length).toString('latin1'), AGE_MAGIC, 'an age file, not gzip');
    assert.equal(bytes.indexOf('decision-chain'), -1, 'nothing readable in it');
    const pointer = JSON.parse(readFileSync(join(backupDir, LATEST_POINTER), 'utf8')) as BackupPointer;
    assert.equal(pointer.objectKey, result.objectKey);
    assert.deepEqual(pointer.encryption, { scheme: 'age', format: 'age-encryption.org/v1', recipients: [owner.recipient, other.recipient] });
    assert.equal(pointer.byteLength, bytes.byteLength, 'the size of the file as stored');
    assert.equal(pointer.sha256, createHash('sha256').update(bytes).digest('hex'), 'the hash of the file as stored');

    const row = (await api1!.db.orm.select().from(opsBackupRun)).find(r => r.id === result.runId)!;
    assert.equal(row.objectKey, result.objectKey);
    assert.equal(row.sha256, pointer.sha256);
    const run = (await api1!.db.orm.select().from(exportRun)).find(r => r.contentSha256 === pointer.contentSha256)!;
    assert.deepEqual((run.manifest as { destination: unknown }).destination, {
      target: 'local', objectKey: result.objectKey, backupRunId: result.runId, encryption: pointer.encryption,
    });
  });

  test('the drill decrypts it with the private key given now, checks it and restores it into an empty install', async () => {
    const pointer = JSON.parse(readFileSync(join(backupDir, LATEST_POINTER), 'utf8')) as BackupPointer;
    const stored = join(backupDir, pointer.objectKey);
    await assert.rejects(plainFile(pointer, stored, null), /give the private key with --identity-file <path> or --identity-stdin/);

    const wrongKey = join(work, 'wrong-key.txt');
    const stranger = await newAgeKeyPair();
    writeFileSync(wrongKey, ageIdentityFile(stranger.identity, stranger.recipient, 'TEST'), { mode: 0o600 });
    await assert.rejects(plainFile(pointer, stored, { file: wrongKey }), (error: unknown) => error instanceof BackupFormatError && error.code === 'wrong_identity');

    const plain = await plainFile(pointer, stored, { file: keyFile });
    let tempDir: string;
    try {
      tempDir = join(plain.path, '..');
      assert.notEqual(plain.path, stored);
      const checked = await checkBackupFile(plain.path);
      assert.equal(checked.contentSha256, pointer.contentSha256);
      assert.deepEqual(checked.tables, Object.fromEntries(Object.entries(pointer.tables).filter(([, n]) => n > 0)));

      const upload = await uploadFile(api2!, c2, plain.path);
      const started = await c2.post('/v1/restore', { uploadId: upload.id });
      assert.equal(started.status, 202, JSON.stringify(started.body));
      const job = await runJob(api2!, c2, JobView.parse(started.body).id);
      assert.equal(job.status, 'succeeded', JSON.stringify(job));
      const restored = RestoreJobResult.parse(job.result);
      assert.deepEqual(restored.restored, pointer.counts);
      assert.equal(restored.backupSha256, pointer.contentSha256);
      assert.equal(restored.workspaceId, pointer.workspaceId);
    } finally {
      await plain.done();
    }
    assert.equal(existsSync(tempDir), false, 'the decrypted copy is removed');
  });

  test('POII refuses an encrypted file: it never holds the key, and says to decrypt it first', async () => {
    const pointer = JSON.parse(readFileSync(join(backupDir, LATEST_POINTER), 'utf8')) as BackupPointer;
    // Named like a plain backup on purpose: the content decides, not the name.
    const upload = await uploadFile(api1!, c1, join(backupDir, pointer.objectKey), 'renamed.ndjson.gz');
    const started = await c1.post('/v1/restore', { uploadId: upload.id });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const job = await runJob(api1!, c1, JobView.parse(started.body).id);
    assert.equal(job.status, 'failed');
    assert.equal(job.error?.code, 'encrypted');
    assert.match(job.error!.message, /decrypt the file on your own computer first/);
  });

  test('retention prunes plain and encrypted files as one series and keeps the newest', async () => {
    const ws = pointerOf(backupDir).workspaceId;
    const old = [
      backupObjectName(ws, new Date('2026-01-01T00:00:00Z')).replace(/\.ndjson\.gz$/, '.json'),
      backupObjectName(ws, new Date('2026-01-02T00:00:00Z')),
      backupObjectName(ws, new Date('2026-01-03T00:00:00Z'), true),
    ];
    for (const name of old) writeFileSync(join(backupDir, name), 'old');
    const previous = readdirSync(backupDir).filter(n => n.endsWith('.age') && !old.includes(n));
    const result = await backupMain(local('2'), quiet);
    assert.equal(result.status, 'succeeded', String(result.error));
    assert.deepEqual(result.deleted, old, 'the three oldest, oldest first, whatever their suffix');
    assert.deepEqual(readdirSync(backupDir).sort(), [LATEST_POINTER, ...previous, result.objectKey!].sort());
  });

  test('to an S3-compatible bucket (MOCKED, a local HTTP server): the object is .age, sent as octet-stream; retention works there too', async () => {
    const bucket = await fakeBucket();
    try {
      const ws = pointerOf(backupDir).workspaceId;
      const oldest = `poii/${backupObjectName(ws, new Date('2026-02-01T00:00:00Z'), true)}`;
      const older = `poii/${backupObjectName(ws, new Date('2026-02-02T00:00:00Z'))}`;
      bucket.objects.set(oldest, { body: Buffer.from('x'), type: 'application/octet-stream' });
      bucket.objects.set(older, { body: Buffer.from('x'), type: 'application/gzip' });
      bucket.objects.set('poii/notes.txt', { body: Buffer.from('not a backup'), type: 'text/plain' });
      const env = {
        DATABASE_URL: db1!.url, POII_STORAGE_LOCAL_DIR: api1!.storageDir, POII_BACKUP_TARGET: 's3', POII_BACKUP_KEEP: '1',
        POII_BACKUP_S3_ENDPOINT: bucket.endpoint, POII_BACKUP_S3_BUCKET: 'backups', POII_BACKUP_S3_ACCESS_KEY: 'TESTKEY',
        POII_BACKUP_S3_SECRET_KEY: 'test-secret-not-real', POII_BACKUP_S3_REGION: 'eu-central-003',
      };
      // Without a public key, nothing is sent to a bucket at all.
      await assert.rejects(backupMain(env, quiet), /POII_BACKUP_AGE_RECIPIENTS is required when POII_BACKUP_TARGET=s3/);
      assert.deepEqual(bucket.requests, []);

      const result = await backupMain({ ...env, POII_BACKUP_AGE_RECIPIENTS: owner.recipient }, quiet);
      assert.equal(result.status, 'succeeded', String(result.error));
      const key = `poii/${result.objectKey}`;
      assert.match(key, /\.ndjson\.gz\.age$/);
      const object = bucket.objects.get(key)!;
      assert.equal(object.type, 'application/octet-stream');
      assert.equal(object.body.subarray(0, AGE_MAGIC.length).toString('latin1'), AGE_MAGIC);
      const pointer = JSON.parse(bucket.objects.get('poii/latest.json')!.body.toString('utf8')) as BackupPointer;
      assert.deepEqual(pointer.encryption?.recipients, [owner.recipient]);
      assert.equal(pointer.sha256, createHash('sha256').update(object.body).digest('hex'));
      assert.deepEqual(result.deleted, [oldest.slice(5), older.slice(5)]);
      assert.deepEqual([...bucket.objects.keys()].sort(), [key, 'poii/latest.json', 'poii/notes.txt'].sort());

      // What the owner downloads from the bucket opens with their key and holds the backup the pointer describes.
      const downloaded = join(work, 'downloaded.ndjson.gz.age');
      writeFileSync(downloaded, object.body);
      const out = join(work, 'downloaded.ndjson.gz');
      const read = await decryptBackupFile(downloaded, out, [owner.identity]);
      assert.equal(read.sha256, pointer.sha256);
      assert.equal((await checkBackupFile(out)).contentSha256, pointer.contentSha256);
    } finally {
      await bucket.close();
    }
  });

  test('a private key in the settings stops the runner before it reads anything, and is never echoed', async () => {
    for (const value of [owner.identity, `${owner.recipient}\n${owner.identity}`]) {
      await assert.rejects(backupMain({ ...local(), POII_BACKUP_AGE_RECIPIENTS: value }, quiet), (error: Error) => {
        assert.match(error.message, /POII_BACKUP_AGE_RECIPIENTS holds an age private key/);
        assert.ok(!error.message.includes(owner.identity));
        return true;
      });
    }
  });
});

function pointerOf(dir: string): BackupPointer {
  return JSON.parse(readFileSync(join(dir, LATEST_POINTER), 'utf8')) as BackupPointer;
}
