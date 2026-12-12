// What a failed job says about its failure, in its row and through the API (ADR-0017, ADR-0015 §8). A refusal POII
// raises on purpose keeps its code and words. An unexpected error says only its class and code with a fixed sentence:
// the message of a query error holds the query and its parameters, and for a failed source or passage insert those are
// source text. The same holds for an upload's error, an import batch's error and an import item's error, for the audit
// row of a step that fails after a source is created, and for the passage backfill's log line.
// Real PostgreSQL on a fresh database. The failures are real database errors: a test trigger refuses a row that holds a
// marker, as a constraint would, and quotes the value in its own message, as some PostgreSQL messages do.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { ImportBatchView, ImportItemList, JobView, UploadView } from '@poii/contracts';
import { and, DrizzleQueryError, eq, inArray, sql } from 'drizzle-orm';
import { badRequest } from '../src/common/errors.js';
import type { RequestContext } from '../src/common/request-context.js';
import { auditEvent, importItem, job, sourceRevision, upload } from '../src/db/schema/index.js';
import { enqueueJob, JobFailed, JobRunner } from '../src/jobs/job-runner.js';
import { backfillPassages } from '../src/modules/sources/passages.js';
import { SourcesService } from '../src/modules/sources/sources.service.js';
import { client, createFreshDatabase, nonce, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

const CHUNK = 64 * 1024;
const unexpected = (type: string, code?: string) => `An unexpected error stopped this work (${type}${code ? `, code ${code}` : ''}).`;
/** Words that only a query error's message holds. */
const QUERY_WORDS = /Failed query|params:|insert into|update "|select /i;

describe('the words a failed job keeps (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let c: Client;
  let runner: JobRunner;
  let identity: RequestContext;
  const original = { info: console.info, warn: console.warn, error: console.error };
  /** Every log line while a test runs: none may hold the value, the query or PostgreSQL's message. */
  const warned: string[] = [];

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url, { POII_UPLOAD_CHUNK_BYTES: String(CHUNK) });
    c = client(api.base);
    runner = api.app.get(JobRunner);
    identity = { ...(await api.ports.identity.resolve({ headers: {} })), requestId: 'job-error-text' };
    // A row that holds a registered marker is refused with PostgreSQL's raise_exception (P0001), its value quoted.
    await api.db.pool.query(`
      CREATE TABLE test_refuse (marker text PRIMARY KEY);
      CREATE FUNCTION test_refuse_row() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE value text := to_jsonb(NEW) ->> TG_ARGV[0];
      BEGIN
        IF EXISTS (SELECT 1 FROM test_refuse WHERE strpos(value, marker) > 0) THEN
          RAISE EXCEPTION 'refused by the test: %', left(value, 80) USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER test_refuse_passage BEFORE INSERT ON source_passage FOR EACH ROW EXECUTE FUNCTION test_refuse_row('content_text');
      CREATE TRIGGER test_refuse_item BEFORE INSERT ON import_item FOR EACH ROW EXECUTE FUNCTION test_refuse_row('title');
      CREATE TRIGGER test_refuse_upload BEFORE UPDATE ON upload FOR EACH ROW WHEN (NEW.status = 'complete') EXECUTE FUNCTION test_refuse_row('file_name');
    `);
    const capture = (...line: unknown[]) => { warned.push(line.map(String).join(' ')); };
    console.info = capture;
    console.warn = capture;
    console.error = capture;
  });

  after(async () => {
    Object.assign(console, original);
    await api?.close();
    await db?.drop();
  });

  const refuse = async (marker: string) => api!.db.pool.query('INSERT INTO test_refuse (marker) VALUES ($1)', [marker]);
  const jobRow = async (id: string) => (await api!.db.orm.select().from(job).where(eq(job.id, id)))[0]!;
  /** The raw answer of GET path, as text, and parsed. */
  const raw = async (path: string) => {
    const response = await fetch(`${api!.base}${path}`, { headers: { accept: 'application/json' } });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return { text, body: JSON.parse(text) as unknown };
  };
  const assertClean = (what: string, text: string, marker: string) => {
    assert.ok(!text.includes(marker), `${what} holds the refused value: ${text}`);
    assert.ok(!QUERY_WORDS.test(text), `${what} holds query text: ${text}`);
    assert.ok(!text.includes('refused by the test'), `${what} holds PostgreSQL's own message: ${text}`);
  };
  const assertLogsClean = (marker: string) => {
    for (const line of warned) assertClean('a log line', line, marker);
  };

  async function uploadFile(fileName: string, bytes: Buffer<ArrayBuffer>): Promise<UploadView> {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const made = UploadView.parse((await c.post('/v1/uploads', { fileName, byteLength: bytes.length, sha256 })).body);
    for (let i = 0; i < made.chunkCount; i++) {
      const r = await fetch(`${api!.base}/v1/uploads/${made.id}/parts/${i}`, {
        method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: bytes.subarray(i * CHUNK, (i + 1) * CHUNK),
      });
      assert.equal(r.status, 200);
    }
    return UploadView.parse((await c.post(`/v1/uploads/${made.id}/complete`, {})).body);
  }

  test('a job that fails on a source insert stores and returns its class and code, never the query or the source text', async () => {
    const marker = `job-text-${nonce()}`;
    await refuse(marker);
    const sources = api!.app.get(SourcesService);
    let seen: unknown;
    runner.register('test.source_insert', 'read', async run => {
      try {
        await sources.create(run.ctx, {
          title: 'A note', kind: 'paste', content: `The partner said ${marker} in confidence.\n`, mediaType: 'text/plain', origin: {}, aiAllowed: true,
        });
      } catch (error) {
        seen = error;
        throw error;
      }
      return {};
    });
    const queued = await enqueueJob(api!.db.orm, identity, 'test.source_insert', {}, { maxAttempts: 2 });
    warned.length = 0;
    await runner.drain();

    // The error really was a query error whose message holds the query and the source text.
    assert.ok(seen instanceof DrizzleQueryError, 'the passage insert failed in PostgreSQL');
    assert.ok(seen.message.includes(marker) && /insert into "source_passage"/.test(seen.message));
    const expected = { code: 'job_error', message: unexpected('DrizzleQueryError', 'P0001') };

    // Retried: the row waits for its next attempt with the safe words.
    let row = await jobRow(queued.id);
    assert.equal(row.status, 'queued');
    assert.deepEqual(row.error, expected);
    assertClean('the stored row', JSON.stringify(row), marker);

    // The last attempt: failed, with the same words.
    await api!.db.orm.update(job).set({ runAfter: sql`now()` }).where(eq(job.id, queued.id));
    await runner.drain();
    row = await jobRow(queued.id);
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 2);
    assert.deepEqual(row.error, expected);
    assertClean('the stored row', JSON.stringify(row), marker);

    const one = await raw(`/v1/jobs/${queued.id}`);
    assert.deepEqual(JobView.parse(one.body).error, expected);
    assertClean('GET /v1/jobs/:id', one.text, marker);
    const list = await raw('/v1/jobs?kind=test.source_insert');
    assertClean('GET /v1/jobs', list.text, marker);
    assertLogsClean(marker);
  });

  test('a refusal POII raises on purpose keeps its code and its words', async () => {
    runner.register('test.refusal', 'read', async () => {
      throw new JobFailed('not_a_backup', 'This file is not a POII backup this version can read');
    });
    runner.register('test.validation', 'read', async () => {
      throw badRequest('span_out_of_range', 'endChar is beyond the end of revision 2');
    });
    const refusal = await enqueueJob(api!.db.orm, identity, 'test.refusal', {});
    const validation = await enqueueJob(api!.db.orm, identity, 'test.validation', {}, { maxAttempts: 1 });
    await runner.drain();
    const refused = JobView.parse((await c.get(`/v1/jobs/${refusal.id}`)).body);
    assert.equal(refused.status, 'failed');
    assert.deepEqual(refused.error, { code: 'not_a_backup', message: 'This file is not a POII backup this version can read' });
    const invalid = JobView.parse((await c.get(`/v1/jobs/${validation.id}`)).body);
    assert.equal(invalid.status, 'failed');
    assert.deepEqual(invalid.error, { code: 'span_out_of_range', message: 'endChar is beyond the end of revision 2' });
  });

  test("an upload whose assembly fails on the database says so in the job's safe words", async () => {
    const marker = `upload-text-${nonce()}`;
    const started = await uploadFile(`${marker}.md`, Buffer.from('Some words.\n', 'utf8'));
    await refuse(marker);
    await api!.db.orm.update(job).set({ maxAttempts: 1 }).where(eq(job.id, started.jobId!));
    warned.length = 0;
    await runner.drain();
    const expected = unexpected('DrizzleQueryError', 'P0001');
    const stored = (await api!.db.orm.select().from(upload).where(eq(upload.id, started.id)))[0]!;
    assert.equal(stored.status, 'failed');
    assert.equal(stored.error, expected);
    const view = await raw(`/v1/uploads/${started.id}`);
    assert.equal(UploadView.parse(view.body).error, expected);
    assert.ok(!QUERY_WORDS.test(view.text) && !view.text.includes('refused by the test'), view.text);
    const failed = await raw(`/v1/jobs/${started.jobId}`);
    assert.deepEqual(JobView.parse(failed.body).error, { code: 'job_error', message: expected });
    assertClean('GET /v1/jobs/:id', failed.text, marker);
    assertLogsClean(marker);
  });

  test('an import batch whose reading fails on the database keeps only the safe words', async () => {
    const marker = `read-text-${nonce()}`;
    const doc = await uploadFile(`${marker}.md`, Buffer.from('# Notes\n\nA plain note.\n', 'utf8'));
    await runner.drain();
    await refuse(marker);
    const r = await c.post('/v1/import-batches', { uploadIds: [doc.id] });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    const started = ImportBatchView.parse(r.body);
    await api!.db.orm.update(job).set({ maxAttempts: 1 }).where(eq(job.id, started.readJobId!));
    warned.length = 0;
    await runner.drain();
    const expected = unexpected('DrizzleQueryError', 'P0001');
    const batch = await raw(`/v1/import-batches/${started.id}`);
    const view = ImportBatchView.parse(batch.body);
    assert.equal(view.status, 'failed');
    assert.equal(view.error, expected);
    assert.ok(!QUERY_WORDS.test(batch.text) && !batch.text.includes('refused by the test'), batch.text);
    const failed = await raw(`/v1/jobs/${started.readJobId}`);
    assert.deepEqual(JobView.parse(failed.body).error, { code: 'job_error', message: expected });
    assertClean('GET /v1/jobs/:id', failed.text, marker);
    assertLogsClean(marker);
  });

  test("an imported item that fails on a passage insert keeps only the safe words; a missing item keeps POII's", async () => {
    const marker = `item-text-${nonce()}`;
    const refused = await uploadFile('refused-note.md', Buffer.from(`# Refused\n\nThe partner said ${marker} in confidence.\n`, 'utf8'));
    const missing = await uploadFile('missing-note.md', Buffer.from('# Missing\n\nA note whose stored copy goes.\n', 'utf8'));
    await runner.drain();
    const r = await c.post('/v1/import-batches', { uploadIds: [refused.id, missing.id] });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    const batchId = ImportBatchView.parse(r.body).id;
    await runner.drain();
    const listed = ImportItemList.parse((await c.get(`/v1/import-batches/${batchId}/items`)).body).items;
    const refusedItem = listed.find(i => i.title === 'refused-note.md')!;
    const missingItem = listed.find(i => i.title === 'missing-note.md')!;
    assert.ok(refusedItem && missingItem, JSON.stringify(listed));
    const key = (await api!.db.orm.select({ key: importItem.storageKey }).from(importItem).where(eq(importItem.id, missingItem.id)))[0]!.key;
    await api!.ports.storage.delete(key);
    assert.deepEqual((await c.post(`/v1/import-batches/${batchId}/decisions`, { decision: 'bring_in', itemIds: [refusedItem.id, missingItem.id] })).body, { changed: 2 });
    await refuse(marker);
    const started = await c.post(`/v1/import-batches/${batchId}/import`, {});
    assert.equal(started.status, 202, JSON.stringify(started.body));
    warned.length = 0;
    await runner.drain();
    const finished = JobView.parse((await c.get(`/v1/jobs/${started.body.jobId}`)).body);
    assert.equal(finished.status, 'succeeded', 'one item failing does not fail the import');
    assert.deepEqual(finished.result, { batchId, imported: 0, failed: 2, unchanged: 0 });
    const items = await raw(`/v1/import-batches/${batchId}/items`);
    const after = ImportItemList.parse(items.body).items;
    assert.equal(after.find(i => i.id === refusedItem.id)!.importError, unexpected('DrizzleQueryError', 'P0001'));
    assert.equal(after.find(i => i.id === missingItem.id)!.importError, 'The stored item is missing');
    // The list shows each item's preview by design (ADR-0015 §4); its errors quote neither the passage nor the query.
    for (const item of after) assert.ok(!item.importError?.includes(marker), item.importError ?? '');
    assert.ok(!QUERY_WORDS.test(items.text) && !items.text.includes('refused by the test'), items.text);
    assertLogsClean(marker);
  });

  test('a passage backfill that fails on the database logs the class and code, never the revision text', async () => {
    const marker = `backfill-text-${nonce()}`;
    const made = await c.post('/v1/sources', { title: 'Backfill note', kind: 'paste', content: `The partner said ${marker} in confidence.\n` });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    // As a revision stored before passages existed (ADR-0015 §8).
    const revision = (await api!.db.orm.update(sourceRevision).set({ normalisedSha256: null })
      .where(eq(sourceRevision.sourceId, made.body.id)).returning({ id: sourceRevision.id }))[0]!;
    await refuse(marker);
    const events: Array<Record<string, unknown>> = [];
    const result = await backfillPassages(api!.db.orm, { log: event => { events.push(event); } });
    assert.ok(result.failed >= 1);
    assert.deepEqual(events.filter(e => e.event === 'passages.backfill.revision_failed' && e.revisionId === revision.id), [
      { event: 'passages.backfill.revision_failed', revisionId: revision.id, error: 'DrizzleQueryError', code: 'P0001' },
    ]);
    for (const event of events) assertClean('a backfill log line', JSON.stringify(event), marker);
  });

  test('a step after a source is created that fails on the database is audited by class and code; a refusal keeps its words', async () => {
    const marker = `listener-text-${nonce()}`;
    let armed: 'query' | 'refusal' | null = null;
    api!.app.get(SourcesService).onCreated(async () => {
      if (armed === 'query') await api!.db.orm.execute(sql`SELECT ${marker}::int`);
      if (armed === 'refusal') throw badRequest('rule_refused', 'The rule could not file this source');
    });
    try {
      armed = 'query';
      const failed = await c.post('/v1/sources', { title: 'Listener note', kind: 'paste', content: `A note ${nonce()}.\n` });
      armed = 'refusal';
      const refused = await c.post('/v1/sources', { title: 'Listener note two', kind: 'paste', content: `Another note ${nonce()}.\n` });
      assert.equal(failed.status, 201, 'a failing step does not undo the source');
      assert.equal(refused.status, 201);
      const rows = await api!.db.orm.select().from(auditEvent)
        .where(and(eq(auditEvent.action, 'source.after_create_failed'), inArray(auditEvent.targetId, [failed.body.id, refused.body.id])));
      const details = new Map(rows.map(r => [r.targetId, r.details]));
      // 22P02: PostgreSQL's own message quotes the value ("invalid input syntax for type integer: …").
      assert.deepEqual(details.get(failed.body.id), { message: unexpected('DrizzleQueryError', '22P02') });
      assert.deepEqual(details.get(refused.body.id), { message: 'The rule could not file this source' });
      for (const row of rows) assertClean('an audit row', JSON.stringify(row), marker);
    } finally {
      armed = null;
    }
  });
});
