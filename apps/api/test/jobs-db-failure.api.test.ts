// ADR-0017 on a database that is out of reach for a moment (a busy machine, a restart, a network blip): the job
// runner's tick catches the failure, logs and reports it without the query or its parameters, and the next tick tries
// again; nothing becomes an unhandled rejection, which would end the API process. The lease rules still hold: a job
// claimed before the failure is taken over once its lease lapses, and never run twice at once. Real PostgreSQL on a
// fresh database; only the failing calls are stand-ins, wrapped around the real ones.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { DrizzleQueryError, eq, sql } from 'drizzle-orm';
import type { Db } from '../src/db/client.js';
import { job } from '../src/db/schema/index.js';
import type { ErrorReporter } from '../src/error-tracking/reporter.js';
import { HealthController } from '../src/health.controller.js';
import { enqueueJob, JobRunner, type JobRow } from '../src/jobs/job-runner.js';
import { createFreshDatabase, skipIntegration, startApi, type TestApi } from './helpers.js';

const CANARY = 'canary-7f3a';

/** What pg-pool throws when no connection comes in time, wrapped as drizzle wraps it: the query and its parameters in the message. */
const timeout = () => new DrizzleQueryError(
  `UPDATE job SET status = 'running' /* ${CANARY} */`, [`param-${CANARY}`], new Error('Connection terminated due to connection timeout'),
);

/** The real database, with `execute` and `update` made to fail the next `n` times. */
function flaky(real: Db) {
  const fail = { execute: 0, executeAfter: 0, update: 0 };
  const orm = Object.create(real.orm) as Db['orm'];
  orm.execute = (async (query: Parameters<Db['orm']['execute']>[0]) => {
    if (fail.execute > 0) {
      fail.execute--;
      throw timeout();
    }
    const result = await real.orm.execute(query);
    if (fail.executeAfter > 0) {
      // The statement ran and committed; only its answer was lost on the way back.
      fail.executeAfter--;
      throw timeout();
    }
    return result;
  }) as Db['orm']['execute'];
  orm.update = ((table: typeof job) => {
    if (fail.update > 0) {
      fail.update--;
      return { set: () => ({ where: () => Promise.reject(timeout()) }) };
    }
    return real.orm.update(table);
  }) as unknown as Db['orm']['update'];
  return { db: { ...real, orm }, fail };
}

