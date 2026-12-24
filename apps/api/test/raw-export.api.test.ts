// ADR-0023 §8, the raw export kept as a held original, through the real HTTP API on fresh, migrated databases with
// real jobs and a real storage directory. The bytes POII returns are compared with the bytes of the upload itself,
// cut out here by string arithmetic (never by the reader under test): an export spelled unlike JSON.stringify would
// spell it, so a re-serialised copy cannot pass. Nothing is mocked; the conversations are the fictional fixtures.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ConversationImportResponse, ImportBatchView, ImportItemList, JobView, ORIGINAL_SHA256_HEADER, RawExportBackfillResponse, RawStructureView, SourceDetail, UploadView,
  type RawExportHeld,
} from '@poii/contracts';
import { and, count, eq } from 'drizzle-orm';
import { auditEvent, sourceRevision } from '../src/db/schema/index.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { originalStorageKey } from '../src/modules/sources/originals.service.js';
import { revisionStorageKey } from '../src/modules/sources/sources.service.js';
import { originalKey as uploadStorageKey } from '../src/modules/uploads/uploads.service.js';
import { download, lines, makeBackup, runJob, uploadFile as uploadBackup } from './backup-helpers.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';
import { makeZip } from './zip-writer.js';

const exportsDir = fileURLToPath(new URL('../../../fixtures/exports/', import.meta.url));
const load = (name: 'chatgpt' | 'claude'): Array<Record<string, any>> => JSON.parse(readFileSync(join(exportsDir, `${name}-conversations.json`), 'utf8'));
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const CHUNK = 64 * 1024;
const BACKUP = 'c0ffee00-0000-4000-8000-00000000c001';
const GLOSSARY = 'c0ffee00-0000-4000-8000-00000000c002';
const KESTREL = 'c1a0de00-0000-4000-8000-00000000d001';
const UNTITLED = 'c1a0de00-0000-4000-8000-00000000d002';
/** A message of the Lanternfish conversation that is off its current path: an edited question and its answer. */
const OTHER_BRANCH = ['What about 04:00 UTC instead?', '04:00 UTC overlaps with the Asia morning peak; I would not use it.'];

/**
 * One conversation spelled as a real export may spell it and JSON.stringify would not: indented, with a key the
 * importer does not know, a character written as an escape and another written as itself (three bytes of UTF-8).
 */
function spell(conversation: Record<string, any>, indent: number): string {
  const text = JSON.stringify({ ...conversation, zz_not_read_by_poii: 'café ☕' }, null, indent);
  assert.ok(text.includes('café ☕'));
  return text.replace('café ☕', 'caf\\u00e9 ☕');
}

/** A file of conversations with untidy spacing between them, and where each one's bytes sit in it. */
function exportFile(conversations: string[]) {
  const before = ['[\n  ', '\n ,\t', '\r\n,'];
  let text = '';
  const at: Array<{ bytes: Buffer; byteStart: number; byteEnd: number }> = [];
  conversations.forEach((conversation, i) => {
    text += before[Math.min(i, before.length - 1)];
    const byteStart = Buffer.byteLength(text, 'utf8');
    text += conversation;
    at.push({ bytes: Buffer.from(conversation, 'utf8'), byteStart, byteEnd: Buffer.byteLength(text, 'utf8') });
  });
  text += ' \n]\n';
  return { text, at };
}

type Fresh = { url: string; drop: () => Promise<void> };
interface Install { api: TestApi; c: Client; runner: JobRunner }

const dbs: Fresh[] = [];
const apis: TestApi[] = [];
async function install(): Promise<Install> {
  const db = await createFreshDatabase();
  dbs.push(db);
  const api = await startApi(db.url, { POII_UPLOAD_CHUNK_BYTES: String(CHUNK) });
  apis.push(api);
  return { api, c: client(api.base), runner: api.app.get(JobRunner) };
}
async function closeAll() {
  for (const api of apis.splice(0)) await api.close();
  for (const db of dbs.splice(0)) await db.drop();
}

async function uploadFile({ api, c, runner }: Install, fileName: string, bytes: Buffer<ArrayBuffer>): Promise<{ id: string; sha256: string }> {
  const sha256 = sha(bytes);
  const made = UploadView.parse((await c.post('/v1/uploads', { fileName, byteLength: bytes.length, sha256 })).body);
  for (let i = 0; i < made.chunkCount; i++) {
    const r = await fetch(`${api.base}/v1/uploads/${made.id}/parts/${i}`, {
      method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: bytes.subarray(i * CHUNK, (i + 1) * CHUNK),
    });
    assert.equal(r.status, 200);
  }
  await c.post(`/v1/uploads/${made.id}/complete`, {});
  await runner.drain();
  assert.equal(UploadView.parse((await c.get(`/v1/uploads/${made.id}`)).body).status, 'complete');
  return { id: made.id, sha256 };
}

