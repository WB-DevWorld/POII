// Helper commands for infra/scripts/restore-drill.sh (#16). Each command does one step and exits non-zero on any
// mismatch. Databases it creates or drops must be named poii_drill_*; the admin connection comes from
// TEST_DATABASE_URL (or DATABASE_URL). Database URLs are printed only for the calling script to capture.
//
//   free-port                                   print a free TCP port on 127.0.0.1
//   create-db <name>                            create an empty database, print its URL
//   drop-db <name>...                           drop databases (missing ones are fine)
//   wait-ready <baseUrl> [seconds]              poll /health/ready until 200
//   seed <baseUrl> <fixturesDir> <stateFile>    load the three public fixtures and a small decision history
//   test-keypair                                print a new age key pair for one drill run, as an identity file (the
//                                               public key on a `# public key:` line, then the private key). A TEST
//                                               key: the script keeps it in memory and never writes it to disk
//   verify <baseUrl> <backupDir> <stateFile> <databaseUrl> [--identity-file <path> | --identity-stdin]
//                                               check latest.json's poii.backup v2 file on its own (size, SHA-256,
//                                               every line against its trailer), send it through the resumable upload
//                                               API, restore it with the restore job, then check counts, spans, readiness.
//                                               An encrypted file (ADR-0015 §8) is first decrypted in a stream with the
//                                               private key given at that moment, from the file or standard input, into
//                                               a temporary file that is removed afterwards; the key is never logged
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';
import pg from 'pg';
import { canonicalJson } from '../common/util.js';
import { ageIdentityFile, newAgeKeyPair } from '../modules/backup/age-stage.js';
import { decryptBackupFile, readIdentityFile, readIdentityStdin } from './age-files.js';
import type { BackupPointer } from './backup-runner.js';

const DRILL_DB = /^poii_drill_[a-z0-9_]{1,40}$/;
const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

function adminUrl(): string {
  const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL (or DATABASE_URL) is required');
  return url;
}

function databaseUrl(name: string): string {
  const url = new URL(adminUrl());
  url.pathname = `/${name}`;
  return url.toString();
}

function assertDrillName(name: string | undefined): string {
  if (!name || !DRILL_DB.test(name)) throw new Error(`Refusing database name ${name ?? '(none)'}: drill databases are named poii_drill_*`);
  return name;
}

async function withAdmin<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl() });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

function check(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(`Drill check failed: ${what}`);
}

/** Equal values; object keys in any order (a job result comes back through jsonb, which orders keys its own way). */
function same(actual: unknown, expected: unknown, what: string): void {
  const a = canonicalJson(actual);
  const e = canonicalJson(expected);
  if (a !== e) throw new Error(`Drill check failed: ${what}: expected ${e}, got ${a}`);
}

async function call<T = any>(base: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
}

async function expect<T = any>(base: string, method: string, path: string, status: number, body?: unknown): Promise<T> {
  const reply = await call<T>(base, method, path, body);
  if (reply.status !== status) throw new Error(`${method} ${path}: expected HTTP ${status}, got ${reply.status}: ${JSON.stringify(reply.body).slice(0, 500)}`);
  return reply.body;
}

function span(text: string, needle: string): { startChar: number; endChar: number } {
  const index = text.indexOf(needle);
  if (index === -1) throw new Error(`Fixture text not found: ${needle}`);
  return { startChar: index, endChar: index + needle.length };
}

export interface DrillState {
  workspaceId: string;
  knownRecordId: string;
  knownSourceId: string;
  knownExcerpt: string;
  supersededRecordId: string;
}

const KNOWN = 'Decision: Lanternfish moves to NATS JetStream for order routing from release two.';

