// The API's other background loops on a database out of reach for a moment: the passage backfill (ADR-0015 §8) and the
// AI result sweep (ADR-0018 §6). A failure is logged and reported without the query or its parameters, never becomes an
// unhandled rejection (which would end the API process), and the work is tried again: the backfill after a wait, the
// sweep on its next run. Real PostgreSQL on a fresh database; only the failing calls are stand-ins.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { SourceView } from '@poii/contracts';
import { DrizzleQueryError, eq, inArray } from 'drizzle-orm';
import type { Db } from '../src/db/client.js';
import { sourcePassage, sourceRevision } from '../src/db/schema/index.js';
import type { ErrorReporter } from '../src/error-tracking/reporter.js';
import { AiResultExpiry } from '../src/modules/ai/ai-result-expiry.service.js';
import { PassageIndexer } from '../src/modules/sources/passage-indexer.service.js';
import { client, createFreshDatabase, nonce, skipIntegration, startApi, type TestApi } from './helpers.js';

const CANARY = 'canary-91bd';

/** What pg-pool throws when no connection comes in time, wrapped as drizzle wraps it: the query and its parameters in the message. */
const timeout = () => new DrizzleQueryError(`SELECT 1 /* ${CANARY} */`, [`param-${CANARY}`], new Error('Connection terminated due to connection timeout'));

