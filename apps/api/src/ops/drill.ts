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
//                                               a temporary file that is removed afterwards; the key is never logged.
//                                               <stateFile> `-`: a workspace the seed did not make (the drill at size);
//                                               the fixture checks are skipped. Prints a `drill.step` line per step with
//                                               its seconds. POII_DRILL_JOB_SECONDS: how long a job may take (default 900)
//   compare <srcDbUrl> <dstDbUrl> <dstBaseUrl> <srcStorageDir> <dstStorageDir>
//                                               the drill at size (backup-and-restore-drill.md §9): the restored install
//                                               against the one backed up, row by row in digests (never-send flags,
//                                               texts, storage keys), every original byte for byte, the derived search
//                                               index rebuilt, never-send reads and searches through the API
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';
import { AI_CONTEXT_HEADER } from '@poii/contracts';
import pg from 'pg';
import { canonicalJson } from '../common/util.js';
import { ageIdentityFile, newAgeKeyPair } from '../modules/backup/age-stage.js';
import { decryptBackupFile, readIdentityFile, readIdentityStdin } from './age-files.js';
import type { BackupPointer } from './backup-runner.js';
import { ownCodeName } from './synthetic-text.js';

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

async function call<T = any>(base: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
}

async function expect<T = any>(base: string, method: string, path: string, status: number, body?: unknown, headers?: Record<string, string>): Promise<T> {
  const reply = await call<T>(base, method, path, body, headers);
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

/** Seconds since `since`, to one decimal, for the `drill.step` lines. */
const seconds = (since: number) => Math.round((Date.now() - since) / 100) / 10;
const stepLog = (step: string, since: number, extra: Record<string, unknown> = {}) =>
  console.info(JSON.stringify({ event: 'drill.step', step, seconds: seconds(since), ...extra }));

/** How long the drill waits for one job: POII_DRILL_JOB_SECONDS, default 900 (a restore at real size takes longer). */
function jobSeconds(): number {
  const raw = process.env.POII_DRILL_JOB_SECONDS;
  const n = raw ? Number(raw) : 900;
  if (!Number.isFinite(n) || n <= 0) throw new Error('POII_DRILL_JOB_SECONDS takes a number of seconds above 0');
  return n;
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
  const sent = Date.now();
  const completed = await expect(base, 'POST', `/v1/uploads/${made.id}/complete`, 202, {});
  const assembled = await waitForJob(base, completed.jobId);
  same(assembled.status, 'succeeded', 'upload assembled');
  stepLog('upload assembled and checked', sent);
  return made.id as string;
}

/**
 * Polls a job until it has finished (the drill's API runs the job runner itself). Each new kind of progress message
 * (its words before any number) is printed as a `drill.job` line with the seconds since the poll began.
 */
async function waitForJob(base: string, id: string, limit = jobSeconds()): Promise<any> {
  const started = Date.now();
  const deadline = started + limit * 1000;
  let phase = '';
  let misses = 0;
  for (;;) {
    // A restore at size runs for many minutes; one poll that fails on a busy machine does not end the drill.
    let job: any;
    try {
      job = await expect(base, 'GET', `/v1/jobs/${id}`, 200);
      misses = 0;
    } catch (error) {
      if (++misses > 5) throw error;
      console.info(JSON.stringify({ event: 'drill.poll_retry', jobId: id, error: error instanceof Error ? error.message.slice(0, 200) : String(error) }));
      await new Promise(r => setTimeout(r, 1000));
      continue;
    }
    const now = String(job.progress?.message ?? '').replace(/\s*\d.*$/, '');
    if (now && now !== phase) {
      phase = now;
      console.info(JSON.stringify({ event: 'drill.job', kind: job.kind, phase, seconds: seconds(started) }));
    }
    if (['succeeded', 'failed', 'cancelled'].includes(job.status)) return job;
    if (Date.now() > deadline) throw new Error(`Job ${id} did not finish within ${limit}s (status ${job.status})`);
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
  // `-`: a workspace the seed did not make (the drill at size), so there are no fixture records to look for.
  const state = stateFile === '-' ? null : JSON.parse(readFileSync(stateFile, 'utf8')) as DrillState;
  const pointer = JSON.parse(readFileSync(join(backupDir, 'latest.json'), 'utf8')) as BackupPointer;
  same([pointer.format, pointer.formatVersion], ['poii.backup-pointer', 2], 'pointer format');
  same([pointer.backupFormat, pointer.backupFormatVersion], ['poii.backup', 2], 'backup format named by the pointer');
  if (state) same(pointer.workspaceId, state.workspaceId, 'backed-up workspace');
  const decrypting = Date.now();
  const plain = await plainFile(pointer, join(backupDir, pointer.objectKey), keys);
  if (pointer.encryption) stepLog('decrypted and checked against the pointer', decrypting);
  try {
    await verifyPlain(base, plain.path, state, pointer, url);
  } finally {
    await plain.done();
  }
}

async function verifyPlain(base: string, path: string, state: DrillState | null, pointer: BackupPointer, url: string): Promise<void> {
  const checking = Date.now();
  const file = await checkBackupFile(path);
  if (!pointer.encryption) {
    same(file.byteLength, pointer.byteLength, 'file byte length');
    same(file.sha256, pointer.sha256, 'file SHA-256');
  }
  same([file.header.format, file.header.formatVersion, file.header.workspace.id], ['poii.backup', 2, pointer.workspaceId], 'file header');
  same(file.contentSha256, pointer.contentSha256, 'content SHA-256 (export_run.content_sha256)');
  same(file.tables, Object.fromEntries(Object.entries(pointer.tables).filter(([, n]) => n > 0)), 'rows per table against the pointer');
  same(file.originals, pointer.originals.count, 'originals against the pointer');
  stepLog('file checked on its own', checking, { byteLength: file.byteLength, lines: file.trailer.lines, originals: file.originals });

  const uploading = Date.now();
  const uploadId = await upload(base, path);
  stepLog('uploaded', uploading);
  const restoring = Date.now();
  const started = await expect(base, 'POST', '/v1/restore', 202, { uploadId });
  const job = await waitForJob(base, started.id);
  same(job.status, 'succeeded', `restore job (${JSON.stringify(job.error)})`);
  stepLog('restore job finished', restoring);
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
  if (state) await verifyFixtures(base, state);

  const ready = await call(base, 'GET', '/health/ready');
  same([ready.status, ready.body?.status], [200, 'ready'], '/health/ready on the restored install');
  console.info(JSON.stringify({ event: 'drill.verified', objectKey: pointer.objectKey, byteLength: pointer.byteLength, counts: pointer.counts }));
}

/** The seeded decision history: the known record resolves to its exact span, keeps its approval and supersedes. */
async function verifyFixtures(base: string, state: DrillState): Promise<void> {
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
}

/**
 * Digests of what a restore must reproduce, per table, computed by PostgreSQL in key order: how many rows, and a
 * SHA-256 over the columns named (ids, never-send flags, text hashes, storage keys). Derived tables (passages,
 * identifiers) are rebuilt by the restore job, so only their counts are compared.
 */
const DIGESTS: Record<string, { from: string; columns: string; order: string }> = {
  source: { from: 'source', columns: "id::text || ':' || ai_allowed || ':' || title", order: 'id' },
  'source never-send': { from: 'source WHERE NOT ai_allowed', columns: 'id::text', order: 'id' },
  // ADR-0023 §8: a revision's held original (a conversation's raw export) is compared by its SHA-256 too.
  source_revision: { from: 'source_revision', columns: "id::text || ':' || content_sha256 || ':' || byte_length || ':' || coalesce(storage_key, '') || ':' || coalesce(original_sha256, '')", order: 'id' },
  source_arrival: { from: 'source_arrival', columns: "id::text || ':' || ai_allowed_requested || ':' || content_sha256", order: 'id' },
  record: { from: 'record', columns: "id::text || ':' || ai_allowed || ':' || review_state", order: 'id' },
  'record never-send': { from: 'record WHERE NOT ai_allowed', columns: 'id::text', order: 'id' },
  record_evidence: { from: 'record_evidence', columns: "id::text || ':' || revision_id || ':' || (locator ->> 'excerptSha256')", order: 'id' },
  approval: { from: 'approval', columns: 'id::text', order: 'id' },
  record_version: { from: 'record_version', columns: 'id::text', order: 'id' },
  actor: { from: 'actor', columns: "id::text || ':' || kind", order: 'id' },
  // The run's own workspace.backup event is written after its file; the restore adds workspace.restored.
  audit_event: { from: "audit_event WHERE action NOT IN ('workspace.backup', 'workspace.restored')", columns: 'id::text', order: 'id' },
  'source_passage (rebuilt)': { from: 'source_passage', columns: "''", order: '1' },
  'source_identifier (rebuilt)': { from: 'source_identifier', columns: "''", order: '1' },
};

async function digests(url: string): Promise<Record<string, { rows: number; sha256: string }>> {
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    const out: Record<string, { rows: number; sha256: string }> = {};
    for (const [name, d] of Object.entries(DIGESTS)) {
      const row = (await db.query<{ n: string; h: string | null }>(
        `SELECT count(*) AS n, encode(sha256(convert_to(coalesce(string_agg(${d.columns}, ',' ORDER BY ${d.order}), ''), 'UTF8')), 'hex') AS h FROM ${d.from}`,
      )).rows[0]!;
      out[name] = { rows: Number(row.n), sha256: name.endsWith('(rebuilt)') ? '' : row.h ?? '' };
    }
    return out;
  } finally {
    await db.end();
  }
}

/** SHA-256 of a stored object in a local storage folder; null when it is missing. */
async function storedSha256(dir: string, key: string): Promise<string | null> {
  const hash = createHash('sha256');
  try {
    for await (const chunk of createReadStream(join(dir, ...key.split('/')))) hash.update(chunk as Buffer);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  return hash.digest('hex');
}

/**
 * The drill at size: the restored install (dst) against the one it was backed up from (src). Every table in digests,
 * every original byte for byte, then through the API: an allowed and a never-send source read plainly and in AI
 * context, a record of the never-send source withheld in AI context, and searches for code names of the synthetic
 * workspace (ops/synthetic-text.ts) with and without the AI-context header.
 */
async function compare(srcUrl: string, dstUrl: string, base: string, srcStorage: string, dstStorage: string): Promise<void> {
  const started = Date.now();
  const [a, b] = [await digests(srcUrl), await digests(dstUrl)];
  same(b, a, 'the restored install against the backed-up one, per table');
  console.info(JSON.stringify({ event: 'drill.compared', tables: Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.rows])) }));
  stepLog('tables compared', started);

  const originalsStarted = Date.now();
  const db = new pg.Client({ connectionString: dstUrl });
  await db.connect();
  try {
    let originals = 0;
    let bytes = 0;
    for (let after = '00000000-0000-0000-0000-000000000000'; ;) {
      // The size of what is stored: a held original's own size (ADR-0023 §8), otherwise the text's.
      const page = (await db.query<{ id: string; storage_key: string; byte_length: number }>(
        'SELECT id, storage_key, coalesce(original_byte_length, byte_length) AS byte_length FROM source_revision WHERE storage_key IS NOT NULL AND id > $1 ORDER BY id LIMIT 500', [after],
      )).rows;
      if (!page.length) break;
      for (const r of page) {
        const [from, to] = [await storedSha256(srcStorage, r.storage_key), await storedSha256(dstStorage, r.storage_key)];
        check(from !== null && to === from, `original ${r.storage_key} restored byte for byte`);
        originals++;
        bytes += Number(r.byte_length);
      }
      after = page[page.length - 1]!.id;
    }
    stepLog('originals compared byte for byte', originalsStarted, { originals, bytes });

    const apiStarted = Date.now();
    const pick = async (allowed: boolean) => (await db.query<{ id: string; record_id: string | null }>(
      `SELECT s.id, (SELECT r.id FROM record r JOIN record_evidence e ON e.record_id = r.id WHERE e.source_id = s.id ORDER BY r.id LIMIT 1) AS record_id
       FROM source s WHERE s.ai_allowed = $1 ORDER BY s.id LIMIT 1`, [allowed],
    )).rows[0];
    const allowed = await pick(true);
    const never = await pick(false);
    check(allowed && never, 'the restored workspace has an allowed and a never-send source');
    const ai = { [AI_CONTEXT_HEADER]: '1' };
    for (const [s, aiAllowed] of [[allowed, true], [never, false]] as const) {
      const plain = await expect(base, 'GET', `/v1/sources/${s.id}`, 200);
      same(plain.aiAllowed, aiAllowed, `source ${s.id} keeps its never-send flag`);
      const stored = (await db.query<{ content_sha256: string }>('SELECT content_sha256 FROM source_revision WHERE id = $1', [plain.currentRevision.id])).rows[0];
      same(sha256(plain.currentRevision.contentText as string), stored?.content_sha256, `source ${s.id} reads back its current text`);
      const inAi = await call(base, 'GET', `/v1/sources/${s.id}`, undefined, ai);
      check(aiAllowed ? inAi.status === 200 : inAi.status >= 400, `source ${s.id} in AI context: HTTP ${inAi.status}`);
    }
    if (never.record_id) {
      const withheld = await expect(base, 'GET', `/v1/records/${never.record_id}`, 200, undefined);
      check(!withheld.contentWithheld, 'a never-send record reads in full without the AI-context header');
      const inAi = await call(base, 'GET', `/v1/records/${never.record_id}`, undefined, ai);
      same([inAi.status, inAi.body?.contentWithheld, inAi.body?.reason], [200, true, 'never_send_to_ai'], 'a record of a never-send source is withheld in AI context');
    }
    // Searches: each synthetic source has its own code name. Find a never-send one and an allowed one.
    const found: Record<'allowed' | 'never', string | null> = { allowed: null, never: null };
    let searches = 0;
    for (let i = 0; i < 400 && !(found.allowed && found.never); i++) {
      const q = ownCodeName(i);
      const hits = (await expect(base, 'GET', `/v1/search?q=${encodeURIComponent(q)}`, 200)).hits as Array<{ type: string; id: string }>;
      searches++;
      const sources = hits.filter(h => h.type === 'source');
      if (sources.length !== 1) continue;
      const flag = (await db.query<{ ai_allowed: boolean }>('SELECT ai_allowed FROM source WHERE id = $1', [sources[0]!.id])).rows[0]!.ai_allowed;
      const slot = flag ? 'allowed' : 'never';
      if (found[slot]) continue;
      found[slot] = q;
      const inAi = (await expect(base, 'GET', `/v1/search?q=${encodeURIComponent(q)}`, 200, undefined, ai)).hits as Array<{ type: string; id: string }>;
      check(flag ? inAi.some(h => h.id === sources[0]!.id) : !inAi.some(h => h.id === sources[0]!.id),
        `search for ${q} in AI context ${flag ? 'finds' : 'leaves out'} its ${slot === 'never' ? 'never-send ' : ''}source`);
    }
    check(found.allowed && found.never, 'search finds an allowed and a never-send source by their code names');
    stepLog('reads and searches through the API', apiStarted, { searches, codeNames: found });
  } finally {
    await db.end();
  }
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
    case 'compare':
      if (rest.length !== 5) throw new Error('compare takes <srcDbUrl> <dstDbUrl> <dstBaseUrl> <srcStorageDir> <dstStorageDir>');
      await compare(rest[0]!, rest[1]!, rest[2]!, rest[3]!, rest[4]!);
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
