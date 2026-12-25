// How long PostgreSQL lets request work run (POII_DB_*, db/client.ts), on a fresh database with short limits: a slow
// statement, a wait for a lock and an idle transaction end as 503 database_timeout, the pool goes on working, and jobs
// and the routes marked as long work are not limited. Nothing is mocked: PostgreSQL itself stops the work.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, describe, test } from 'node:test';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { toErrorBody } from '../src/common/exception.filter.js';
import { config, DEFAULT_DB_LIMITS } from '../src/config.js';
import { createDb, limitSettings } from '../src/db/client.js';
import { longDatabaseWork } from '../src/db/long-work.js';
import { enqueueJob, JobRunner } from '../src/jobs/job-runner.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

const URL_BASE = 'postgres://poii:x@127.0.0.1:5432/poii';

test('the limits are 30 s, 25 s and 60 s unless POII_DB_* sets others; 0 turns one off', () => {
  const env = { DATABASE_URL: URL_BASE };
  assert.deepEqual(config(env).dbLimits, { statementMs: 30_000, lockMs: 25_000, idleTransactionMs: 60_000 });
  const set = config({ ...env, POII_DB_STATEMENT_TIMEOUT_MS: '5000', POII_DB_LOCK_TIMEOUT_MS: '0', POII_DB_IDLE_TRANSACTION_TIMEOUT_MS: '7000' }).dbLimits;
  assert.deepEqual(set, { statementMs: 5000, lockMs: 0, idleTransactionMs: 7000 });
  assert.deepEqual(limitSettings(URL_BASE, set, {}), { statement_timeout: 5000, idle_in_transaction_session_timeout: 7000 });
  for (const bad of ['-1', '1.5', 'soon', '3600001']) {
    assert.throws(() => config({ ...env, POII_DB_STATEMENT_TIMEOUT_MS: bad }), /Invalid POII_DB_STATEMENT_TIMEOUT_MS/, bad);
  }
});

test('a limit given in the connection options of PostgreSQL is left alone', () => {
  const names = (url: string, env = {}) => Object.keys(limitSettings(url, DEFAULT_DB_LIMITS, env));
  assert.deepEqual(names(`${URL_BASE}?options=${encodeURIComponent('-c statement_timeout=5000')}`), ['lock_timeout', 'idle_in_transaction_session_timeout']);
  assert.deepEqual(names(URL_BASE, { PGOPTIONS: '--lock-timeout=1s' }), ['statement_timeout', 'idle_in_transaction_session_timeout']);
});

