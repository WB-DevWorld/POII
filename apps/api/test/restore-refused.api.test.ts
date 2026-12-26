// Restore checks a backup, says plainly when it cannot take it, and leaves the install as it was; the good backup then goes
// into the same install. v2 files, v1 documents and the restore drill. Beside the cases of backup-v2.api.test.ts. Real HTTP
// and jobs on fresh, migrated databases; nothing is mocked; invented data.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { after, before, describe, test } from 'node:test';
import { main as backupMain } from '../src/backup-cli.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { LATEST_POINTER, type BackupPointer } from '../src/ops/backup-runner.js';
import { download, lines, makeBackup, runJob, sha256, uploadFile } from './backup-helpers.js';
import { client, createFreshDatabase, fixture, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const run = promisify(execFile);
const apiDir = fileURLToPath(new URL('..', import.meta.url));
const QUOTE = 'You should adopt RabbitMQ for Lanternfish.';

interface Install { url: string; api: TestApi; c: Client }

describe('a broken or wrong backup is refused and leaves nothing behind (integration, fresh databases)', { skip: skipIntegration }, () => {
  const dbs: Array<{ drop: () => Promise<void> }> = [];
  const apis: TestApi[] = [];
  let work: string;
  let first: Install;
  let good: Buffer<ArrayBuffer>;
  let v1: Record<string, any>;

  async function install(): Promise<Install> {
    const db = await createFreshDatabase();
    dbs.push(db);
    const api = await startApi(db.url);
    apis.push(api);
    return { url: db.url, api, c: client(api.base) };
  }

  /** A workspace with one source, and a confirmed record that quotes it. */
  async function filled(tag: string): Promise<Install> {
    const made = await install();
    const text = fixture('decision-chain', tag);
    const source = await made.c.post('/v1/sources', { title: `Queue discussion ${tag}`, kind: 'paste', content: text });
    assert.equal(source.status, 201, JSON.stringify(source.body));
    const record = await made.c.post('/v1/records', {
      kind: 'question', title: 'Adopt RabbitMQ?', statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: source.body.id, ...span(text, QUOTE) }],
    });
    assert.equal(record.status, 201, JSON.stringify(record.body));
    assert.equal((await made.c.post(`/v1/records/${record.body.id}/confirm`, {})).status, 200);
    return made;
  }

  before(async () => {
    work = mkdtempSync(join(tmpdir(), 'poii-restore-refused-'));
    first = await filled('restore-refused');
    good = (await download(first.api, (await makeBackup(first.api, first.c)).backupId)).bytes;
    v1 = (await first.c.post('/v1/backup', {})).body;
  });

  after(async () => {
    for (const api of apis) await api.close();
    for (const db of dbs) await db.drop();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  /** The same empty install as before: its own workspace, no rows of a backup, no stored original. */
  async function assertUntouched(target: Install, workspaceId: string, what: string) {
    const count = async (table: string) => (await target.api.db.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n;
    const workspaces = (await target.api.db.pool.query<{ id: string }>('SELECT id FROM workspace')).rows.map(r => r.id);
    assert.deepEqual(workspaces, [workspaceId], `${what}: the install keeps its own workspace and gets no other`);
    for (const table of ['source', 'source_revision', 'source_passage', 'record', 'record_evidence', 'approval']) assert.equal(await count(table), 0, `${what}: no row in ${table}`);
    const originals = readdirSync(target.api.storageDir, { recursive: true, withFileTypes: true })
      .filter(e => e.isFile() && e.parentPath.startsWith(join(target.api.storageDir, 'sources')));
    assert.deepEqual(originals, [], `${what}: no original stays in storage`);
  }

  async function restore(target: Install, bytes: Buffer<ArrayBuffer>) {
    const upload = await uploadFile(target.api, target.c, bytes);
    const started = await target.c.post('/v1/restore', { uploadId: upload.id });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    return runJob(target.api, target.c, started.body.id);
  }

  /** The file with its rows changed and its trailer made right again, so that only the rows themselves are wrong. */
  function rewritten(change: (rows: Array<Record<string, any>>) => Array<Record<string, any>>): Buffer<ArrayBuffer> {
    const all = lines(good);
    const trailer = all.pop()!.trailer as { counts: Record<string, number>; lines: number; sha256: string };
    const rows = change(all);
    const content = rows.map(r => `${JSON.stringify(r)}\n`).join('');
    for (const table of Object.keys(trailer.counts)) trailer.counts[table] = rows.filter(r => r.t === table).length;
    return gzipSync(`${content}${JSON.stringify({ trailer: { ...trailer, lines: rows.length, sha256: sha256(content) } })}\n`);
  }

  test('a v2 file cut anywhere, damaged, or whose rows do not fit together fails once, in plain words; then the good one goes in', async () => {
    const target = await install();
    const own = (await target.c.get('/v1/me')).body.workspace.id as string;
    const plain = gunzipSync(good);
    const flipped = Buffer.from(good);
    flipped[Math.floor(flipped.byteLength / 2)]! ^= 0xff;
    const cases: Array<{ name: string; bytes: Buffer<ArrayBuffer>; code: RegExp }> = [
      ...[0.05, 0.35, 0.65, 0.95].map(part => ({
        name: `compressed file cut at ${part * 100}%`, bytes: good.subarray(0, Math.floor(good.byteLength * part)), code: /^truncated$/,
      })),
      ...[0.35, 0.65, 0.95].map(part => ({
        name: `lines cut at ${part * 100}% and compressed again`, bytes: gzipSync(plain.subarray(0, Math.floor(plain.byteLength * part))), code: /^(truncated|damaged)$/,
      })),
      { name: 'without its last byte', bytes: good.subarray(0, good.byteLength - 1), code: /^truncated$/ },
      { name: 'one byte changed', bytes: flipped, code: /^(damaged|truncated|hash_mismatch)$/ },
      { name: 'more bytes after the end', bytes: Buffer.concat([good, Buffer.from('more')]), code: /^damaged$/ },
      { name: 'the records missing, the trailer right', bytes: rewritten(rows => rows.filter(r => r.t !== 'record')), code: /^damaged$/ },
      { name: 'an approval there twice, the trailer right', bytes: rewritten(rows => rows.flatMap(r => (r.t === 'approval' ? [r, r] : [r]))), code: /^damaged$/ },
    ];
    for (const { name, bytes, code } of cases) {
      const job = await restore(target, bytes);
      assert.equal(job.status, 'failed', `${name}: ${JSON.stringify(job)}`);
      assert.match(String(job.error?.code), code, `${name}: ${job.error?.message}`);
      assert.equal(job.attempts, 1, `${name}: not tried again`);
      assert.equal(job.result, null, `${name}: no result that could be read as success`);
      assert.doesNotMatch(String(job.error?.message), /Drizzle|unexpected|RabbitMQ/, `${name}: said in plain words, without the backup's text`);
      await assertUntouched(target, own, name);
    }
    const job = await restore(target, good);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    assert.equal((await target.c.get('/v1/sources')).body.length, 1);
  });

  test('a v1 document cut, or whose text or original changed, is refused; then the good one goes in', async () => {
    const target = await install();
    const own = (await target.c.get('/v1/me')).body.workspace.id as string;
    const changed = (change: (doc: Record<string, any>) => void) => {
      const doc = structuredClone(v1);
      change(doc);
      return doc;
    };
    const cases: Array<[string, Record<string, any>]> = [
      ['a word of the text changed', changed(d => { d.revisions[0].contentText = d.revisions[0].contentText.replace('RabbitMQ', 'NATS'); })],
      ['the original changed', changed(d => { d.revisions[0].originalBase64 = Buffer.from('another file').toString('base64'); })],
      ['the original cut', changed(d => { d.revisions[0].originalBase64 = d.revisions[0].originalBase64.slice(0, 40); })],
    ];
    for (const [name, doc] of cases) {
      const reply = await target.c.post('/v1/restore', { backup: doc });
      assert.equal(reply.status, 400, `${name}: ${JSON.stringify(reply.body).slice(0, 300)}`);
      assert.equal(reply.body.error, 'invalid_backup', name);
      await assertUntouched(target, own, name);
      const job = await restore(target, Buffer.from(JSON.stringify(doc)));
      assert.equal(job.status, 'failed', `${name}, from an upload`);
      assert.equal(job.error?.code, 'invalid_backup', name);
      assert.equal(job.attempts, 1, `${name}: not tried again`);
      await assertUntouched(target, own, `${name}, from an upload`);
    }
    const whole = Buffer.from(JSON.stringify(v1));
    const cut = await restore(target, whole.subarray(0, Math.floor(whole.byteLength / 2)));
    assert.deepEqual([cut.status, cut.error?.code], ['failed', 'not_a_backup']);
    await assertUntouched(target, own, 'a v1 document cut in half');
    const reply = await target.c.post('/v1/restore', { backup: v1 });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
  });

  test("the restore drill fails, and restores nothing, with a broken backup and with another workspace's good one", async () => {
    const other = await filled('another-workspace');
    const target = await install();
    // The drill talks to a running API, which runs its own jobs (main.ts starts the runner).
    target.api.app.get(JobRunner).start();
    const own = (await target.c.get('/v1/me')).body.workspace.id as string;
    const takeBackup = async (from: Install, dir: string) => {
      const made = await backupMain({
        DATABASE_URL: from.url, POII_STORAGE_LOCAL_DIR: from.api.storageDir, POII_BACKUP_TARGET: 'local', POII_BACKUP_LOCAL_DIR: join(work, dir),
      }, () => undefined);
      assert.equal(made.status, 'succeeded', made.error ?? '');
      return JSON.parse(readFileSync(join(work, dir, LATEST_POINTER), 'utf8')) as BackupPointer;
    };
    const meant = await takeBackup(first, 'meant');
    const wrong = await takeBackup(other, 'wrong');
    const drill = (dir: string) => run(process.execPath, ['--import', 'tsx', 'src/ops/drill.ts', 'verify', target.api.base, join(work, dir), '-', target.url], { cwd: apiDir });
    const meantFile = readFileSync(join(work, 'meant', meant.objectKey));
    const cases: Array<[string, Buffer]> = [
      ['cut', meantFile.subarray(0, Math.floor(meantFile.byteLength / 2))],
      ['swapped', readFileSync(join(work, 'wrong', wrong.objectKey))],
    ];
    for (const [dir, bytes] of cases) {
      mkdirSync(join(work, dir));
      writeFileSync(join(work, dir, LATEST_POINTER), JSON.stringify(meant));
      writeFileSync(join(work, dir, meant.objectKey), bytes);
      await assert.rejects(drill(dir), (error: { code?: number; stdout?: string }) => {
        assert.notEqual(error.code, 0, `${dir}: the drill ends with an error`);
        assert.doesNotMatch(error.stdout ?? '', /drill\.verified/, `${dir}: it never says the backup is good`);
        return true;
      });
      await assertUntouched(target, own, `the drill with a ${dir} backup`);
    }
    // The same command with the backup that was meant passes, so the two failures above are about the backups.
    assert.match((await drill('meant')).stdout, /"event":"drill\.verified"/);
  });
});
