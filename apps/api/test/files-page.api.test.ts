// `GET /v1/files/page` (owner's page budget, 21 Dec 2026): Files and folders in one call, through the real HTTP API on a
// fresh, migrated database. Each part is what the page's own reads answered: the projects, the folders, the list, the
// counts of the tree, the suggestions waiting here and per listed source, and the chosen item with its suggestions.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AI_CONTEXT_HEADER, CreatedTokenResponse, FilesPageResponse, FolderView, LabelView, ProjectView, SourceView } from '@poii/contracts';
import { DAY, fromNow, session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, type TestApi } from './helpers.js';

describe('Files and folders in one call (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let c: Browserish;
  let agent: Browserish;

  async function ok<T = any>(reply: Promise<{ status: number; body: T }>, status = 200): Promise<T> {
    const r = await reply;
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body;
  }
  const page = async (query: string) => FilesPageResponse.parse(await ok(c.get(`/v1/files/page?${query}`)));

  before(async () => {
    db = await createFreshDatabase();
    api = await startSigninApi(db.url);
    c = session(api.base);
    assert.equal((await c.signIn()).status, 200);
    const minted = await c.post('/v1/tokens', { name: 'labeller', scopes: ['propose'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    agent = session(api.base, { bearer: CreatedTokenResponse.parse(minted.body).secret, csrf: false, origin: null });
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  test('each part as the separate reads answer it', async () => {
    const t = nonce().slice(0, 6);
    const p = ProjectView.parse(await ok(c.post('/v1/projects', { name: `Depot ${t}` }), 201));
    const old = ProjectView.parse(await ok(c.post('/v1/projects', { name: `Old ${t}` }), 201));
    const f = FolderView.parse(await ok(c.post('/v1/folders', { projectId: p.id, name: `Plans ${t}` }), 201));
    const oldFolder = FolderView.parse(await ok(c.post('/v1/folders', { projectId: old.id, name: `Gone ${t}` }), 201));
    await ok(c.patch(`/v1/projects/${old.id}`, { archived: true }));
    const sources: SourceView[] = [];
    for (let i = 0; i < 3; i++) sources.push(SourceView.parse(await ok(c.post('/v1/sources', { kind: 'paste', title: `F${i} ${t}`, content: `F${i}\nWords.\n` }), 201)));
    await ok(c.post('/v1/filing', { sourceIds: [sources[0]!.id], folderId: f.id }));
    // Two label suggestions waiting for the first source and one for the second, as an agent leaves them.
    for (const [s, n] of [[sources[0]!, 2], [sources[1]!, 1]] as const) {
      for (let i = 0; i < n; i++) {
        const label = LabelView.parse(await ok(c.post('/v1/labels', { kind: 'tag', name: `tag ${i} ${s.title}` }), 201));
        await ok(agent.post('/v1/assignments', { labelId: label.id, target: { sourceId: s.id } }), 201);
      }
    }

    const all = await page('archived=active&limit=50');
    assert.deepEqual(all.projects, await ok(c.get('/v1/projects?archived=true')));
    const folders = FolderView.array().parse((await ok(c.get('/v1/folders?archived=true'))).items);
    assert.deepEqual(all.folders, folders.filter(x => x.projectId !== old.id), 'an archived project\'s folders only while it is in view');
    assert.deepEqual(all.browse, await ok(c.get('/v1/browse?archived=active&limit=50')));
    assert.equal(all.counts.everything, (await ok(c.get('/v1/browse?archived=active&limit=1'))).total);
    for (const view of ['decided_now', 'waiting', 'replaced', 'never_sent', 'unfiled']) {
      assert.equal(all.counts.views[view as 'waiting'], (await ok(c.get(`/v1/browse?view=${view}&archived=active&limit=1`))).total, view);
    }
    assert.equal(all.waiting.total, (await ok(c.get('/v1/suggestions?limit=1'))).total);
    const bySource = new Map(all.waiting.bySource.map(w => [w.sourceId, w.count]));
    for (const s of sources) assert.equal(bySource.get(s.id) ?? 0, (await ok(c.get(`/v1/suggestions?sourceId=${s.id}&limit=1`))).total, s.title);
    // The first listed item is chosen, with its filing and suggestions.
    const first = all.browse.items[0]!;
    assert.ok(all.chosen && 'source' in all.chosen);
    assert.equal(all.chosen.source.id, first.source.id);
    assert.deepEqual(all.chosen.filing, first.filing);
    assert.deepEqual(all.chosen.suggestions, await ok(c.get(`/v1/suggestions?sourceId=${first.source.id}&limit=100`)));

    // A place: a folder, with the item asked for though it is not listed there.
    const inFolder = await page(`folderId=${f.id}&archived=active&item=${sources[2]!.id}&suggestionsLimit=1`);
    assert.deepEqual(inFolder.browse.items.map(i => i.source.id), [sources[0]!.id]);
    assert.equal(inFolder.waiting.total, (await ok(c.get(`/v1/suggestions?folderId=${f.id}&limit=1`))).total);
    assert.ok(inFolder.chosen && 'source' in inFolder.chosen);
    assert.equal(inFolder.chosen.source.id, sources[2]!.id);
    assert.deepEqual(inFolder.chosen.filing, await ok(c.get(`/v1/sources/${sources[2]!.id}/filing`)));
    // The archived project in view brings its folders; an empty active place counts its archived files.
    const archivedPlace = await page(`projectId=${old.id}&archived=active`);
    assert.ok(archivedPlace.folders.some(x => x.id === oldFolder.id));
    assert.equal(archivedPlace.chosen, null, 'nothing listed, nothing asked for');
    assert.equal(archivedPlace.hiddenArchived, 0);
    // An item that does not exist: its problem, and the rest of the page.
    const missing = await page(`archived=active&item=${crypto.randomUUID()}`);
    assert.ok(missing.chosen && 'problem' in missing.chosen);
    assert.equal(missing.chosen.problem.status, 404);
    assert.equal(missing.browse.total, all.browse.total);
  });

  test('a strict query; no AI context', async () => {
    assert.equal((await c.get('/v1/files/page?other=1')).status, 400);
    assert.equal((await c.get('/v1/files/page?suggestionsLimit=101')).status, 400);
    assert.equal((await c.get('/v1/files/page', { [AI_CONTEXT_HEADER]: '1' })).status, 409);
  });
});
