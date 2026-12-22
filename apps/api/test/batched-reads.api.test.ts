// The project API rules (14 Dec 2026) for the reads pages made once per row, through the real HTTP API on a fresh,
// migrated database: `GET /v1/links?sourceIds=` (a project's Connections), `GET /v1/sources?ids=` (an organising run's
// titles), `GET /v1/filings?sourceIds=` (Home's "Where you stopped") and `GET /v1/labels?ids=` (Rules naming archived or
// merged labels). Each gives in one call what the per-item reads gave, and keeps never-send material out in AI context
// as they do. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AI_CONTEXT_HEADER, LabelView, LinkView, ProjectView, SourceFiling, SourceView, WITHHELD_HEADER } from '@poii/contracts';
import { client, createFreshDatabase, nonce, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

describe('batched reads in place of one call per row (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let c: Client;

  async function ok<T = any>(reply: Promise<{ status: number; body: T; headers?: any }>, status = 200): Promise<T> {
    const r = await reply;
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body;
  }
  const newSource = async (title: string, aiAllowed = true) =>
    SourceView.parse(await ok(c.post('/v1/sources', { kind: 'paste', title, content: `${title}\nSome words.\n`, aiAllowed }), 201));

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url);
    c = client(api.base);
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  test('GET /v1/links?sourceIds=: every link of the sources once, as the per-source reads give them; never-send kept out in AI context', async () => {
    const t = nonce().slice(0, 6);
    const [a, b, d] = [await newSource(`A ${t}`), await newSource(`B ${t}`), await newSource(`D ${t}`)];
    const never = await newSource(`N ${t}`, false);
    await ok(c.post('/v1/links', { fromSourceId: a.id, toSourceId: b.id, kind: 'mentions' }), 201);
    await ok(c.post('/v1/links', { fromSourceId: d.id, toSourceId: a.id, kind: 'mentions' }), 201);
    await ok(c.post('/v1/links', { fromSourceId: b.id, toSourceId: never.id, kind: 'mentions' }), 201);

    const together = LinkView.array().parse(await ok(c.get(`/v1/links?sourceIds=${a.id},${b.id}`)));
    const perSource = [
      ...LinkView.array().parse(await ok(c.get(`/v1/sources/${a.id}/links`))),
      ...LinkView.array().parse(await ok(c.get(`/v1/sources/${b.id}/links`))),
    ];
    const once = [...new Map(perSource.map(l => [l.id, l])).values()].sort((x, y) => (x.createdAt < y.createdAt ? 1 : x.createdAt > y.createdAt ? -1 : y.id.localeCompare(x.id)));
    assert.deepEqual(together, once, 'each link once, newest first, as the per-source reads give it');
    assert.equal(together.length, 3);

    const ai = await c.get(`/v1/links?sourceIds=${a.id},${b.id},${never.id}`, { [AI_CONTEXT_HEADER]: '1' });
    assert.equal(ai.status, 200);
    const aiLinks = LinkView.array().parse(ai.body);
    assert.equal(aiLinks.length, 2, 'the link to a never-send source is withheld');
    assert.equal(ai.headers.get(WITHHELD_HEADER), '1');

    assert.equal((await c.get('/v1/links')).status, 400, 'sourceIds is required');
    const many = Array.from({ length: 201 }, () => crypto.randomUUID()).join(',');
    assert.equal((await c.get(`/v1/links?sourceIds=${many}`)).status, 400, 'at most 200');
    assert.deepEqual(await ok(c.get(`/v1/links?sourceIds=${crypto.randomUUID()}`)), [], 'an unknown id is left out');
  });

  test('GET /v1/sources?ids=: those sources in one call; GET /v1/filings?sourceIds=: where each is filed', async () => {
    const t = nonce().slice(0, 6);
    const a = await newSource(`Fa ${t}`);
    const b = await newSource(`Fb ${t}`);
    await ok(c.patch(`/v1/sources/${b.id}`, { archived: true }));
    const p = ProjectView.parse(await ok(c.post('/v1/projects', { name: `Proj ${t}` }), 201));
    await ok(c.post('/v1/filing', { sourceIds: [a.id], projectId: p.id }));

    const both = SourceView.array().parse(await ok(c.get(`/v1/sources?ids=${a.id},${b.id}&archived=all`)));
    assert.deepEqual(both.map(s => s.id).sort(), [a.id, b.id].sort());
    const all = SourceView.array().parse(await ok(c.get('/v1/sources?archived=all&limit=200')));
    for (const s of both) assert.deepEqual(s, all.find(x => x.id === s.id), 'each as the plain list gives it');
    const active = SourceView.array().parse(await ok(c.get(`/v1/sources?ids=${a.id},${b.id}`)));
    assert.deepEqual(active.map(s => s.id), [a.id], 'archived still applies');

    const unknown = crypto.randomUUID();
    const filings = SourceFiling.array().parse(await ok(c.get(`/v1/filings?sourceIds=${b.id},${unknown},${a.id}`)));
    assert.deepEqual(filings.map(f => f.sourceId), [b.id, a.id], 'in the order asked, unknown ids left out');
    for (const f of filings) assert.deepEqual(f, SourceFiling.parse(await ok(c.get(`/v1/sources/${f.sourceId}/filing`))));
    assert.equal((await c.get('/v1/filings?sourceIds=not-an-id')).status, 400);
  });

  test('GET /v1/labels?ids=: those labels as GET /v1/labels/:id gives each, archived and merged ones included', async () => {
    const t = nonce().slice(0, 6);
    const mk = async (name: string) => LabelView.parse(await ok(c.post('/v1/labels', { kind: 'tag', name }), 201));
    const kept = await mk(`kept ${t}`);
    const archived = await mk(`archived ${t}`);
    await ok(c.patch(`/v1/labels/${archived.id}`, { archived: true }));

    const listed = LabelView.array().parse(await ok(c.get(`/v1/labels?ids=${kept.id},${archived.id}`)));
    assert.deepEqual(listed.map(l => l.id).sort(), [kept.id, archived.id].sort());
    for (const l of listed) assert.deepEqual(l, LabelView.parse(await ok(c.get(`/v1/labels/${l.id}`))));
    const plain = LabelView.array().parse(await ok(c.get(`/v1/labels?kind=tag&limit=500`)));
    assert.ok(!plain.some(l => l.id === archived.id), 'without ids, archived labels stay out as before');
  });
});
