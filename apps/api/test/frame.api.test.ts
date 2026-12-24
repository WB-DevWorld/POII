// `POST /v1/frame` (owner's page budget, 21 Dec 2026): the app's frame in one call, through the real HTTP API with
// sign-in on a fresh, migrated database. It records the visit as `POST /v1/me/visit` does and answers what the five reads
// the menu made before give: `/v1/me`, `/v1/records/count?reviewState=candidate`, `/v1/projects` (the first ones in use),
// `/v1/me/recent` and `/v1/ai/usage`. What opened last is a person's own, and AI spending is for whoever may spend.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AI_CONTEXT_HEADER, AiUsageResponse, CreatedInvitationResponse, CreatedTokenResponse, FRAME_PROJECTS, FRAME_RECENT, FrameResponse, MeResponse,
  ProjectView, RecentResponse, SourceView,
} from '@poii/contracts';
import { DAY, fromNow, session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, type TestApi } from './helpers.js';

describe('the frame in one call (integration, fresh database)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  const frameOf = async (who: Browserish, body: unknown = {}, headers?: Record<string, string>) => {
    const r = await who.call('POST', '/v1/frame', body, headers);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return FrameResponse.parse(r.body);
  };

  test('answers what the menu\'s separate reads answer, with this page\'s item already in the list', async () => {
    const tag = nonce().slice(0, 6);
    for (let i = 0; i < FRAME_PROJECTS + 2; i++) assert.equal((await owner.post('/v1/projects', { name: `P${i} ${tag}` })).status, 201);
    const archived = ProjectView.parse((await owner.post('/v1/projects', { name: `A ${tag}` })).body);
    assert.equal((await owner.patch(`/v1/projects/${archived.id}`, { archived: true })).status, 200);
    const sources: SourceView[] = [];
    for (let i = 0; i < FRAME_RECENT + 1; i++) {
      const r = await owner.post('/v1/sources', { kind: 'paste', title: `S${i} ${tag}`, content: `S${i}\nWe keep one queue.\n` });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      sources.push(SourceView.parse(r.body));
    }
    for (const s of sources.slice(0, -1)) assert.equal((await owner.post('/v1/me/visit', { opened: { kind: 'source', id: s.id } })).status, 200);
    const last = sources.at(-1)!;

    const frame = await frameOf(owner, { opened: { kind: 'source', id: last.id, position: { page: 2 } } });

    assert.deepEqual(frame.me, MeResponse.parse((await owner.get('/v1/me')).body));
    assert.equal(frame.waitingForReview, (await owner.get('/v1/records/count?reviewState=candidate')).body.total);
    const inUse = ProjectView.array().parse((await owner.get('/v1/projects')).body).filter(p => !p.archivedAt);
    assert.deepEqual(frame.projects, { items: inUse.slice(0, FRAME_PROJECTS).map(p => ({ id: p.id, name: p.name })), total: inUse.length });
    assert.ok(!frame.projects.items.some(p => p.id === archived.id));
    assert.equal(frame.recent?.items[0]?.id, last.id, 'the visit is recorded before the list is read');
    assert.deepEqual(frame.recent?.items[0]?.position, { page: 2 });
    assert.deepEqual(frame.recent, RecentResponse.parse((await owner.get(`/v1/me/recent?limit=${FRAME_RECENT}`)).body));
    assert.equal(frame.recent?.items.length, FRAME_RECENT);
    assert.deepEqual(frame.aiUsage, AiUsageResponse.parse((await owner.get('/v1/ai/usage')).body), 'the owner may spend');
    assert.ok(frame.visit.visitStartedAt);
  });

  test('the same body as the visit call; a viewer gets no spending, a token and an AI context get no list', async () => {
    assert.deepEqual([(await owner.post('/v1/frame', { other: 1 })).status], [400], 'nothing but opened');
    assert.equal((await owner.post('/v1/frame', { opened: { kind: 'source', id: 'not an id' } })).status, 400);

    const invited = await owner.post('/v1/people/invitations', { role: 'viewer' });
    assert.equal(invited.status, 201, JSON.stringify(invited.body));
    const { path } = CreatedInvitationResponse.parse(invited.body);
    const viewer = session(api.base);
    const accepted = await viewer.post(`/v1/invitations/${path.slice('/invitations/'.length)}/accept`, {
      login: `viewer_${Date.now() % 100000}`, password: 'a long member password', displayName: 'Viewer',
    });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
    const seen = await frameOf(viewer);
    assert.equal(seen.aiUsage, null, 'a viewer may not spend');
    assert.deepEqual(seen.recent, { items: [], leftOut: 0 }, 'their own list, empty');
    assert.equal(seen.me.role, 'viewer');

    const minted = await owner.post('/v1/tokens', { name: `frame ${nonce()}`, scopes: ['read'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    const token = session(api.base, { bearer: CreatedTokenResponse.parse(minted.body).secret, csrf: false, origin: null });
    const byToken = await frameOf(token);
    assert.equal(byToken.recent, null, 'a token keeps no list');
    assert.equal((await token.post('/v1/frame', { opened: { kind: 'record', id: crypto.randomUUID() } })).status, 403, 'nor notes one');
    assert.equal((await frameOf(owner, {}, { [AI_CONTEXT_HEADER]: '1' })).recent, null, 'an AI context never gets the list');
    assert.equal((await session(api.base).post('/v1/frame', {})).status, 401, 'signed out');
  });
});
