// A job's `error` describes why it failed or why it is being retried, never a job that then succeeded or was cancelled
// (ADR-0017). The retry path keeps the failure of the last attempt while the job waits; a later attempt that works, or a
// cancel, must not leave that failure on the finished job for GET /v1/jobs/:id to show.
// Real PostgreSQL on a fresh database; the runner is driven by hand (drain), as in jobs-uploads.api.test.ts.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { JobView } from '@poii/contracts';
import { eq, sql } from 'drizzle-orm';
import type { RequestContext } from '../src/common/request-context.js';
import { job } from '../src/db/schema/index.js';
import { enqueueJob, JobCancelled, JobRunner } from '../src/jobs/job-runner.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

/** What an unexpected error leaves on a job: its class only (jobs-error-text.api.test.ts). */
const RETRY_ERROR = { code: 'job_error', message: 'An unexpected error stopped this work (Error).' };

describe('a job that failed once and then finished keeps no error (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let c: Client;
  let runner: JobRunner;
  let identity: RequestContext;

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url);
    c = client(api.base);
    runner = api.app.get(JobRunner);
    identity = { ...(await api.ports.identity.resolve({ headers: {} })), requestId: 'job-error-cleared' };
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  /** The job as GET /v1/jobs/:id answers it. */
  const view = async (id: string) => {
    const r = await c.get(`/v1/jobs/${id}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return JobView.parse(r.body);
  };
  /** Makes a job waiting for its retry due now, so the next drain runs it. */
  const dueNow = (id: string) => api!.db.orm.update(job).set({ runAfter: sql`now()` }).where(eq(job.id, id));
  /** Enqueues a job of `kind` and runs its first attempt, which fails and leaves it queued with the retry error. */
  async function failedOnce(kind: string) {
    const queued = await enqueueJob(api!.db.orm, identity, kind, {});
    await runner.drain();
    const waiting = await view(queued.id);
    assert.equal(waiting.status, 'queued', JSON.stringify(waiting));
    assert.equal(waiting.attempts, 1);
    assert.deepEqual(waiting.error, RETRY_ERROR, 'while it waits for its retry, the job shows why the last attempt failed');
    return queued;
  }

  test('a job that throws once and then works ends succeeded with no error', async () => {
    let calls = 0;
    runner.register('test.once-then-works', 'read', async () => {
      calls++;
      if (calls === 1) throw new Error('network hiccup');
      return { ok: true };
    });
    const queued = await failedOnce('test.once-then-works');

    await dueNow(queued.id);
    await runner.drain();
    const done = await view(queued.id);
    assert.equal(done.status, 'succeeded', JSON.stringify(done));
    assert.equal(done.attempts, 2);
    assert.deepEqual(done.result, { ok: true });
    assert.equal(done.error, null, 'a succeeded job carries no error');
    assert.equal(calls, 2);
    const row = (await api!.db.orm.select().from(job).where(eq(job.id, queued.id)))[0]!;
    assert.equal(row.error, null, 'the row keeps no error either');
  });

  test('a job waiting for its retry that is cancelled ends cancelled with no error', async () => {
    let calls = 0;
    runner.register('test.fails-then-waits', 'read', async () => {
      calls++;
      throw new Error('network hiccup');
    });
    const queued = await failedOnce('test.fails-then-waits');

    const cancelled = await c.post(`/v1/jobs/${queued.id}/cancel`, {});
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    const answer = JobView.parse(cancelled.body);
    assert.equal(answer.status, 'cancelled');
    assert.equal(answer.error, null, 'the cancel answer shows no earlier failure');
    await dueNow(queued.id);
    await runner.drain();
    const stopped = await view(queued.id);
    assert.equal(stopped.status, 'cancelled');
    assert.equal(stopped.error, null, 'a cancelled job carries no error');
    assert.equal(calls, 1, 'a cancelled job is not run again');
  });

  test('a job whose retry is stopped by a cancel while it runs ends cancelled with no error', async () => {
    let calls = 0;
    runner.register('test.fails-then-cancelled', 'read', async run => {
      calls++;
      if (calls === 1) throw new Error('network hiccup');
      const asked = await c.post(`/v1/jobs/${run.job.id}/cancel`, {});
      assert.equal(JobView.parse(asked.body).cancelRequested, true);
      if (await run.cancelled()) throw new JobCancelled();
      return { ok: true };
    });
    const queued = await failedOnce('test.fails-then-cancelled');

    await dueNow(queued.id);
    await runner.drain();
    const stopped = await view(queued.id);
    assert.equal(stopped.status, 'cancelled', JSON.stringify(stopped));
    assert.equal(stopped.attempts, 2);
    assert.equal(stopped.error, null, 'a cancelled job carries no error');
  });

  test('a job that keeps failing still ends failed with the error of its last attempt', async () => {
    runner.register('test.always-fails', 'read', async () => {
      throw new Error('always');
    });
    const queued = await enqueueJob(api!.db.orm, identity, 'test.always-fails', {}, { maxAttempts: 2 });
    for (let i = 0; i < 2; i++) {
      await dueNow(queued.id);
      await runner.drain();
    }
    const failed = await view(queued.id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.attempts, 2);
    assert.deepEqual(failed.error, RETRY_ERROR);
  });
});
