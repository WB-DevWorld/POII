// ADR-0015 targets, search speed, at a tiny size (20 sources, about 1 MB) on a fresh, migrated database: the
// synthetic workspace is written to the tables and indexes an import writes, refuses a database that already has a
// workspace, and the speed run searches it through the real HTTP API with every expectation of its query set met.
// The full size (2,000 sources, 1 GB) never runs here: docs/runbooks/search-speed.md.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { createDb, type Db } from '../src/db/client.js';
import { instanceInfo } from '../src/db/schema/index.js';
import { measureSearchSpeed } from '../src/ops/search-speed.js';
import { fillSyntheticWorkspace, readMarker, SYNTHETIC_MARKER_KEY, type FillResult } from '../src/ops/synthetic-workspace.js';
import { createFreshDatabase, skipIntegration } from './helpers.js';

describe('synthetic workspace and search speed, tiny', { skip: skipIntegration }, () => {
  let database: { url: string; drop: () => Promise<void> };
  let db: Db;
  let filled: FillResult;

  before(async () => {
    database = await createFreshDatabase();
    db = createDb(database.url, 2);
    filled = await fillSyntheticWorkspace(database.url, { sources: 20, mb: 1, seed: 'tiny', workers: 2 });
  });

  after(async () => {
    await db?.close();
    await database?.drop();
  });

  test('writes sources, revisions, passages, identifiers, arrivals and records as an import would', async () => {
    const count = async (query: string) => Number((await db.pool.query<{ n: string }>(query)).rows[0]!.n);
    assert.equal(await count('SELECT count(*) AS n FROM source'), 20);
    assert.equal(filled.sources, 20);
    assert.equal(await count('SELECT count(*) AS n FROM source_revision'), filled.revisions);
    assert.equal(await count('SELECT count(*) AS n FROM source_passage'), filled.passages);
    assert.equal(await count('SELECT count(*) AS n FROM record'), filled.records);
    assert.equal(await count('SELECT count(*) AS n FROM record_evidence'), filled.records);
    assert.ok(await count('SELECT count(*) AS n FROM record WHERE stated_name IS NOT NULL') > 0, 'some carry a name as written in the source');
    assert.equal(await count('SELECT count(*) AS n FROM source_arrival'), filled.revisions);
    assert.equal(await count('SELECT count(*) AS n FROM source WHERE NOT ai_allowed'), filled.neverSend);
    // Every revision is indexed as at creation: its normalised hash and its passages are there.
    assert.equal(await count('SELECT count(*) AS n FROM source_revision WHERE normalised_sha256 IS NULL'), 0);
    assert.equal(await count(`SELECT count(*) AS n FROM source_revision r
      WHERE NOT EXISTS (SELECT 1 FROM source_passage p WHERE p.revision_id = r.id)`), 0);
    assert.equal(await count('SELECT count(*) AS n FROM source_passage WHERE search_vector IS NULL'), 0);
    assert.ok(await count("SELECT count(*) AS n FROM source_passage WHERE kind = 'message'") > 0);
    // About the size asked for (1 MB of current text).
    assert.ok(filled.currentTextBytes > 900_000 && filled.currentTextBytes < 1_300_000, `${filled.currentTextBytes} bytes`);
    // One workspace, the local-owner one, with the two assistant actors of imported conversations.
    assert.equal(await count('SELECT count(*) AS n FROM workspace'), 1);
    assert.equal(await count("SELECT count(*) AS n FROM actor WHERE kind = 'ai_assistant'"), 2);
    assert.equal((await readMarker(db))?.state, 'complete');
  });

  test('refuses a database that already has a workspace', async () => {
    await assert.rejects(
      fillSyntheticWorkspace(database.url, { sources: 2, mb: 0.1, seed: 'again', workers: 1 }),
      /already has a workspace/,
    );
    assert.equal(Number((await db.pool.query<{ n: string }>('SELECT count(*) AS n FROM source')).rows[0]!.n), 20);
  });

  test('a speed run searches through the HTTP API and every expectation of its query set holds', async () => {
    const report = await measureSearchSpeed(database.url, { port: 0, rounds: 1, explain: 1 });
    assert.deepEqual(report.failures, []);
    assert.equal(report.overall.count, report.queries.length);
    assert.equal(report.workspace.sources, 20);
    for (const q of report.queries.filter(q => q.group === 'rare-name')) {
      assert.ok(q.sourceHits >= 1 && q.matchingSources === 1, `${q.q} finds its one source`);
    }
    for (const q of report.queries.filter(q => q.group === 'no-match')) assert.equal(q.sourceHits + q.recordHits, 0);
    const explained = report.queries.filter(q => q.plans);
    assert.equal(explained.length, 1);
    assert.match(explained[0]!.plans!.sources, /Execution Time/);
    assert.ok(report.overall.p95 > 0 && Number.isFinite(report.overall.max));
    assert.equal(report.context.searchRankLimit, 5_000);
    assert.ok(report.queries.every(q => !q.truncated), 'nothing is cut at 20 sources with the default limit');
  });

  test('a speed run with a low rank limit: common words are cut, a code name of one source is not', async () => {
    const report = await measureSearchSpeed(database.url, { port: 0, rounds: 1, explain: 1, rankLimit: 20 });
    assert.deepEqual(report.failures, [], 'every expectation of the query set still holds');
    assert.equal(report.context.searchRankLimit, 20);
    for (const q of report.queries.filter(q => q.group === 'common')) {
      assert.ok(q.truncated && (q.matchingPassages ?? 0) > 20, `${q.q}: ${q.matchingPassages} passages, cut`);
    }
    for (const q of report.queries.filter(q => q.group === 'rare-name')) assert.equal(q.truncated, false, q.q);
    assert.match(report.queries.find(q => q.plans)!.plans!.sources, /Limit/);
  });

  test('a speed run refuses a database without a complete synthetic workspace', async () => {
    const marker = (await readMarker(db))!;
    await db.orm.update(instanceInfo).set({ value: JSON.stringify({ ...marker, state: 'filling' }) }).where(eq(instanceInfo.key, SYNTHETIC_MARKER_KEY));
    try {
      await assert.rejects(measureSearchSpeed(database.url, { port: 0, rounds: 1, explain: 0 }), /no complete synthetic workspace/);
    } finally {
      await db.orm.execute(sql`UPDATE instance_info SET value = ${JSON.stringify(marker)} WHERE key = ${SYNTHETIC_MARKER_KEY}`);
    }
  });
});
