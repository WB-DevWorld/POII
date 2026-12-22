// The owner's page budget, third batch (22 Dec 2026): pick-lists of at most 100. `GET /v1/labels?order=used` puts the
// most used labels first and `include=ancestors` adds the broader topics of those listed, so a picker can offer the 100
// most used and find the rest by words (`q`); `GET /v1/exports` is paged (50 by default, at most 100) and
// `view=summary` gives the manifest's lists as counts. Through the real HTTP API with sign-in on a fresh database.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { LabelView, SourceView } from '@poii/contracts';
import { session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, type TestApi } from './helpers.js';

describe('page budgets, third batch (integration, fresh database)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let c: Browserish;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
    c = session(api.base);
    assert.equal((await c.signIn()).status, 200);
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  async function ok<T = any>(reply: Promise<{ status: number; body: T }>, status = 200): Promise<T> {
    const r = await reply;
    assert.ok(r.status === status || (status === 200 && r.status === 201), `${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }

  test('labels by use: the most used first, then by name; ancestors of the topics listed come after', async () => {
    const t = nonce().slice(0, 6);
    const label = async (body: Record<string, unknown>) => LabelView.parse(await ok(c.post('/v1/labels', body)));
    const root = await label({ kind: 'topic', name: `aa root ${t}` });
    const mid = await label({ kind: 'topic', name: `aa mid ${t}`, parentLabelId: root.id });
    const leaf = await label({ kind: 'topic', name: `zz leaf ${t}`, parentLabelId: mid.id });
    const tag = await label({ kind: 'tag', name: `mm tag ${t}` });
    const sources = await Promise.all([1, 2, 3].map(async i =>
      SourceView.parse(await ok(c.post('/v1/sources', { kind: 'paste', title: `Use ${t} ${i}`, content: `Use ${i} ${t}\n` }), 201))));
    for (const s of sources) await ok(c.post('/v1/assignments', { labelId: leaf.id, target: { sourceId: s.id } }));
    await ok(c.post('/v1/assignments', { labelId: tag.id, target: { sourceId: sources[0]!.id } }));

    const byName = (await ok(c.get(`/v1/labels?q=${t}`))) as LabelView[];
    assert.deepEqual(byName.map(l => l.id), [mid.id, root.id, tag.id, leaf.id]);

    const used = (await ok(c.get(`/v1/labels?q=${t}&order=used`))) as LabelView[];
    assert.deepEqual(used.map(l => l.id), [leaf.id, tag.id, mid.id, root.id]);

    // Only the most used one is listed, then its broader topics, nearest first.
    const one = (await ok(c.get(`/v1/labels?q=${t}&order=used&limit=1&include=ancestors`))) as LabelView[];
    assert.deepEqual(one.map(l => l.id), [leaf.id, mid.id, root.id]);
    assert.equal(one[0]!.assignmentCount, 3);
    // Words matching only the leaf still bring its path.
    const leafOnly = (await ok(c.get(`/v1/labels?q=${encodeURIComponent(`zz leaf ${t}`)}&include=ancestors`))) as LabelView[];
    assert.deepEqual(leafOnly.map(l => l.id), [leaf.id, mid.id, root.id]);

    assert.equal((await c.get('/v1/labels?order=newest')).status, 400);
  });

  test('labels with include=rules: the labels rules add come along, archived ones too, once', async () => {
    const t = nonce().slice(0, 6);
    const label = async (name: string) => LabelView.parse(await ok(c.post('/v1/labels', { kind: 'tag', name })));
    const kept = await label(`ruled ${t}`);
    const gone = await label(`old ruled ${t}`);
    const other = await label(`plain ${t}`);
    for (const l of [kept, gone]) await ok(c.post('/v1/rules', { name: `Rule ${l.name}`, condition: { titleContains: `never ${t}` }, action: { labelId: l.id } }), 201);
    await ok(c.patch(`/v1/labels/${gone.id}`, { archived: true }));

    const listed = (await ok(c.get(`/v1/labels?q=${encodeURIComponent(`plain ${t}`)}&include=ancestors,rules`))) as LabelView[];
    const ids = listed.map(l => l.id);
    assert.equal(ids[0], other.id);
    assert.ok(ids.includes(kept.id) && ids.includes(gone.id));
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(listed.find(l => l.id === gone.id)!.archivedAt);
    assert.equal((await c.get('/v1/labels?include=everything')).status, 400);
  });

  test('exports: paged newest first, 50 by default, at most 100; summary gives lists as counts', async () => {
    const t = nonce().slice(0, 6);
    const s = SourceView.parse(await ok(c.post('/v1/sources', { kind: 'paste', title: `Pack ${t}`, content: `Pack ${t}\nWe decided.\n` }), 201));
    for (let i = 0; i < 3; i++) await ok(c.post('/v1/exports/context-pack', { destination: 'person', sourceIds: [s.id] }));

    const full = (await ok(c.get('/v1/exports'))) as Array<{ id: string; manifest: Record<string, unknown> }>;
    assert.ok(full.length >= 3 && full.length <= 50);
    assert.ok(Array.isArray(full[0]!.manifest.included));

    const summary = (await ok(c.get('/v1/exports?view=summary&limit=2'))) as Array<{ id: string; manifest: Record<string, unknown> }>;
    assert.deepEqual(summary.map(r => r.id), full.slice(0, 2).map(r => r.id));
    for (const [i, r] of summary.entries()) {
      const whole = full[i]!.manifest;
      assert.equal(r.manifest.included, (whole.included as unknown[]).length);
      assert.equal(r.manifest.excluded, (whole.excluded as unknown[]).length);
      assert.equal(r.manifest.recordCount, whole.recordCount);
      const sel = r.manifest.selection as Record<string, unknown>;
      assert.equal(sel.sourceIds, 1);
      assert.equal(sel.destination, 'person');
    }
    const second = (await ok(c.get('/v1/exports?view=summary&limit=2&offset=1'))) as Array<{ id: string }>;
    assert.equal(second[0]!.id, full[1]!.id);

    assert.equal((await c.get('/v1/exports?limit=101')).status, 400);
  });
});
