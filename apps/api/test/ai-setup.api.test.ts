// `GET /v1/ai/setup` (owner's page budget, 21 Dec 2026): what a page that asks with AI needs, in one call, through the
// real HTTP API with sign-in on fresh, migrated databases. It answers exactly what `/v1/ai/status`, `/v1/ai/consents` and
// `/v1/folders?include=projects` answer the same person, and nothing at all with AI off or without `ai_execute`. No
// provider is called and no key is real.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AiConsentsResponse, AiSetupResponse, AiStatusResponse, CreatedInvitationResponse, CreatedTokenResponse, FolderListResponse, ProjectView,
} from '@poii/contracts';
import { FAKE_KEY } from './ai.helpers.js';
import { DAY, fromNow, session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, type TestApi } from './helpers.js';

const NOTHING = { status: null, consents: null, folders: null };

describe('what asking with AI needs, in one call (integration, fresh databases)', { skip: skipIntegration }, () => {
  const databases: Array<Awaited<ReturnType<typeof createFreshDatabase>>> = [];
  const apis: TestApi[] = [];

  async function install(start: (url: string) => Promise<TestApi>): Promise<{ api: TestApi; owner: Browserish }> {
    const database = await createFreshDatabase();
    databases.push(database);
    const api = await start(database.url);
    apis.push(api);
    const owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    return { api, owner };
  }
  const setupOf = async (who: Browserish, query = '') => {
    const r = await who.get(`/v1/ai/setup${query}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return AiSetupResponse.parse(r.body);
  };
  async function filing(owner: Browserish) {
    for (const name of ['Harbour', 'Depot']) {
      const made = await owner.post('/v1/projects', { name: `${name} ${nonce()}` });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      assert.equal((await owner.post('/v1/folders', { projectId: made.body.id, name: 'Rotas', parentFolderId: null })).status, 201);
    }
    const gone = ProjectView.parse((await owner.post('/v1/projects', { name: `Closed ${nonce()}` })).body);
    assert.equal((await owner.post('/v1/folders', { projectId: gone.id, name: 'Old', parentFolderId: null })).status, 201);
    assert.equal((await owner.patch(`/v1/projects/${gone.id}`, { archived: true })).status, 200);
    return gone.id;
  }

  let on: { api: TestApi; owner: Browserish };
  let off: { api: TestApi; owner: Browserish };
  before(async () => {
    on = await install(url => startSigninApi(url, { POII_AI_ENABLED: 'true', ANTHROPIC_API_KEY: FAKE_KEY }));
    off = await install(url => startSigninApi(url));
  });
  after(async () => {
    for (const api of apis) await api.close();
    for (const database of databases) await database.drop();
  });

  test('with AI on: the same as the three calls it stands for; folders only when asked for, none of an archived project', async () => {
    const archived = await filing(on.owner);
    const source = (await on.owner.post('/v1/sources', { kind: 'paste', title: 'Rota', content: 'Rota\n\nThe van leaves at seven.\n' })).body;
    const consent = await on.owner.post('/v1/ai/consents', {
      mode: 'once', subject: { kind: 'source', id: source.id }, provider: 'anthropic', tasks: [{ task: 'find_decisions', tier: 'mid' }],
    });
    assert.equal(consent.status, 201, JSON.stringify(consent.body));

    const plain = await setupOf(on.owner);
    assert.equal(plain.status?.enabled, true);
    assert.deepEqual(plain.status, AiStatusResponse.parse((await on.owner.get('/v1/ai/status')).body));
    assert.deepEqual(plain.consents, AiConsentsResponse.parse((await on.owner.get('/v1/ai/consents')).body));
    assert.equal(plain.consents?.consents.length, 1);
    assert.equal(plain.folders, null);

    const { folders } = await setupOf(on.owner, '?include=folders');
    assert.deepEqual(folders, FolderListResponse.parse((await on.owner.get('/v1/folders?include=projects')).body));
    assert.equal(folders?.items.length, 2);
    assert.ok(![...folders!.items.map(f => f.projectId), ...folders!.projects!.map(p => p.id)].includes(archived));
    assert.equal((await on.owner.get('/v1/ai/setup?include=everything')).status, 400);
  });

  test('nothing for whoever may not use AI, and nothing with AI off; signed out it is refused', async () => {
    const invited = await on.owner.post('/v1/people/invitations', { role: 'viewer' });
    assert.equal(invited.status, 201, JSON.stringify(invited.body));
    const viewer = session(on.api.base);
    const joined = await viewer.post(`/v1/invitations/${CreatedInvitationResponse.parse(invited.body).path.slice('/invitations/'.length)}/accept`, {
      login: `viewer_${Date.now() % 100000}`, password: 'a long member password', displayName: 'Viewer',
    });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    assert.deepEqual(await setupOf(viewer, '?include=folders'), NOTHING);

    const minted = await on.owner.post('/v1/tokens', { name: `setup ${nonce()}`, scopes: ['read'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    const token = session(on.api.base, { bearer: CreatedTokenResponse.parse(minted.body).secret, csrf: false, origin: null });
    assert.deepEqual(await setupOf(token, '?include=folders'), NOTHING);

    assert.deepEqual(await setupOf(off.owner, '?include=folders'), NOTHING);
    assert.equal((await session(on.api.base).get('/v1/ai/setup')).status, 401);
  });
});
