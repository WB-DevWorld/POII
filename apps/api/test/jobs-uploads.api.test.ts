// ADR-0017 through the real HTTP API on a fresh, migrated database: background jobs (claim, retry with backoff,
// failures no retry can fix, cancelling, lease takeover, one job never run twice at once) and resumable uploads
// (parts in any order, sent again, missing, the wrong size, the wrong hash, the same file stored once).
// Nothing is mocked: real PostgreSQL and a real storage directory.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { JobView, UploadView } from '@poii/contracts';
import { eq, sql } from 'drizzle-orm';
import type { RequestContext } from '../src/common/request-context.js';
import { newId } from '../src/common/util.js';
import { actor, job } from '../src/db/schema/index.js';
import { backoffSeconds, enqueueJob, JobCancelled, JobFailed, JobRunner } from '../src/jobs/job-runner.js';
import { JobsService } from '../src/modules/jobs/jobs.service.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

const CHUNK = 64 * 1024;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('jobs and resumable uploads (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let c: Client;
  let runner: JobRunner;

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url, { POII_UPLOAD_CHUNK_BYTES: String(CHUNK), POII_UPLOAD_MAX_BYTES: String(4 * 1024 * 1024) });
    c = client(api.base);
    runner = api.app.get(JobRunner);
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  async function putPart(uploadId: string, index: number, bytes: Uint8Array<ArrayBuffer>) {
    const r = await fetch(`${api!.base}/v1/uploads/${uploadId}/parts/${index}`, {
      method: 'PUT', headers: { 'content-type': 'application/octet-stream', accept: 'application/json' }, body: bytes,
    });
    return { status: r.status, body: await r.json() };
  }
  /** The local owner as a request context, for calling the job functions and JobsService directly. */
  async function ownerContext(): Promise<RequestContext> {
    return { ...(await api!.ports.identity.resolve({ headers: {} })), requestId: 'jobs-uploads-test' };
  }
  async function send(file: Uint8Array<ArrayBuffer>, options: { sha256?: string; order?: number[] } = {}) {
    const made = await c.post('/v1/uploads', { fileName: 'export.zip', mediaType: 'application/zip', byteLength: file.byteLength, ...(options.sha256 ? { sha256: options.sha256 } : {}) });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const upload = UploadView.parse(made.body);
    const order = options.order ?? Array.from({ length: upload.chunkCount }, (_, i) => i);
    for (const i of order) {
      const r = await putPart(upload.id, i, file.subarray(i * CHUNK, Math.min(file.byteLength, (i + 1) * CHUNK)));
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    return upload;
  }
  const jobOf = async (id: string) => JobView.parse((await c.get(`/v1/jobs/${id}`)).body);

  test('a file sent in parts, out of order and with one part sent twice, is put together and stored once under its SHA-256', async () => {
    const file = new Uint8Array(randomBytes(CHUNK * 5 + 1234));
    const upload = await send(file, { sha256: sha(file), order: [3, 0, 5, 1, 4, 2, 1] });
    assert.equal(upload.chunkCount, 6);
    const status = UploadView.parse((await c.get(`/v1/uploads/${upload.id}`)).body);
    assert.deepEqual(status.received, [0, 1, 2, 3, 4, 5]);

    const done = await c.post(`/v1/uploads/${upload.id}/complete`, {});
    assert.equal(done.status, 202, JSON.stringify(done.body));
    const assembling = UploadView.parse(done.body);
    assert.equal(assembling.status, 'assembling');
    assert.ok(assembling.jobId);
    assert.equal((await c.post(`/v1/uploads/${upload.id}/complete`, {})).body.jobId, assembling.jobId, 'completing again starts no second job');

    await runner.drain();
    const finished = await jobOf(assembling.jobId!);
    assert.equal(finished.status, 'succeeded', JSON.stringify(finished));
    assert.equal(finished.result?.sha256, sha(file));
    const complete = UploadView.parse((await c.get(`/v1/uploads/${upload.id}`)).body);
    assert.equal(complete.status, 'complete');
    assert.equal(complete.sha256, sha(file));
    assert.deepEqual(complete.received, [], 'the parts are removed once the file is whole');
    const stored = readFileSync(join(api!.storageDir, 'originals', sha(file)));
    assert.equal(sha(stored), sha(file), 'the stored bytes are exactly the file');

    // The same bytes again: stored once, both uploads complete.
    const again = await send(file);
    const second = UploadView.parse((await c.post(`/v1/uploads/${again.id}/complete`, {})).body);
    await runner.drain();
    assert.equal((await jobOf(second.jobId!)).status, 'succeeded');
    assert.equal(UploadView.parse((await c.get(`/v1/uploads/${again.id}`)).body).sha256, sha(file));
  });

  test('a missing part, a part of the wrong size, a body that is not bytes and a file too large are refused plainly', async () => {
    const file = new Uint8Array(randomBytes(CHUNK * 2 + 10));
    const upload = await send(file, { order: [0, 2] });
    const early = await c.post(`/v1/uploads/${upload.id}/complete`, {});
    assert.equal(early.status, 409);
    assert.equal(early.body.error, 'upload_incomplete');
    assert.deepEqual(early.body.details.missing, [1]);

    const wrong = await putPart(upload.id, 1, new Uint8Array(CHUNK - 1));
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.error, 'part_size_mismatch');
    const outside = await putPart(upload.id, 7, new Uint8Array(10));
    assert.equal(outside.body.error, 'part_out_of_range');
    const json = await fetch(`${api!.base}/v1/uploads/${upload.id}/parts/1`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal((await json.json()).error, 'part_not_binary');

    const huge = await c.post('/v1/uploads', { fileName: 'big.zip', byteLength: 5 * 1024 * 1024 });
    assert.equal(huge.status, 400);
    assert.equal(huge.body.error, 'upload_too_large');

    const cancelled = await c.del(`/v1/uploads/${upload.id}`);
    assert.equal(UploadView.parse(cancelled.body).status, 'cancelled');
    assert.equal((await putPart(upload.id, 1, file.subarray(CHUNK, 2 * CHUNK))).body.error, 'upload_not_receiving');
  });

  test('a file whose SHA-256 is not the one announced fails, and says so', async () => {
    const file = new Uint8Array(randomBytes(CHUNK + 5));
    const upload = await send(file, { sha256: 'a'.repeat(64) });
    const started = UploadView.parse((await c.post(`/v1/uploads/${upload.id}/complete`, {})).body);
    await runner.drain();
    const failed = await jobOf(started.jobId!);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error?.code, 'sha256_mismatch');
    assert.equal(failed.attempts, 1, 'a failure no retry can fix is not retried');
    const after = UploadView.parse((await c.get(`/v1/uploads/${upload.id}`)).body);
    assert.equal(after.status, 'failed');
    assert.match(after.error ?? '', /SHA-256 differs/);
  });

  test('a job that fails is retried after a backoff; one that keeps failing stops after its attempts', async () => {
    assert.deepEqual([1, 2, 3, 10].map(backoffSeconds), [5, 10, 20, 600]);
    const identity = await ownerContext();
    let calls = 0;
    runner.register('test.flaky', 'read', async () => {
      calls++;
      if (calls === 1) throw new Error('network hiccup');
      return { ok: true };
    });
    const queued = await enqueueJob(api!.db.orm, identity, 'test.flaky', {});
    await runner.drain();
    let row = (await api!.db.orm.select().from(job).where(eq(job.id, queued.id)))[0]!;
    assert.equal(row.status, 'queued');
    assert.equal(row.attempts, 1);
    // An unexpected error is kept by its class only, never its message (jobs-error-text.api.test.ts).
    assert.deepEqual(row.error, { code: 'job_error', message: 'An unexpected error stopped this work (Error).' });
    assert.ok(row.runAfter.getTime() > Date.now(), 'waits before the next attempt');
    await api!.db.orm.update(job).set({ runAfter: sql`now()` }).where(eq(job.id, queued.id));
    await runner.drain();
    row = (await api!.db.orm.select().from(job).where(eq(job.id, queued.id)))[0]!;
    assert.equal(row.status, 'succeeded');
    assert.equal(row.attempts, 2);
    assert.deepEqual(row.result, { ok: true });

    runner.register('test.broken', 'read', async () => {
      throw new Error('always');
    });
    const broken = await enqueueJob(api!.db.orm, identity, 'test.broken', {}, { maxAttempts: 2 });
    for (let i = 0; i < 2; i++) {
      await api!.db.orm.update(job).set({ runAfter: sql`now()` }).where(eq(job.id, broken.id));
      await runner.drain();
    }
    row = (await api!.db.orm.select().from(job).where(eq(job.id, broken.id)))[0]!;
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 2);

    runner.register('test.refused', 'read', async () => {
      throw new JobFailed('bad_input', 'cannot be done');
    });
    const refused = await enqueueJob(api!.db.orm, identity, 'test.refused', {});
    await runner.drain();
    assert.deepEqual((await jobOf(refused.id)).error, { code: 'bad_input', message: 'cannot be done' });
  });

  test('a queued job is cancelled at once; a running one stops at its next step', async () => {
    const identity = await ownerContext();
    let steps = 0;
    runner.register('test.steps', 'read', async run => {
      for (let i = 0; i < 5; i++) {
        steps++;
        await run.progress(i + 1, 5, `step ${i + 1}`);
        if (i === 1) await c.post(`/v1/jobs/${run.job.id}/cancel`, {});
        if (await run.cancelled()) throw new JobCancelled();
      }
      return {};
    });
    const waiting = await enqueueJob(api!.db.orm, identity, 'test.steps', {});
    const cancelled = await c.post(`/v1/jobs/${waiting.id}/cancel`, {});
    assert.equal(JobView.parse(cancelled.body).status, 'cancelled');
    await runner.drain();
    assert.equal(steps, 0, 'a cancelled job never runs');

    const running = await enqueueJob(api!.db.orm, identity, 'test.steps', {});
    await runner.drain();
    const view = await jobOf(running.id);
    assert.equal(view.status, 'cancelled');
    assert.equal(steps, 2, 'it stopped after the step where cancelling was asked');
    assert.deepEqual(view.progress, { done: 2, total: 5, message: 'step 2' });
  });

  test('a job whose runner went away is taken over once its lease lapses; two runners never run one job at once', async () => {
    const identity = await ownerContext();
    let runs = 0;
    runner.register('test.once', 'read', async () => {
      runs++;
      await new Promise(resolve => setTimeout(resolve, 200));
      return {};
    });
    const lapsed = await enqueueJob(api!.db.orm, identity, 'test.once', {});
    await api!.db.orm.update(job).set({ status: 'running', leaseOwner: 'runner-gone', leaseUntil: sql`now() - interval '1 second'`, attempts: 1 })
      .where(eq(job.id, lapsed.id));
    await runner.drain();
    assert.equal((await jobOf(lapsed.id)).status, 'succeeded');
    assert.equal(runs, 1);

    const second = new JobRunner(api!.db, api!.settings);
    second.register('test.once', 'read', async () => {
      runs++;
      await new Promise(resolve => setTimeout(resolve, 200));
      return {};
    });
    const one = await enqueueJob(api!.db.orm, identity, 'test.once', {});
    await Promise.all([runner.runOnce(), second.runOnce()]);
    assert.equal(runs, 2, 'exactly one of the two runners ran it');
    assert.equal((await jobOf(one.id)).status, 'succeeded');
  });

  test('a job runs as the actor who asked: a revoked token stops its jobs, and people see only their own jobs', async () => {
    const identity = await ownerContext();
    const token = (await api!.db.orm.insert(actor).values({
      id: newId(), workspaceId: identity.workspace.id, kind: 'agent_token', displayName: 'Job test token', authority: null, details: { scopes: ['read', 'propose'] },
    }).returning())[0]!;
    const asToken = { actor: token, workspace: identity.workspace, requestId: 'job-token' };
    runner.register('test.token', 'propose', async () => ({ ran: true }));
    const mine = await enqueueJob(api!.db.orm, asToken, 'test.token', {});
    const jobs = api!.app.get(JobsService);
    assert.deepEqual((await jobs.list(asToken, { limit: 50 })).map(j => j.id), [mine.id], 'a token sees only its own jobs');
    assert.ok((await jobs.list(identity, { limit: 200 })).some(j => j.id === mine.id), 'the owner sees every job');

    await api!.db.orm.update(actor).set({ revokedAt: new Date() }).where(eq(actor.id, token.id));
    await runner.drain();
    const view = await jobs.get(identity, mine.id);
    assert.equal(view.status, 'failed');
    assert.equal(view.error?.code, 'actor_revoked');
  });
});