/** A query builder whose every step returns itself and which, awaited, fails. */
function failingQuery(): unknown {
  const error = timeout();
  const chain: unknown = new Proxy({}, {
    get: (_target, prop) => (prop === 'then'
      ? (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.reject(error).then(resolve, reject)
      : () => chain),
  });
  return chain;
}

type Method = 'select' | 'delete' | 'transaction';

/** The real database, with the named calls made to fail the next `n` times. */
function flaky(real: Db) {
  const fail: Record<Method, number> = { select: 0, delete: 0, transaction: 0 };
  const orm = Object.create(real.orm) as Record<Method, unknown>;
  for (const method of ['select', 'delete'] as const) {
    orm[method] = (...args: unknown[]) => {
      if (fail[method] > 0) {
        fail[method]--;
        return failingQuery();
      }
      return (real.orm[method] as (...a: unknown[]) => unknown).apply(real.orm, args);
    };
  }
  orm.transaction = (...args: unknown[]) => {
    if (fail.transaction > 0) {
      fail.transaction--;
      return Promise.reject(timeout());
    }
    return (real.orm.transaction as (...a: unknown[]) => unknown).apply(real.orm, args);
  };
  return { db: { ...real, orm: orm as unknown as Db['orm'] }, fail };
}

async function until(what: string, check: () => Promise<boolean> | boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

describe('background loops on a database out of reach (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let unhandled: unknown[];
  let logged: Array<Record<string, unknown>>;
  let reported: Array<{ kind: string; code: string }>;
  let reporter: ErrorReporter;
  const log = (event: Record<string, unknown>) => logged.push(event);
  const onUnhandled = (reason: unknown) => unhandled.push(reason);

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url);
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  beforeEach(() => {
    unhandled = [];
    logged = [];
    reported = [];
    reporter = { captureJob: (_error: unknown, facts: { kind: string; code: string }) => reported.push(facts) } as unknown as ErrorReporter;
    process.on('unhandledRejection', onUnhandled);
  });

  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
  });

  const assertNoQueryText = () => {
    for (const event of logged) {
      const line = JSON.stringify(event);
      assert.ok(!line.includes(CANARY), `a log line holds the query or its parameters: ${line}`);
      assert.ok(!line.includes('Connection terminated'), `a log line holds an error message: ${line}`);
    }
  };

  /** A source whose revision is not indexed yet, as one stored before passages existed. */
  async function unindexedRevision(): Promise<string> {
    const made = await client(api!.base).post('/v1/sources', { kind: 'paste', title: 'Backfill retry', content: `Backfill retry ${nonce()}\n\nThe heron nests by the pond.\n` });
    assert.equal(made.status, 201);
    const revisionId = SourceView.parse(made.body).currentRevision.id;
    await api!.db.orm.delete(sourcePassage).where(eq(sourcePassage.revisionId, revisionId));
    await api!.db.orm.update(sourceRevision).set({ normalisedSha256: null }).where(eq(sourceRevision.id, revisionId));
    return revisionId;
  }
  const indexed = async (revisionId: string) =>
    (await api!.db.orm.select({ hash: sourceRevision.normalisedSha256 }).from(sourceRevision).where(inArray(sourceRevision.id, [revisionId])))[0]?.hash != null;

  test('a passage backfill that fails is logged and reported, never an unhandled rejection, and tried again until it finishes', async () => {
    const revisionId = await unindexedRevision();
    const { db: flakyDb, fail } = flaky(api!.db);
    const indexer = new PassageIndexer(flakyDb, reporter);
    indexer.retryMs = 30;
    fail.select = 1;
    try {
      assert.equal(await indexer.start(log), null, 'the first run could not read');
      assert.equal(await indexed(revisionId), false);
      await until('the retry to index the revision', () => indexed(revisionId));
      await until('the retry to finish', () => logged.some(e => e.event === 'passages.backfill.finished'));
    } finally {
      await indexer.onApplicationShutdown();
    }
    assert.deepEqual(unhandled, [], 'no unhandled rejection');
    assert.deepEqual(logged.find(e => e.event === 'passages.backfill.failed'),
      { event: 'passages.backfill.failed', retryInMs: 30, error: 'DrizzleQueryError' });
    assert.deepEqual(reported, [{ kind: 'passages.backfill', code: 'backfill_failed' }]);
    assertNoQueryText();
  });

  test('a backfill that fails during shutdown is not tried again', async () => {
    const { db: flakyDb, fail } = flaky(api!.db);
    const indexer = new PassageIndexer(flakyDb, reporter);
    indexer.retryMs = 30;
    fail.select = 1;
    const run = indexer.start(log);
    await indexer.onApplicationShutdown();
    assert.equal(await run, null);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.deepEqual(logged.map(e => e.event), ['passages.backfill.failed'], 'no second run');
    assert.deepEqual(unhandled, []);
  });

  test('a revision the backfill cannot write is logged without the query, its parameters or the text', async () => {
    const revisionId = await unindexedRevision();
    const { db: flakyDb, fail } = flaky(api!.db);
    const indexer = new PassageIndexer(flakyDb, reporter);
    fail.transaction = 1;
    try {
      const result = await indexer.start(log);
      assert.equal(result?.failed, 1);
    } finally {
      await indexer.onApplicationShutdown();
    }
    assert.deepEqual(logged.find(e => e.event === 'passages.backfill.revision_failed'),
      { event: 'passages.backfill.revision_failed', revisionId, error: 'DrizzleQueryError' });
    assert.deepEqual(unhandled, []);
    assertNoQueryText();
  });

  test('an AI result sweep that fails is logged and reported, never an unhandled rejection, and the next sweep runs', async () => {
    const { db: flakyDb, fail } = flaky(api!.db);
    const expiry = new AiResultExpiry(flakyDb, reporter);
    fail.delete = 1;
    try {
      expiry.start(log);
      assert.equal(await expiry.sweep(new Date(), log), null, 'the sweep at start failed');
      assert.equal(await expiry.sweep(new Date(), log), 0, 'the next sweep ran');
    } finally {
      await expiry.onApplicationShutdown();
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(unhandled, [], 'no unhandled rejection');
    assert.deepEqual(logged, [{ event: 'ai.results.expiry_failed', error: 'DrizzleQueryError' }]);
    assert.deepEqual(reported, [{ kind: 'ai.results.expiry', code: 'expiry_failed' }]);
    assertNoQueryText();
  });
});