/** Reads an upload into a batch, chooses every conversation in it and imports them; returns origin key → source id. */
async function importThroughLibrary({ c, runner }: Install, uploadId: string, body: Record<string, unknown> = {}) {
  const started = await c.post('/v1/import-batches', { uploadIds: [uploadId] });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await runner.drain();
  const batch = ImportBatchView.parse((await c.get(`/v1/import-batches/${started.body.id}`)).body);
  assert.equal(batch.status, 'ready', JSON.stringify(batch));
  const all = ImportItemList.parse((await c.get(`/v1/import-batches/${batch.id}/items`)).body).items.filter(i => i.kind === 'conversation');
  await c.post(`/v1/import-batches/${batch.id}/decisions`, { decision: 'bring_in', itemIds: all.map(i => i.id) });
  const importing = await c.post(`/v1/import-batches/${batch.id}/import`, body);
  assert.equal(importing.status, 202, JSON.stringify(importing.body));
  await runner.drain();
  const job = JobView.parse((await c.get(`/v1/jobs/${importing.body.jobId}`)).body);
  assert.equal(job.status, 'succeeded', JSON.stringify(job));
  const items = ImportItemList.parse((await c.get(`/v1/import-batches/${batch.id}/items`)).body).items.filter(i => i.kind === 'conversation');
  return { job, batchId: batch.id, sourceIds: new Map(items.map(i => [i.originKey!, i.sourceId ?? i.existingSourceId!])) };
}

async function importSelected(c: Client, body: Record<string, unknown>) {
  const r = await c.post('/v1/imports/conversations', { fileName: 'conversations.json', ...body });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return ConversationImportResponse.parse(r.body);
}