async function until(what: string, check: () => Promise<boolean> | boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

describe('the job runner on a database out of reach (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let unhandled: unknown[];
  let warned: string[];
  let reported: Array<{ kind: string; code: string }>;
  let reporter: ErrorReporter;
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  const warn = console.warn;
  const info = console.info;

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url, { POII_JOBS_POLL_MS: '50' });
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  beforeEach(() => {
    unhandled = [];
    warned = [];
    reported = [];
    reporter = { captureJob: (_error: unknown, facts: { kind: string; code: string }) => reported.push(facts) } as unknown as ErrorReporter;
    process.on('unhandledRejection', onUnhandled);
    console.warn = (line: unknown) => warned.push(String(line));
    console.info = () => undefined;
  });

  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
    console.warn = warn;
    console.info = info;
  });

  const rowOf = async (id: string): Promise<JobRow> => (await api!.db.orm.select().from(job).where(eq(job.id, id)))[0]!;
  const events = () => warned.flatMap(line => {
    try {
      return [JSON.parse(line) as Record<string, unknown>];
    } catch {
      return [];
    }
  });
  const assertNoQueryText = () => {
    for (const line of warned) {
      assert.ok(!line.includes(CANARY), `a log line holds the query or its parameters: ${line}`);
      assert.ok(!line.includes('Connection terminated'), `a log line holds an error message: ${line}`);
    }
  };

  test('a claim that fails is logged and reported, never an unhandled rejection, and the next tick claims and runs the job', async () => {
    const identity = { ...(await api!.ports.identity.resolve({ headers: {} })), requestId: 'job-db-failure' };
    const { db: flakyDb, fail } = flaky(api!.db);
    const runner = new JobRunner(flakyDb, api!.settings, reporter);
    let runs = 0;
    runner.register('test.blip', 'read', async () => {
      runs++;
      return {};
    });
    const queued = await enqueueJob(api!.db.orm, identity, 'test.blip', {});
    fail.execute = 1;
    try {
      runner.start();
      await until('the job to succeed', async () => (await rowOf(queued.id)).status === 'succeeded');
    } finally {
      await runner.onModuleDestroy();
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(unhandled, [], 'no unhandled rejection');
    assert.equal(runs, 1);
    assert.equal((await rowOf(queued.id)).attempts, 1, 'the failed claim took nothing');
    assert.deepEqual(events().filter(e => e.event === 'job.runner.tick_failed'), [{ event: 'job.runner.tick_failed', error: 'DrizzleQueryError' }]);
    assert.deepEqual(reported, [{ kind: 'job.runner', code: 'tick_failed' }]);
    assertNoQueryText();
  });

  test('a claim whose answer is lost holds the job under its lease; it is taken over once the lease lapses and runs once', async () => {
    const identity = { ...(await api!.ports.identity.resolve({ headers: {} })), requestId: 'job-db-failure' };
    const { db: flakyDb, fail } = flaky(api!.db);
    const runner = new JobRunner(flakyDb, api!.settings, reporter);
    let runs = 0;
    runner.register('test.lost', 'read', async () => {
      runs++;
      return {};
    });
    const queued = await enqueueJob(api!.db.orm, identity, 'test.lost', {});
    fail.executeAfter = 1;
    try {
      runner.start();
      await until('the failed claim', () => events().some(e => e.event === 'job.runner.tick_failed'));
      const held = await rowOf(queued.id);
      assert.equal(held.status, 'running', 'the claim committed');
      assert.ok(held.leaseOwner);
      await new Promise(resolve => setTimeout(resolve, 400)); // several ticks
      assert.equal(runs, 0, 'no tick runs a job whose lease has not lapsed');
      await api!.db.orm.update(job).set({ leaseUntil: sql`now() - interval '1 second'` }).where(eq(job.id, queued.id));
      await until('the job to succeed', async () => (await rowOf(queued.id)).status === 'succeeded');
    } finally {
      await runner.onModuleDestroy();
    }
    assert.deepEqual(unhandled, [], 'no unhandled rejection');
    assert.equal(runs, 1, 'run once');
    assert.equal((await rowOf(queued.id)).attempts, 2, 'the lost claim counts as an attempt, as a lapsed lease always does');
    assertNoQueryText();
  });

  test('a job whose run and whose failure record both fail on the database keeps its lease, and is taken over once it lapses', async () => {
    const identity = { ...(await api!.ports.identity.resolve({ headers: {} })), requestId: 'job-db-failure' };
    const { db: flakyDb, fail } = flaky(api!.db);
    const runner = new JobRunner(flakyDb, api!.settings, reporter);
    let runs = 0;
    let running = 0;
    let overlapped = false;
    runner.register('test.midway', 'read', async () => {
      runs++;
      running++;
      overlapped ||= running > 1;
      try {
        if (runs === 1) {
          fail.update = 1; // the failure path's own write fails too
          throw timeout();
        }
        return {};
      } finally {
        running--;
      }
    });
    const queued = await enqueueJob(api!.db.orm, identity, 'test.midway', {});
    try {
      runner.start();
      await until('the failed tick', () => events().some(e => e.event === 'job.runner.tick_failed'));
      const held = await rowOf(queued.id);
      assert.equal(held.status, 'running', 'neither retried nor failed: the failure could not be recorded');
      assert.ok(held.leaseOwner, 'still under the lease');
      assert.ok(held.leaseUntil && held.leaseUntil.getTime() > Date.now(), 'the lease has not lapsed yet');
      await new Promise(resolve => setTimeout(resolve, 400));
      assert.equal(runs, 1, 'not run again while the lease holds');
      await api!.db.orm.update(job).set({ leaseUntil: sql`now() - interval '1 second'` }).where(eq(job.id, queued.id));
      await until('the job to succeed', async () => (await rowOf(queued.id)).status === 'succeeded');
    } finally {
      await runner.onModuleDestroy();
    }
    assert.deepEqual(unhandled, [], 'no unhandled rejection');
    assert.equal(runs, 2);
    assert.equal(overlapped, false, 'never two runs at once');
    const logged = events();
    assert.ok(logged.some(e => e.event === 'job.retry' && e.jobId === queued.id), 'the job failure itself is still logged first');
    assert.deepEqual(logged.filter(e => e.event === 'job.runner.tick_failed'), [{ event: 'job.runner.tick_failed', error: 'DrizzleQueryError' }]);
    assertNoQueryText();
  });

  test('a failed heartbeat and a failed hand-back on shutdown are logged and reported; neither rejects', async () => {
    const { db: flakyDb, fail } = flaky(api!.db);
    const runner = new JobRunner(flakyDb, api!.settings, reporter);
    runner.register('test.blip', 'read', async () => ({}));
    const row = { id: 'job-heartbeat', kind: 'test.blip' } as JobRow;
    const internals = runner as unknown as { renew(row: JobRow): Promise<void>; current: string | null };
    fail.update = 1;
    await internals.renew(row);
    internals.current = 'job-shutdown';
    fail.update = 1;
    await runner.onModuleDestroy();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(unhandled, [], 'no unhandled rejection');
    assert.deepEqual(events(), [
      { event: 'job.lease.renew_failed', jobId: 'job-heartbeat', kind: 'test.blip', error: 'DrizzleQueryError' },
      { event: 'job.lease.release_failed', jobId: 'job-shutdown', error: 'DrizzleQueryError' },
    ]);
    assert.deepEqual(reported, [{ kind: 'test.blip', code: 'lease_renew_failed' }, { kind: 'job.runner', code: 'lease_release_failed' }]);
  });

  test('shutdown still waits for the job that is running', async () => {
    const identity = { ...(await api!.ports.identity.resolve({ headers: {} })), requestId: 'job-db-failure' };
    const runner = new JobRunner(api!.db, api!.settings, reporter);
    let started = false;
    runner.register('test.slow', 'read', async () => {
      started = true;
      await new Promise(resolve => setTimeout(resolve, 300));
      return {};
    });
    const queued = await enqueueJob(api!.db.orm, identity, 'test.slow', {});
    runner.start();
    await until('the job to start', () => started);
    await runner.onModuleDestroy();
    assert.equal((await rowOf(queued.id)).status, 'succeeded', 'finished before shutdown returned');
    assert.deepEqual(unhandled, []);
  });
});

describe('readiness while the database is out of reach', () => {
  test('answers 503 while a query fails and 200 again once one works: every check asks the database', async () => {
    let down = true;
    const db = { pool: { query: async () => { if (down) throw timeout(); return { rows: [] }; } } } as unknown as Db;
    const health = new HealthController({ version: 'test', aiEnabled: false } as never, db, {} as never);
    const answer = async () => {
      let status = 200;
      let body: unknown;
      type Res = { setHeader(): Res; status(code: number): Res; json(b: unknown): Res };
      const res: Res = { setHeader: () => res, status: code => { status = code; return res; }, json: b => { body = b; return res; } };
      await health.ready(res);
      return { status, body };
    };
    assert.deepEqual(await answer(), { status: 503, body: { status: 'unavailable', version: 'test' } });
    down = false;
    assert.deepEqual(await answer(), { status: 200, body: { status: 'ready', version: 'test', aiEnabled: false } });
  });
});