async function seed(base: string, fixturesDir: string, stateFile: string): Promise<void> {
  const read = (name: string) => readFileSync(join(fixturesDir, `${name}.md`), 'utf8');
  const texts = { chain: read('decision-chain'), rate: read('intent-vs-observed'), price: read('price-conflict') };
  const me = await expect(base, 'GET', '/v1/me', 200);
  const paste = (title: string, content: string) => expect(base, 'POST', '/v1/sources', 201, { title, kind: 'paste', content, origin: { fixture: title } });
  const chain = await paste('decision-chain', texts.chain);
  const rate = await paste('intent-vs-observed', texts.rate);
  const price = await paste('price-conflict', texts.price);
  const assistant = await expect(base, 'POST', '/v1/actors', 201, { kind: 'ai_assistant', displayName: 'Chat assistant (pasted)' });
  const ev = (source: { id: string }, text: string, needle: string) => ({ sourceId: source.id, ...span(text, needle), role: 'primary' });
  const create = (body: Record<string, unknown>) => expect(base, 'POST', '/v1/records', 201, body);
  const confirm = (id: string) => expect(base, 'POST', `/v1/records/${id}/confirm`, 200, {});

  const recommendation = await create({
    kind: 'fact', title: 'The assistant recommended RabbitMQ', statementMode: 'pasted', statedRole: 'assistant', statedByActorId: assistant.id,
    evidence: [ev(chain, texts.chain, 'I recommend RabbitMQ.')],
  });
  const question = await create({
    kind: 'question', title: 'Adopt RabbitMQ?', statementMode: 'paraphrased', statedRole: 'assistant', statedByActorId: assistant.id,
    evidence: [ev(chain, texts.chain, 'You should adopt RabbitMQ for Lanternfish.')],
  });
  const bull = await create({
    kind: 'decision', title: 'Lanternfish uses BullMQ', statementMode: 'quoted', statedRole: 'owner', lifecycleStatus: 'decided',
    effectiveAt: '2026-03-04T16:02:00Z', evidence: [ev(chain, texts.chain, 'Decision: Lanternfish uses BullMQ on the existing Redis for release one.')],
  });
  const limit = await create({
    kind: 'requirement', title: 'Partner tokens: 100 requests per minute', statementMode: 'quoted', statedRole: 'owner', lifecycleStatus: 'decided',
    evidence: [ev(rate, texts.rate, 'Each partner token is limited to **100 requests per minute** on the public routing API.')],
  });
  const observed = await create({
    kind: 'fact', title: 'Staging gateway allows 1000 per minute', statementMode: 'quoted', statedRole: 'third_party', lifecycleStatus: 'observed',
    observedAt: '2026-06-02T14:07:00Z', evidence: [ev(rate, texts.rate, 'gateway: rate limit policy loaded: partner_token 1000 req/min, burst 200')],
  });
  const priceDecision = await create({
    kind: 'decision', title: 'Use EUR 12.40 per Type-B widget for Q3', statementMode: 'quoted', statedRole: 'third_party', lifecycleStatus: 'decided',
    evidence: [ev(price, texts.price, 'We use **EUR 12.40** per Type-B widget for the Q3 budget and the first order of 500 units.')],
  });
  for (const r of [recommendation, bull, limit, observed, priceDecision]) await confirm(r.id);
  await expect(base, 'POST', `/v1/records/${question.id}/reject`, 200, { reason: 'Answered by the BullMQ decision' });
  const nats = await expect(base, 'POST', `/v1/records/${bull.id}/supersede`, 201, {
    kind: 'decision', title: 'Lanternfish moves to NATS JetStream from release two', statementMode: 'quoted', statedRole: 'owner',
    lifecycleStatus: 'decided', effectiveAt: '2026-05-19T11:40:00Z', evidence: [ev(chain, texts.chain, KNOWN)],
  });
  const natsConfirmed = await confirm(nats.id);
  same(natsConfirmed.approvals[0].antecedentRecordId, bull.id, 'successor approval names its antecedent');
  const current = await expect<Array<{ record: { id: string } }>>(base, 'GET', '/v1/decisions/current', 200);
  same(current.map(d => d.record.id).sort(), [nats.id, priceDecision.id].sort(), 'current decisions before backup');

  const state: DrillState = { workspaceId: me.workspace.id, knownRecordId: nats.id, knownSourceId: chain.id, knownExcerpt: KNOWN, supersededRecordId: bull.id };
  writeFileSync(stateFile, JSON.stringify(state, null, 2));
  console.info(JSON.stringify({ event: 'drill.seeded', sources: 3, records: 7, workspaceId: state.workspaceId }));
}

export interface CheckedFile {
  byteLength: number;
  sha256: string;
  header: { format: unknown; formatVersion: unknown; workspace: { id: string }; backupId: string };
  /** Rows per table, counted line by line. */
  tables: Record<string, number>;
  originals: number;
  /** SHA-256 of every uncompressed byte before the trailer line. */
  contentSha256: string;
  trailer: { counts: Record<string, number>; sha256: string; lines: number };
}