describe('database time limits (integration, fresh database)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi | undefined;
  let c: Client;
  const limits = { POII_DB_STATEMENT_TIMEOUT_MS: '700', POII_DB_LOCK_TIMEOUT_MS: '300', POII_DB_IDLE_TRANSACTION_TIMEOUT_MS: '400' };

  before(async () => {
    database = await createFreshDatabase();
    api = await startApi(database.url, limits);
    c = client(api.base);
  });
  after(async () => {
    await api?.close();
    await database?.drop();
  });

  const workspaceId = async () => (await api!.ports.identity.resolve({ headers: {} })).workspace.id;
  /** Holds one of POII's advisory locks from another connection while `work` runs. */
  async function whileLocked<T>(name: string, work: (release: () => Promise<unknown>) => Promise<T>): Promise<T> {
    const holder = new pg.Client({ connectionString: database!.url });
    await holder.connect();
    try {
      await holder.query('SELECT pg_advisory_lock(hashtext($1))', [`${name}:${await workspaceId()}`]);
      return await work(() => holder.query('SELECT pg_advisory_unlock_all()'));
    } finally {
      await holder.end();
    }
  }
  const assertTimeout = (error: unknown) => {
    const { status, body } = toErrorBody(error, 'r1');
    assert.equal(status, 503, String(error));
    assert.equal(body.error, 'database_timeout');
    return true;
  };

  test('a statement over the limit is stopped, and every connection of the pool answers afterwards', async () => {
    const slow = () => assert.rejects(api!.db.orm.execute(sql`SELECT pg_sleep(20)`), assertTimeout);
    await Promise.all(Array.from({ length: 4 }, slow));
    await assert.rejects(api!.db.pool.query('SELECT pg_sleep(20)'), assertTimeout);
    await assert.rejects(api!.db.orm.transaction(tx => tx.execute(sql`SELECT pg_sleep(20)`)), assertTimeout);
    const answers = await Promise.all(Array.from({ length: 8 }, () => c.get('/v1/projects')));
    assert.deepEqual([...new Set(answers.map(a => a.status))], [200]);
    assert.equal(api!.db.pool.waitingCount, 0);
  });

  test('a request that waits too long for a lock gets 503 database_timeout with Retry-After, is logged without its values, and works when sent again', async () => {
    const label = { kind: 'topic', name: 'Harbour quay value' };
    const lines: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    try {
      const refused = await whileLocked('poii.labels', () => c.post('/v1/labels', label));
      assert.equal(refused.status, 503, JSON.stringify(refused.body));
      assert.equal(refused.body.error, 'database_timeout');
      assert.deepEqual(Object.keys(refused.body).sort(), ['error', 'message', 'requestId']);
      assert.equal(refused.headers.get('retry-after'), '5');
    } finally {
      console.error = original;
    }
    const logged = lines.filter(line => line.includes('api.error'));
    assert.equal(logged.length, 1, lines.join('\n'));
    assert.match(logged[0]!, /55P03/);
    assert.doesNotMatch(lines.join('\n'), /Harbour|pg_advisory|poii\.labels/);
    assert.equal((await c.post('/v1/labels', label)).status, 201);
  });

  test('a transaction left idle too long is closed by PostgreSQL: its next query says so, and the pool goes on', async () => {
    await assert.rejects(api!.db.orm.transaction(async tx => {
      await tx.execute(sql`SELECT 1`);
      await sleep(900);
      await tx.execute(sql`SELECT 2`);
    }), assertTimeout);
    assert.equal((await c.get('/v1/projects')).status, 200);
  });

  test('a job runs longer than every request limit, and requests keep theirs meanwhile', async () => {
    const runner = api!.app.get(JobRunner);
    let seen: string | undefined;
    runner.register('test.slow', 'read', async () => {
      await api!.db.orm.transaction(async tx => {
        await tx.execute(sql`SELECT pg_sleep(1.2)`);
        await sleep(600);
        seen = (await tx.execute<{ statement_timeout: string }>(sql`SHOW statement_timeout`)).rows[0]!.statement_timeout;
      });
      return {};
    });
    const ctx = { ...(await api!.ports.identity.resolve({ headers: {} })), requestId: 'db-limits-test' };
    const queued = await enqueueJob(api!.db.orm, ctx, 'test.slow', {}, { maxAttempts: 1 });
    const running = runner.drain();
    await assert.rejects(api!.db.orm.execute(sql`SELECT pg_sleep(20)`), assertTimeout);
    await running;
    assert.equal((await c.get(`/v1/jobs/${queued.id}`)).body.status, 'succeeded');
    assert.equal(seen, '0');
  });

  test('a route marked as long work (a new source) waits for its lock beyond the request limits', async () => {
    const made = await whileLocked('poii.sources', async release => {
      const request = c.post('/v1/sources', { title: 'Waits its turn', kind: 'paste', content: 'A text that waits for another one.' });
      await sleep(1200);
      await release();
      return request;
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
  });

  test('a backup of the whole workspace is long work, on its route and as a job', async () => {
    const holder = new pg.Client({ connectionString: database!.url });
    await holder.connect();
    try {
      const locked = async <T>(work: () => Promise<T>) => {
        await holder.query('BEGIN; LOCK TABLE source_revision IN ACCESS EXCLUSIVE MODE');
        const answer = work();
        await sleep(1200);
        await holder.query('COMMIT');
        return answer;
      };
      assert.equal((await locked(() => c.post('/v1/backup'))).status, 200);
      const queued = await c.post('/v1/backups');
      assert.equal(queued.status, 202);
      await locked(() => api!.app.get(JobRunner).drain());
      assert.equal((await c.get(`/v1/jobs/${queued.body.id}`)).body.status, 'succeeded');
    } finally {
      await holder.end();
    }
  });

  test('a setting in the connection string wins, and a Db without limits (the command-line tools) has none', async () => {
    const show = async (db: ReturnType<typeof createDb>) => {
      const read = async () => (await db.pool.query<{ s: string; l: string }>("SELECT current_setting('statement_timeout') s, current_setting('lock_timeout') l")).rows[0]!;
      try {
        return [await read(), await longDatabaseWork(read)];
      } finally {
        await db.close();
      }
    };
    const inOptions = new URL(database!.url);
    inOptions.searchParams.set('options', '-c statement_timeout=5000');
    const asParameter = new URL(database!.url);
    asParameter.searchParams.set('statement_timeout', '6000');
    assert.deepEqual((await show(createDb(inOptions.toString(), 2, DEFAULT_DB_LIMITS)))[0], { s: '5s', l: '25s' });
    assert.deepEqual((await show(createDb(asParameter.toString(), 2, DEFAULT_DB_LIMITS)))[0], { s: '6s', l: '25s' });
    assert.deepEqual(await show(createDb(database!.url, 2)), [{ s: '0', l: '0' }, { s: '0', l: '0' }]);
    assert.deepEqual(await show(createDb(database!.url, 2, DEFAULT_DB_LIMITS)), [{ s: '30s', l: '25s' }, { s: '0', l: '0' }]);
  });
});