const detail = async (c: Client, sourceId: string) => {
  const r = await c.get(`/v1/sources/${sourceId}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return SourceDetail.parse(r.body);
};
const held = (d: SourceDetail): RawExportHeld => {
  assert.equal(d.rawExport.state, 'held', JSON.stringify(d.rawExport));
  return d.rawExport as RawExportHeld;
};

/** GET /v1/sources/:id/original, the body as bytes (and as JSON when it is an error). */
async function original(api: TestApi, sourceId: string, query = '', headers: Record<string, string> = {}) {
  const response = await fetch(`${api.base}/v1/sources/${sourceId}/original${query}`, { headers });
  const bytes = Buffer.from(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, bytes, error: response.status === 200 ? null : (JSON.parse(bytes.toString('utf8')) as { error: string }).error };
}

const stored = (api: TestApi, key: string) => existsSync(join(api.storageDir, ...key.split('/')));
const heldEvents = async (api: TestApi, sourceId: string) => Number((await api.db.orm.select({ n: count() }).from(auditEvent)
  .where(and(eq(auditEvent.action, 'source.raw_export_held'), eq(auditEvent.targetId, sourceId))))[0]!.n);

describe('the raw export is kept as an original (integration, fresh databases)', { skip: skipIntegration }, () => {
  let one: Install;
  const chatgpt = load('chatgpt');
  const claude = load('claude');
  const zipFile = exportFile([spell(chatgpt[0]!, 1), spell(chatgpt[1]!, 3)]);
  const claudeFile = exportFile([spell(claude[0]!, 2), spell(claude[1]!, 0)]);
  let zipSha = '';
  let uploadId = '';
  const ids: Record<string, string> = {};

  before(async () => {
    one = await install();
    assert.equal(chatgpt[0]!.conversation_id ?? chatgpt[0]!.id, BACKUP);
    assert.equal(claude[0]!.uuid, KESTREL);
  });
  after(closeAll);

  test('an imported export ZIP: each conversation\'s raw export is the exact bytes of the upload, every branch included', async () => {
    const zip = makeZip([
      { name: 'conversations.json', data: zipFile.text, deflate: true },
      { name: 'user.json', data: '{}' },
    ]);
    ({ id: uploadId, sha256: zipSha } = await uploadFile(one, 'chatgpt-export.zip', zip));
    const { job, batchId, sourceIds } = await importThroughLibrary(one, uploadId);
    assert.equal(job.result?.imported, 2);
    ids.backup = sourceIds.get(`chatgpt:${BACKUP}`)!;
    ids.glossary = sourceIds.get(`chatgpt:${GLOSSARY}`)!;

    for (const [i, id] of [ids.backup, ids.glossary].entries()) {
      const expected = zipFile.at[i]!;
      const source = await detail(one.c, id);
      const raw = held(source);
      assert.deepEqual(raw, {
        state: 'held', revisionId: source.currentRevision.id, sha256: sha(expected.bytes), byteLength: expected.bytes.byteLength, mediaType: 'application/json',
        exportFormat: 'chatgpt-export', conversationId: i === 0 ? BACKUP : GLOSSARY, textMadeBy: { name: 'poii.conversation-import', version: 1, currentVersion: 1 },
        upload: { sha256: zipSha, member: 'conversations.json', byteStart: expected.byteStart, byteEnd: expected.byteEnd },
      });
      // Where it sat: that range of the uncompressed member is these bytes.
      assert.equal(sha(Buffer.from(zipFile.text, 'utf8').subarray(raw.upload!.byteStart, raw.upload!.byteEnd)), raw.sha256);
      assert.deepEqual(source.revisions.map(r => [r.original, r.textMadeBy]), [[
        { sha256: raw.sha256, byteLength: raw.byteLength, mediaType: 'application/json' }, { name: 'poii.conversation-import', version: 1, currentVersion: 1 },
      ]]);

      const got = await original(one.api, id);
      assert.equal(got.status, 200);
      assert.ok(got.bytes.equals(expected.bytes), 'the bytes returned are the bytes of the upload');
      assert.equal(sha(got.bytes), raw.sha256);
      assert.equal(got.headers.get('content-type'), 'application/json');
      assert.equal(got.headers.get('content-length'), String(expected.bytes.byteLength));
      assert.equal(got.headers.get(ORIGINAL_SHA256_HEADER), raw.sha256);
      assert.equal(got.headers.get('etag'), `"${raw.sha256}"`);
      assert.equal(got.headers.get('cache-control'), 'private, no-store');
      assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
      assert.match(got.headers.get('content-disposition') ?? '', /^attachment; filename="original-[0-9a-f]{16}\.json"$/);
      // Not re-serialised: the spelling of the file is still there, and parsing it again gives another spelling.
      const text = got.bytes.toString('utf8');
      assert.ok(text.includes('"zz_not_read_by_poii": "caf\\u00e9 ☕"'));
      assert.notEqual(JSON.stringify(JSON.parse(text)), text);

      // In storage: the raw export under its SHA-256 in the source's own folder, and no second copy of the readable text.
      assert.ok(stored(one.api, originalStorageKey(id, raw.sha256)));
      assert.equal(stored(one.api, revisionStorageKey(id, source.currentRevision.id)), false);
      assert.equal(await heldEvents(one.api, id), 1);
      // The readable text is the revision's text, as before.
      assert.equal(sha(source.currentRevision.contentText), source.currentRevision.contentSha256);
    }

    // Every branch: the messages off the current path are in the raw export and not in the readable copy.
    const backup = await detail(one.c, ids.backup!);
    const raw = (await original(one.api, ids.backup!)).bytes.toString('utf8');
    for (const line of OTHER_BRANCH) {
      assert.ok(raw.includes(JSON.stringify(line)), `the raw export holds "${line}"`);
      assert.ok(!backup.currentRevision.contentText.includes(line), `the readable copy does not hold "${line}"`);
    }
    assert.deepEqual(Object.keys(JSON.parse(raw).mapping).sort(), Object.keys(chatgpt[0]!.mapping).sort(), 'every node of the conversation tree');

    // The raw export is the source's own: removing the batch it was brought in from (its working copies) keeps it.
    assert.equal((await one.c.del(`/v1/import-batches/${batchId}`)).status, 204);
    for (const [i, id] of [ids.backup, ids.glossary].entries()) {
      const after = await original(one.api, id!);
      assert.equal(after.status, 200);
      assert.equal(sha(after.bytes), sha(zipFile.at[i]!.bytes));
    }
  });

  test('a part of a raw export: a range of its bytes, and one part of it read as JSON', async () => {
    const { bytes } = zipFile.at[0]!;
    const n = bytes.byteLength;
    for (const [range, start, end] of [['bytes=0-9', 0, 10], [`bytes=100-${n + 500}`, 100, n], ['bytes=-7', n - 7, n], [`bytes=${n - 1}-`, n - 1, n]] as const) {
      const r = await fetch(`${one.api.base}/v1/sources/${ids.backup}/original`, { headers: { range } });
      assert.equal(r.status, 206, range);
      assert.equal(r.headers.get('content-range'), `bytes ${start}-${end - 1}/${n}`);
      assert.equal(r.headers.get('content-length'), String(end - start));
      assert.equal(r.headers.get(ORIGINAL_SHA256_HEADER), sha(bytes), 'the SHA-256 of the whole original');
      assert.ok(Buffer.from(await r.arrayBuffer()).equals(bytes.subarray(start, end)), range);
    }
    // Several ranges, another unit, a range the wrong way round, or If-Range: the whole, as RFC 9110 allows.
    for (const headers of [{ range: 'bytes=0-1,4-5' }, { range: 'lines=0-1' }, { range: 'bytes=9-3' }, { range: 'bytes=0-9', 'if-range': '"x"' }] as Array<Record<string, string>>) {
      const whole = await original(one.api, ids.backup!, '', headers);
      assert.equal(whole.status, 200, JSON.stringify(headers));
      assert.ok(whole.bytes.equals(bytes));
    }
    const past = await original(one.api, ids.backup!, '', { range: `bytes=${n}-` });
    assert.deepEqual([past.status, past.error], [416, 'range_not_satisfiable']);

    const structure = async (query = '') => RawStructureView.parse((await one.c.get(`/v1/sources/${ids.backup}/original/structure${query}`)).body);
    const top = await structure();
    assert.deepEqual([top.state, top.sha256, top.replaced, top.part!.kind], ['drawn', sha(bytes), false, 'object']);
    assert.deepEqual(top.part!.rows.map(r => r.name), Object.keys(JSON.parse(bytes.toString('utf8'))), 'every field, in the order the export writes them');
    assert.equal(top.part!.rows.find(r => r.name === 'zz_not_read_by_poii')!.value, 'café ☕');
    const title = (await structure('?at=/title')).part!;
    assert.equal(title.value, chatgpt[0]!.title);
    assert.equal(bytes.subarray(title.startByte, title.startByte + 1).toString(), '"', 'where it starts in the raw export');
    assert.deepEqual([(await structure('?at=/nope')).state, (await structure('?at=/nope')).part], ['no_such_part', null]);
    assert.equal((await one.c.get(`/v1/sources/${ids.backup}/original/structure?at=nope`)).status, 400);
  });

  test('a second import adds nothing: no second raw export, no revision, no event', async () => {
    const before = [await detail(one.c, ids.backup!), await detail(one.c, ids.glossary!)];
    const again = await importThroughLibrary(one, uploadId);
    assert.equal(again.job.result?.unchanged, 2);
    assert.equal(again.sourceIds.get(`chatgpt:${BACKUP}`), ids.backup);

    // The same conversation in another spelling reads the same: the first raw export stays, the new bytes are not kept.
    const compact = `[${JSON.stringify(chatgpt[0])},${JSON.stringify(chatgpt[1])}]`;
    const respelled = await importSelected(one.c, { fileText: compact, conversationIds: [BACKUP, GLOSSARY] });
    assert.deepEqual(respelled.results.map(r => [r.outcome, r.rawExport]), [['unchanged', 'already_held'], ['unchanged', 'already_held']]);
    // Parsed JSON carries no bytes; what is held stays held.
    const parsed = await importSelected(one.c, { file: chatgpt, conversationIds: [BACKUP] });
    assert.deepEqual(parsed.results.map(r => [r.outcome, r.rawExport]), [['unchanged', 'already_held']]);

    for (const was of before) {
      const now = await detail(one.c, was.id);
      assert.deepEqual(now.rawExport, was.rawExport);
      assert.equal(now.revisionCount, 1);
      assert.equal(await heldEvents(one.api, was.id), 1);
      assert.deepEqual(readdirSync(join(one.api.storageDir, 'sources', was.id, 'originals')), [held(was).sha256]);
      assert.deepEqual(readdirSync(join(one.api.storageDir, 'sources', was.id)), ['originals']);
    }
  });

  test('a file sent as its exact text is kept the same way; parsed JSON is not, and says so; a later import with the bytes attaches them', async () => {
    const first = await importSelected(one.c, { fileText: claudeFile.text, conversationIds: [KESTREL], aiAllowed: false });
    assert.deepEqual(first.results.map(r => [r.outcome, r.rawExport]), [['created', 'held']]);
    ids.kestrel = first.results[0]!.sourceId!;
    const kestrel = await detail(one.c, ids.kestrel);
    assert.equal(kestrel.aiAllowed, false);
    const raw = held(kestrel);
    assert.equal(raw.sha256, sha(claudeFile.at[0]!.bytes));
    assert.equal(raw.exportFormat, 'claude-export');
    assert.equal(raw.upload, null, 'no kept upload to point into');
    assert.ok((await original(one.api, ids.kestrel)).bytes.equals(claudeFile.at[0]!.bytes));
    const preview = await one.c.post('/v1/imports/conversations/preview', { fileText: claudeFile.text });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.conversationCount, 2);

    const noBytes = await importSelected(one.c, { file: claude, conversationIds: [UNTITLED] });
    assert.deepEqual(noBytes.results.map(r => [r.outcome, r.rawExport]), [['created', 'not_held']]);
    ids.untitled = noBytes.results[0]!.sourceId!;
    const untitled = await detail(one.c, ids.untitled);
    assert.deepEqual(untitled.rawExport, { state: 'not_held' });
    assert.deepEqual(untitled.revisions.map(r => [r.original, r.textMadeBy]), [[null, null]]);
    assert.ok(stored(one.api, revisionStorageKey(ids.untitled, untitled.currentRevision.id)), 'its original is its text, as before');
    const none = await original(one.api, ids.untitled);
    assert.deepEqual([none.status, none.error], [404, 'original_not_held']);

    const attached = await importSelected(one.c, { fileText: claudeFile.text, conversationIds: [UNTITLED, KESTREL] });
    assert.deepEqual(attached.results.map(r => [r.outcome, r.rawExport]), [['unchanged', 'held'], ['unchanged', 'already_held']]);
    const now = await detail(one.c, ids.untitled);
    assert.equal(now.revisionCount, 1, 'no new revision');
    assert.equal(now.currentRevision.id, untitled.currentRevision.id);
    assert.equal(now.currentRevision.contentSha256, untitled.currentRevision.contentSha256, 'the text did not change');
    assert.equal(held(now).sha256, sha(claudeFile.at[1]!.bytes));
    assert.ok((await original(one.api, ids.untitled)).bytes.equals(claudeFile.at[1]!.bytes));
    assert.equal(stored(one.api, revisionStorageKey(ids.untitled, untitled.currentRevision.id)), false);

    // Exactly one of file and fileText; a text that is not a JSON array of conversations is refused.
    for (const body of [{ file: claude, fileText: claudeFile.text }, {}]) {
      const r = await one.c.post('/v1/imports/conversations', { ...body, conversationIds: [KESTREL] });
      assert.deepEqual([r.status, r.body.error], [400, 'validation_failed'], JSON.stringify(r.body));
    }
    for (const fileText of ['{"conversations": []}', '[{"uuid": 1', '[1, 2]']) {
      const r = await one.c.post('/v1/imports/conversations', { fileText, conversationIds: [KESTREL] });
      assert.deepEqual([r.status, r.body.error], [400, 'unsupported_export'], JSON.stringify(r.body));
    }
  });

  test('a changed conversation becomes a new revision with its own raw export; the earlier one keeps its own', async () => {
    const changed = structuredClone(chatgpt[1]!);
    changed.mapping['g-a1'].message.content.parts = ['A routing key is a label on a message. This sentence was added later.'];
    const file = exportFile([spell(changed, 2)]);
    const second = await importSelected(one.c, { fileText: file.text, conversationIds: [GLOSSARY] });
    assert.deepEqual(second.results.map(r => [r.outcome, r.revisionNo, r.rawExport]), [['revised', 2, 'held']]);
    const glossary = await detail(one.c, ids.glossary!);
    assert.equal(held(glossary).sha256, sha(file.at[0]!.bytes));
    assert.deepEqual(glossary.revisions.map(r => r.original?.sha256), [sha(zipFile.at[1]!.bytes), sha(file.at[0]!.bytes)]);
    assert.ok((await original(one.api, ids.glossary!)).bytes.equals(file.at[0]!.bytes), 'the current revision by default');
    const earlier = await original(one.api, ids.glossary!, `?revisionId=${glossary.revisions[0]!.id}`);
    assert.ok(earlier.bytes.equals(zipFile.at[1]!.bytes));
    assert.deepEqual(readdirSync(join(one.api.storageDir, 'sources', ids.glossary!, 'originals')).sort(), glossary.revisions.map(r => r.original!.sha256).sort());
  });

  test('only a person reads it: never in AI context, never by a token, never through a share link or the search; never-send changes nothing of that', async () => {
    // A person reads the raw export of a conversation marked never send to AI.
    assert.equal((await original(one.api, ids.kestrel!)).status, 200);
    // AI context: refused for every source, marked or not.
    for (const id of [ids.kestrel!, ids.backup!]) {
      const ai = await original(one.api, id, '', { 'x-poii-ai-context': '1' });
      assert.deepEqual([ai.status, ai.error], [409, 'original_not_for_ai']);
      const part = await one.c.get(`/v1/sources/${id}/original/structure`, { 'x-poii-ai-context': '1' });
      assert.deepEqual([part.status, part.body.error], [409, 'original_not_for_ai']);
    }
    // A token (and so the connector) holds `read` and reads the readable text, not the original.
    const made = await one.c.post('/v1/tokens', { name: 'reader', scopes: ['read', 'propose'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const auth = { authorization: `Bearer ${made.body.secret}` };
    assert.equal((await one.c.get(`/v1/sources/${ids.backup}`, auth)).status, 200);
    const byToken = await original(one.api, ids.backup!, '', auth);
    assert.deepEqual([byToken.status, byToken.error], [403, 'forbidden']);
    const partByToken = await one.c.get(`/v1/sources/${ids.backup}/original/structure`, auth);
    assert.deepEqual([partByToken.status, partByToken.body.error], [403, 'forbidden']);

    // A share link shows the readable copy: nothing of the other branches, nothing of the raw export.
    const link = await one.c.post('/v1/share-links', { kind: 'conversation', targetId: ids.backup });
    assert.equal(link.status, 201, JSON.stringify(link.body));
    const shared = await fetch(`${one.api.base}/v1/shared/${String(link.body.path).slice('/s/'.length)}`, { headers: { accept: 'application/json' } });
    assert.equal(shared.status, 200);
    const sharedText = await shared.text();
    assert.ok(sharedText.includes('Run it at 02:00 UTC'), 'the shared view is the conversation');
    const backup = await detail(one.c, ids.backup!);
    for (const absent of [...OTHER_BRANCH, 'zz_not_read_by_poii', 'rawExport', held(backup).sha256, zipSha]) {
      assert.ok(!sharedText.includes(absent), `a share link does not show ${absent}`);
    }
    // Search reads the readable text only.
    const found = (await one.c.get(`/v1/search?q=${encodeURIComponent('Asia morning peak')}`)).body as { hits?: unknown[] } | unknown[];
    assert.equal((Array.isArray(found) ? found : found.hits ?? []).length, 0);

    // A source that is not an imported conversation has no raw export, and is its own original.
    const paste = await one.c.post('/v1/sources', { title: 'A note', kind: 'paste', content: 'A pasted note.\n' });
    assert.equal(paste.status, 201);
    assert.deepEqual((await detail(one.c, paste.body.id)).rawExport, { state: 'not_applicable' });
    const none = await original(one.api, paste.body.id);
    assert.deepEqual([none.status, none.error], [404, 'original_not_held']);
    assert.equal((await original(one.api, '00000000-0000-7000-8000-000000000000')).status, 404);
    const noPart = await one.c.get(`/v1/sources/${paste.body.id}/original/structure`);
    assert.deepEqual([noPart.status, noPart.body.error], [404, 'original_not_held']);
  });

  test('a backup carries every raw export and a restore into an empty install returns them byte for byte', async () => {
    // One raw export has lost its bytes (a damaged storage): the backup is still made, and never passes text off as it.
    const untitled = held(await detail(one.c, ids.untitled!));
    await one.api.ports.storage.delete(originalStorageKey(ids.untitled!, untitled.sha256));
    const missing = await original(one.api, ids.untitled!);
    assert.deepEqual([missing.status, missing.error], [404, 'original_missing']);

    const { backupId } = await makeBackup(one.api, one.c);
    const { bytes: file } = await download(one.api, backupId);
    const revisionLines = lines(file).filter(l => l.t === 'source_revision');
    const withOriginal = revisionLines.filter(l => l.r.originalSha256);
    assert.equal(withOriginal.length, 5, 'Lanternfish, the glossary twice, Kestrel, and the one whose bytes are gone');
    for (const line of withOriginal) {
      if (line.r.sourceId === ids.untitled) assert.equal(line.o, undefined, 'carried without bytes');
      else assert.equal(line.o, line.r.originalSha256, 'the original of the row is the raw export');
    }

    const two = await install();
    const upload = await uploadBackup(two.api, two.c, file);
    const job = await runJob(two.api, two.c, (await two.c.post('/v1/restore', { uploadId: upload.id })).body.id);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));

    for (const id of [ids.backup!, ids.glossary!, ids.kestrel!]) {
      const was = await detail(one.c, id);
      const now = await detail(two.c, id);
      assert.deepEqual(now.rawExport, was.rawExport);
      assert.deepEqual(now.revisions, was.revisions);
      for (const revision of was.revisions) {
        const a = await original(one.api, id, `?revisionId=${revision.id}`);
        const b = await original(two.api, id, `?revisionId=${revision.id}`);
        assert.equal(b.status, 200);
        assert.ok(b.bytes.equals(a.bytes), 'byte-identical after restore');
        assert.equal(sha(b.bytes), revision.original!.sha256);
        assert.equal(b.headers.get(ORIGINAL_SHA256_HEADER), revision.original!.sha256);
      }
    }
    assert.ok((await original(two.api, ids.backup!)).bytes.equals(zipFile.at[0]!.bytes), 'the bytes of the upload, on another install');
    // The one whose bytes were gone: the restored install says the same as the first, and holds no stand-in.
    assert.deepEqual((await detail(two.c, ids.untitled!)).rawExport, (await detail(one.c, ids.untitled!)).rawExport);
    const stillMissing = await original(two.api, ids.untitled!);
    assert.deepEqual([stillMissing.status, stillMissing.error], [404, 'original_missing']);
    // Never-send came back with its source, and with it the refusals.
    assert.equal((await detail(two.c, ids.kestrel!)).aiAllowed, false);
    assert.equal((await original(two.api, ids.kestrel!, '', { 'x-poii-ai-context': '1' })).status, 409);

    // A v1 document has no place for a held original: such a revision travels as text, and says so when restored.
    const v1 = (await one.c.post('/v1/backup', {})).body;
    assert.equal(v1.formatVersion, 1);
    assert.ok(v1.revisions.every((r: Record<string, unknown>) => !('originalSha256' in r) && !('textMadeBy' in r)));
    const three = await install();
    const restored = await three.c.post('/v1/restore', { backup: v1 });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    const fromV1 = await detail(three.c, ids.backup!);
    assert.deepEqual(fromV1.rawExport, { state: 'not_held' });
    assert.equal(fromV1.currentRevision.contentSha256, (await detail(one.c, ids.backup!)).currentRevision.contentSha256);
    assert.equal((await original(three.api, ids.backup!)).error, 'original_not_held');
    // Its original is its text again, as v1 always carried a revision.
    const textKey = revisionStorageKey(ids.backup!, fromV1.currentRevision.id);
    assert.ok(stored(three.api, textKey));
    assert.equal(sha(readFileSync(join(three.api.storageDir, ...textKey.split('/')))), fromV1.currentRevision.contentSha256);
    assert.equal(v1.revisions.find((r: Record<string, unknown>) => r.id === fromV1.currentRevision.id).storageKey, textKey);
  });

  test('a backup that would put a held original under another key, or text in its place, is refused before anything is written', async () => {
    const { backupId } = await makeBackup(one.api, one.c);
    const text = gunzipSync((await download(one.api, backupId)).bytes).toString('utf8');
    const rows = text.split('\n').filter(Boolean);
    const trailerAt = rows.length - 1;
    const withTrailer = (body: string[]) => {
      const content = `${body.join('\n')}\n`;
      const t = JSON.parse(rows[trailerAt]!);
      t.trailer.sha256 = sha(content);
      return gzipSync(`${content}${JSON.stringify(t)}\n`);
    };
    const edit = (match: (line: Record<string, any>) => boolean, change: (line: Record<string, any>) => void) => {
      const at = rows.findIndex(l => match(JSON.parse(l)));
      assert.ok(at > 0, 'the line to edit is there');
      const line = JSON.parse(rows[at]!);
      change(line);
      return withTrailer(rows.slice(0, trailerAt).map((l, i) => (i === at ? JSON.stringify(line) : l)));
    };
    const isHeld = (id: string) => (l: Record<string, any>) => l.t === 'source_revision' && l.r.sourceId === id && !!l.o && !!l.r.originalSha256;
    const isText = (l: Record<string, any>) => l.t === 'source_revision' && !!l.o && !l.r.originalSha256;
    const cases = [
      { name: 'a held original moved into another source\'s folder', bytes: edit(isHeld(ids.backup!), l => { l.r.storageKey = `sources/${ids.kestrel}/originals/${l.o}`; }) },
      { name: 'a held original under its text\'s key', bytes: edit(isHeld(ids.backup!), l => { l.r.storageKey = revisionStorageKey(ids.backup!, l.r.id); }) },
      { name: 'a row naming other bytes than its held original\'s', bytes: edit(isHeld(ids.backup!), l => { l.r.originalSha256 = sha('other bytes'); l.r.storageKey = originalStorageKey(ids.backup!, l.r.originalSha256); }) },
      { name: 'a revision\'s text written into the folder of held originals', bytes: edit(isText, l => { l.r.storageKey = originalStorageKey(l.r.sourceId, l.o); }) },
    ];
    const four = await install();
    for (const { name, bytes } of cases) {
      const upload = await uploadBackup(four.api, four.c, bytes, 'damaged.ndjson.gz');
      const job = await runJob(four.api, four.c, (await four.c.post('/v1/restore', { uploadId: upload.id })).body.id);
      assert.equal(job.status, 'failed', `${name}: ${JSON.stringify(job)}`);
      assert.equal(job.error?.code, 'damaged', `${name}: ${job.error?.message}`);
      assert.match(job.error?.message ?? '', /held original/, name);
    }
    // Originals written before the refused row were removed again with the rolled-back restore.
    const left = existsSync(join(four.api.storageDir, 'sources'))
      ? readdirSync(join(four.api.storageDir, 'sources'), { recursive: true, withFileTypes: true }).filter(d => d.isFile())
      : [];
    assert.deepEqual(left.map(d => d.name), [], 'no original is left');
    assert.equal((await four.api.db.pool.query(`SELECT count(*)::int AS n FROM source_revision`)).rows[0].n, 0);
  });

  test('deleting a source removes its raw exports, and a re-import brings back neither the source nor the bytes', async () => {
    const glossary = await detail(one.c, ids.glossary!);
    const keys = glossary.revisions.map(r => originalStorageKey(glossary.id, r.original!.sha256));
    assert.ok(keys.length === 2 && keys.every(k => stored(one.api, k)));
    assert.equal((await one.c.del(`/v1/sources/${glossary.id}`, { reason: 'test' })).status, 204);
    for (const key of keys) assert.equal(stored(one.api, key), false, 'the bytes are gone from storage');
    assert.equal((await original(one.api, glossary.id)).status, 404);
    assert.equal(Number((await one.api.db.orm.select({ n: count() }).from(sourceRevision).where(eq(sourceRevision.sourceId, glossary.id)))[0]!.n), 0);

    const again = await importSelected(one.c, { fileText: zipFile.text, conversationIds: [GLOSSARY] });
    assert.deepEqual(again.results.map(r => [r.outcome, r.sourceId, r.rawExport]), [['deleted_skipped', null, 'not_held']]);
    const library = await importThroughLibrary(one, uploadId);
    assert.equal(library.job.result?.failed, 0);
    assert.equal(library.sourceIds.get(`chatgpt:${GLOSSARY}`) ?? null, null, 'the deleted conversation is not brought back');
    assert.ok(!((await one.c.get('/v1/sources?archived=all&limit=200')).body as Array<{ originKey: string | null }>).some(x => x.originKey === `chatgpt:${GLOSSARY}`));
    for (const key of keys) assert.equal(stored(one.api, key), false);
    const folder = join(one.api.storageDir, 'sources', glossary.id, 'originals');
    assert.deepEqual(existsSync(folder) ? readdirSync(folder) : [], [], 'nothing of the deleted source is left in storage');
    // The other conversation of the same upload is untouched.
    assert.ok((await original(one.api, ids.backup!)).bytes.equals(zipFile.at[0]!.bytes));
  });
});

describe('raw exports of conversations imported earlier: the backfill job (integration, fresh database)', { skip: skipIntegration }, () => {
  let one: Install;
  const chatgpt = load('chatgpt');
  const claude = load('claude');
  const zipFile = exportFile([spell(chatgpt[0]!, 1), spell(chatgpt[1]!, 3)]);
  const claudeFile = exportFile([spell(claude[0]!, 2), spell(claude[1]!, 0)]);

  before(async () => {
    one = await install();
  });
  after(closeAll);

  const backfill = async (headers?: Record<string, string>) => {
    const started = await one.c.post('/v1/raw-exports/backfill', {}, headers);
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const job = await runJob(one.api, one.c, RawExportBackfillResponse.parse(started.body).jobId);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    assert.equal(job.kind, 'raw_export.backfill');
    return job.result as Record<string, number>;
  };
  const backfilledEvents = async () => Number((await one.api.db.orm.select({ n: count() }).from(auditEvent).where(eq(auditEvent.action, 'raw_exports.backfilled')))[0]!.n);

  test('it keeps the raw export of every conversation whose upload is still kept, once; where the upload is gone it says "not held"', async () => {
    // Imported before raw exports were kept: the uploads are kept, the conversations hold no bytes.
    const zip = await uploadFile(one, 'chatgpt-export.zip', makeZip([{ name: 'conversations.json', data: zipFile.text, deflate: true }, { name: 'user.json', data: '{}' }]));
    const json = await uploadFile(one, 'conversations.json', Buffer.from(claudeFile.text, 'utf8'));
    await uploadFile(one, 'notes.txt', Buffer.from('Not an export at all.\n', 'utf8'));
    const first = await importSelected(one.c, { file: chatgpt, conversationIds: [BACKUP, GLOSSARY] });
    const kestrel = (await importSelected(one.c, { file: claude, conversationIds: [KESTREL] })).results[0]!.sourceId!;
    assert.ok(first.results.every(r => r.rawExport === 'not_held'));
    const [backup, glossary] = first.results.map(r => r.sourceId!);
    // The glossary changed since: its current revision is not what the upload holds, its first revision is.
    const changed = structuredClone(chatgpt);
    changed[1]!.mapping['g-a1'].message.content.parts = ['A routing key is a label on a message. Changed since the upload.'];
    assert.equal((await importSelected(one.c, { file: changed, conversationIds: [GLOSSARY] })).results[0]!.outcome, 'revised');
    const before = await detail(one.c, backup!);

    assert.deepEqual(await backfill(), { uploads: 2, uploadsMissing: 0, conversations: 4, held: 3, alreadyHeld: 0, notImported: 1, noMatchingRevision: 0 });
    assert.equal(await backfilledEvents(), 1);

    const now = await detail(one.c, backup!);
    assert.deepEqual(held(now).upload, { sha256: zip.sha256, member: 'conversations.json', byteStart: zipFile.at[0]!.byteStart, byteEnd: zipFile.at[0]!.byteEnd });
    assert.ok((await original(one.api, backup!)).bytes.equals(zipFile.at[0]!.bytes));
    assert.equal(now.revisionCount, before.revisionCount, 'no revision added');
    assert.equal(now.currentRevision.contentSha256, before.currentRevision.contentSha256, 'the text is the same');
    assert.equal(stored(one.api, revisionStorageKey(backup!, now.currentRevision.id)), false);
    const claudeRaw = held(await detail(one.c, kestrel));
    assert.deepEqual(claudeRaw.upload, { sha256: json.sha256, member: null, byteStart: claudeFile.at[0]!.byteStart, byteEnd: claudeFile.at[0]!.byteEnd });
    assert.ok((await original(one.api, kestrel)).bytes.equals(claudeFile.at[0]!.bytes));
    // The glossary: the revision the upload was read into has its raw export; the current one does not.
    const g = await detail(one.c, glossary!);
    assert.deepEqual(g.rawExport, { state: 'not_held' });
    assert.deepEqual(g.revisions.map(r => r.original?.sha256 ?? null), [sha(zipFile.at[1]!.bytes), null]);
    assert.ok((await original(one.api, glossary!, `?revisionId=${g.revisions[0]!.id}`)).bytes.equals(zipFile.at[1]!.bytes));
    assert.equal((await original(one.api, glossary!)).error, 'original_not_held');

    // Run again: nothing is kept twice, nothing is recorded.
    assert.deepEqual(await backfill(), { uploads: 2, uploadsMissing: 0, conversations: 4, held: 0, alreadyHeld: 3, notImported: 1, noMatchingRevision: 0 });
    assert.equal(await backfilledEvents(), 1);
    assert.deepEqual(readdirSync(join(one.api.storageDir, 'sources', backup!, 'originals')), [held(now).sha256]);

    // The uploads are gone (a later cleanup): a conversation imported without its bytes keeps saying "not held".
    const untitled = (await importSelected(one.c, { file: claude, conversationIds: [UNTITLED] })).results[0]!.sourceId!;
    for (const kept of [zip, json]) await one.api.ports.storage.delete(uploadStorageKey(kept.sha256));
    assert.deepEqual(await backfill(), { uploads: 0, uploadsMissing: 2, conversations: 0, held: 0, alreadyHeld: 0, notImported: 0, noMatchingRevision: 0 });
    assert.deepEqual((await detail(one.c, untitled)).rawExport, { state: 'not_held' });
    assert.ok((await original(one.api, backup!)).bytes.equals(zipFile.at[0]!.bytes), 'what was kept stays');
  });

  test('starting it needs the capability to propose', async () => {
    const made = await one.c.post('/v1/tokens', { name: 'reader', scopes: ['read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const refused = await one.c.post('/v1/raw-exports/backfill', {}, { authorization: `Bearer ${made.body.secret}` });
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
  });
});