/**
 * Reads a poii.backup v2 file on its own, without POII's reader: decompresses it line by line, hashes every byte
 * before the trailer, counts rows per table and checks the trailer agrees. Memory stays flat (one line at a time).
 */
export async function checkBackupFile(path: string): Promise<CheckedFile> {
  const fileHash = createHash('sha256');
  const raw = createReadStream(path);
  raw.on('data', chunk => fileHash.update(chunk as Buffer));
  const lines = createInterface({ input: raw.pipe(createGunzip()), crlfDelay: Infinity });
  const content = createHash('sha256');
  const tables: Record<string, number> = {};
  let header: CheckedFile['header'] | null = null;
  let trailer: CheckedFile['trailer'] | null = null;
  let count = 0;
  let originals = 0;
  for await (const line of lines) {
    if (trailer) throw new Error('Drill check failed: data after the trailer');
    const value = JSON.parse(line) as Record<string, any>;
    if (value.trailer) {
      trailer = value.trailer as CheckedFile['trailer'];
      continue;
    }
    content.update(`${line}\n`);
    count++;
    if (!header) header = value as CheckedFile['header'];
    else if (typeof value.t === 'string') tables[value.t] = (tables[value.t] ?? 0) + 1;
    else if (typeof value.o === 'string' && value.part === 0) originals++;
  }
  check(header && trailer, 'the file has a header and a trailer');
  const contentSha256 = content.digest('hex');
  same(trailer.sha256, contentSha256, 'trailer SHA-256 of every line before it');
  same(trailer.lines, count, 'trailer line count');
  for (const [table, n] of Object.entries(trailer.counts)) same(tables[table] ?? 0, n, `rows of ${table} against the trailer`);
  return { byteLength: statSync(path).size, sha256: fileHash.digest('hex'), header, tables, originals, contentSha256, trailer };
}

/** Sends a file through POII's resumable upload API part by part and waits until it is whole; returns the upload id. */
async function upload(base: string, path: string): Promise<string> {
  // Opened first, and measured through the same handle, so the size sent is the size of the file that is read.
  const handle = await open(path, 'r');
  let made: { id: string; chunkCount: number; chunkSize: number };
  try {
    const byteLength = (await handle.stat()).size;
    made = await expect(base, 'POST', '/v1/uploads', 201, { fileName: 'drill.ndjson.gz', mediaType: 'application/gzip', byteLength });
    for (let i = 0; i < made.chunkCount; i++) {
      const start = i * made.chunkSize;
      const part = Buffer.alloc(Math.min(made.chunkSize, byteLength - start));
      await handle.read(part, 0, part.byteLength, start);
      const response = await fetch(`${base}/v1/uploads/${made.id}/parts/${i}`, {
        method: 'PUT', headers: { 'content-type': 'application/octet-stream', accept: 'application/json' }, body: part,
      });
      if (response.status !== 200) throw new Error(`PUT part ${i}: HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
    }
  } finally {
    await handle.close();
  }
  const completed = await expect(base, 'POST', `/v1/uploads/${made.id}/complete`, 202, {});
  const assembled = await waitForJob(base, completed.jobId);
  same(assembled.status, 'succeeded', 'upload assembled');
  return made.id as string;
}

/** Polls a job until it has finished (the drill's API runs the job runner itself). */
async function waitForJob(base: string, id: string, seconds = 900): Promise<any> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const job = await expect(base, 'GET', `/v1/jobs/${id}`, 200);
    if (['succeeded', 'failed', 'cancelled'].includes(job.status)) return job;
    if (Date.now() > deadline) throw new Error(`Job ${id} did not finish within ${seconds}s (status ${job.status})`);
    await new Promise(r => setTimeout(r, 250));
  }
}

/** Where the private key comes from for an encrypted backup: `--identity-file <path>`, `--identity-stdin`, or nowhere. */
export type KeySource = { file: string } | 'stdin' | null;

function keySource(args: string[]): KeySource {
  if (args.length === 0) return null;
  if (args[0] === '--identity-stdin' && args.length === 1) return 'stdin';
  if (args[0] === '--identity-file' && args[1] && args.length === 2) return { file: args[1] };
  throw new Error('verify takes --identity-file <path> or --identity-stdin after its four arguments');
}

/**
 * The plain .ndjson.gz file the pointer names: the file itself, or, when it is encrypted, a temporary copy decrypted
 * in a stream with the key given now, after checking the encrypted bytes against the pointer. `done` removes the copy.
 */
export async function plainFile(pointer: BackupPointer, stored: string, keys: KeySource): Promise<{ path: string; done: () => Promise<void> }> {
  if (!pointer.encryption) return { path: stored, done: async () => undefined };
  same(pointer.encryption.scheme, 'age', 'encryption scheme named by the pointer');
  check(stored.endsWith('.age'), 'an encrypted backup is named ….age');
  if (!keys) {
    throw new Error(`The backup is encrypted with age to ${pointer.encryption.recipients.length} public key(s): give the private key with --identity-file <path> or --identity-stdin`);
  }
  const identities = keys === 'stdin' ? await readIdentityStdin() : await readIdentityFile(keys.file);
  const dir = await mkdtemp(join(tmpdir(), 'poii-drill-plain-'));
  const done = () => rm(dir, { recursive: true, force: true });
  try {
    const path = join(dir, 'backup.ndjson.gz');
    const encrypted = await decryptBackupFile(stored, path, identities);
    same(encrypted.byteLength, pointer.byteLength, 'encrypted file byte length');
    same(encrypted.sha256, pointer.sha256, 'encrypted file SHA-256');
    console.info(JSON.stringify({ event: 'drill.decrypted', objectKey: pointer.objectKey, recipients: pointer.encryption.recipients.length }));
    return { path, done };
  } catch (error) {
    await done();
    throw error;
  }
}

async function verify(base: string, backupDir: string, stateFile: string, url: string, keys: KeySource = null): Promise<void> {
  const state = JSON.parse(readFileSync(stateFile, 'utf8')) as DrillState;
  const pointer = JSON.parse(readFileSync(join(backupDir, 'latest.json'), 'utf8')) as BackupPointer;
  same([pointer.format, pointer.formatVersion], ['poii.backup-pointer', 2], 'pointer format');
  same([pointer.backupFormat, pointer.backupFormatVersion], ['poii.backup', 2], 'backup format named by the pointer');
  same(pointer.workspaceId, state.workspaceId, 'backed-up workspace');
  const plain = await plainFile(pointer, join(backupDir, pointer.objectKey), keys);
  try {
    await verifyPlain(base, plain.path, state, pointer, url);
  } finally {
    await plain.done();
  }
}

async function verifyPlain(base: string, path: string, state: DrillState, pointer: BackupPointer, url: string): Promise<void> {
  const file = await checkBackupFile(path);
  if (!pointer.encryption) {
    same(file.byteLength, pointer.byteLength, 'file byte length');
    same(file.sha256, pointer.sha256, 'file SHA-256');
  }
  same([file.header.format, file.header.formatVersion, file.header.workspace.id], ['poii.backup', 2, pointer.workspaceId], 'file header');
  same(file.contentSha256, pointer.contentSha256, 'content SHA-256 (export_run.content_sha256)');
  same(file.tables, Object.fromEntries(Object.entries(pointer.tables).filter(([, n]) => n > 0)), 'rows per table against the pointer');
  same(file.originals, pointer.originals.count, 'originals against the pointer');

  const uploadId = await upload(base, path);
  const started = await expect(base, 'POST', '/v1/restore', 202, { uploadId });
  const job = await waitForJob(base, started.id);
  same(job.status, 'succeeded', `restore job (${JSON.stringify(job.error)})`);
  const restored = job.result;
  same(restored.workspaceId, pointer.workspaceId, 'restored workspace id');
  same(restored.formatVersion, 2, 'restored format');
  same(restored.backupSha256, pointer.contentSha256, 'restored backup SHA-256');
  same(restored.restored, pointer.counts, 'restore counts against the manifest');

  // Counted independently in the restored database.
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  let counted: Record<string, number>;
  try {
    const ws = pointer.workspaceId;
    const n = async (sql: string) => Number((await db.query<{ n: string }>(sql, [ws])).rows[0]!.n);
    counted = {
      sources: await n('SELECT count(*) AS n FROM source WHERE workspace_id = $1'),
      revisions: await n('SELECT count(*) AS n FROM source_revision r JOIN source s ON s.id = r.source_id WHERE s.workspace_id = $1'),
      records: await n('SELECT count(*) AS n FROM record WHERE workspace_id = $1'),
      approvals: await n('SELECT count(*) AS n FROM approval a JOIN record r ON r.id = a.record_id WHERE r.workspace_id = $1'),
      evidence: await n('SELECT count(*) AS n FROM record_evidence e JOIN record r ON r.id = e.record_id WHERE r.workspace_id = $1'),
      versions: await n('SELECT count(*) AS n FROM record_version v JOIN record r ON r.id = v.record_id WHERE r.workspace_id = $1'),
      actors: await n('SELECT count(*) AS n FROM actor WHERE workspace_id = $1'),
      tombstones: await n('SELECT count(*) AS n FROM source_tombstone WHERE workspace_id = $1'),
      // The restore itself appends one workspace.restored event.
      auditEvents: await n(`SELECT count(*) AS n FROM audit_event WHERE workspace_id = $1 AND action <> 'workspace.restored'`),
      // ADR-0015 §6: present in the manifest only when the backup carried arrivals.
      ...('sourceArrivals' in pointer.counts
        ? { sourceArrivals: await n('SELECT count(*) AS n FROM source_arrival WHERE workspace_id = $1') }
        : {}),
    };
    same(await n('SELECT count(*) AS n FROM workspace WHERE id <> $1'), 0, 'no other workspace remains');
  } finally {
    await db.end();
  }
  same(counted, pointer.counts, 'database row counts against the manifest');

  const record = await expect(base, 'GET', `/v1/records/${state.knownRecordId}`, 200);
  const evidence = record.evidence[0];
  check(evidence && evidence.available && evidence.sourceId === state.knownSourceId, 'known record cites its source');
  const revision = await expect(base, 'GET', `/v1/sources/${evidence.sourceId}/revisions/${evidence.locator.revisionId}`, 200);
  const excerpt = (revision.contentText as string).slice(evidence.locator.startChar, evidence.locator.endChar);
  same(excerpt, state.knownExcerpt, 'known record resolves to its exact span');
  same(sha256(excerpt), evidence.locator.excerptSha256, 'span hash');
  same(record.approvals.length, 1, 'known record keeps its approval');
  same(record.approvals[0].antecedentRecordId, state.supersededRecordId, 'approval keeps its antecedent');
  const current = await expect<Array<{ record: { id: string } }>>(base, 'GET', '/v1/decisions/current', 200);
  check(current.some(d => d.record.id === state.knownRecordId), 'known decision is current after restore');
  check(!current.some(d => d.record.id === state.supersededRecordId), 'superseded decision is not current after restore');

  const ready = await call(base, 'GET', '/health/ready');
  same([ready.status, ready.body?.status], [200, 'ready'], '/health/ready on the restored install');
  console.info(JSON.stringify({ event: 'drill.verified', objectKey: pointer.objectKey, byteLength: pointer.byteLength, counts: pointer.counts }));
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))));
    });
  });
}

async function waitReady(base: string, seconds: number): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    try {
      if ((await fetch(`${base}/health/ready`)).status === 200) return;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) throw new Error(`${base}/health/ready did not answer 200 within ${seconds}s`);
    await new Promise(r => setTimeout(r, 250));
  }
}

async function run(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  switch (command) {
    case 'free-port':
      console.info(await freePort());
      return;
    case 'create-db': {
      const name = assertDrillName(rest[0]);
      await withAdmin(c => c.query(`CREATE DATABASE ${name}`));
      console.info(databaseUrl(name));
      return;
    }
    case 'drop-db':
      for (const raw of rest) {
        const name = assertDrillName(raw);
        await withAdmin(c => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
      }
      return;
    case 'wait-ready':
      await waitReady(rest[0]!, Number(rest[1] ?? 60));
      return;
    case 'seed':
      await seed(rest[0]!, rest[1]!, rest[2]!);
      return;
    case 'verify':
      await verify(rest[0]!, rest[1]!, rest[2]!, rest[3]!, keySource(rest.slice(4)));
      return;
    case 'test-keypair': {
      const { identity, recipient } = await newAgeKeyPair();
      process.stdout.write(ageIdentityFile(identity, recipient, 'POII restore drill: TEST key pair for this run only. Never use it for real backups.'));
      return;
    }
    default:
      throw new Error(`Unknown drill command: ${command ?? '(none)'}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await run(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
