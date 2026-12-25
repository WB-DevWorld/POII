// Integration tests of changing a member's role in place (PATCH /v1/people/:actorId, ADR-0016 Amendment 1) through real
// HTTP under local-signin, on a freshly created and migrated database. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AcceptInvitationResponse, AiAllowanceView, CreatedInvitationResponse, JobView, MemberView, MeResponse, PeopleResponse, UploadView,
} from '@poii/contracts';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { newId } from '../src/common/util.js';
import { actor, aiConsent, auditEvent, source, workspace, workspaceMember } from '../src/db/schema/index.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { DAY, OWNER_PASSWORD, fromNow, session, startSigninApi, type Browserish } from './auth-helpers.js';
import { sha } from './files-helpers.js';
import { createFreshDatabase, skipIntegration, type TestApi } from './helpers.js';

const PASSWORD = 'a long member password';
type Role = 'approver' | 'viewer';

describe('changing a role in place (integration)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let ownerId: string;
  let workspaceId: string;
  let joined = 0;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    const me = MeResponse.parse((await owner.get('/v1/me')).body);
    ownerId = me.actor.id;
    workspaceId = me.workspace.id;
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  async function join(role: Role) {
    const created = CreatedInvitationResponse.parse((await owner.post('/v1/people/invitations', { role })).body);
    const browser = session(api.base);
    const login = `role_${++joined}`;
    const reply = await browser.post(`/v1${created.path}/accept`, { login, password: PASSWORD, displayName: `Person ${joined}` });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return { browser, login, actorId: AcceptInvitationResponse.parse(reply.body).actorId };
  }

  const change = (actorId: string, role: string, who = owner, headers?: Record<string, string>) => who.patch(`/v1/people/${actorId}`, { role }, headers);
  const membership = async (actorId: string) => (await api.db.orm.select().from(workspaceMember)
    .where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.actorId, actorId))))[0]!;
  const events = (action: string, targetId: string) => api.db.orm.select().from(auditEvent)
    .where(and(eq(auditEvent.action, action), eq(auditEvent.targetId, targetId))).orderBy(asc(auditEvent.id));
  /** The changes made after joining (joining itself writes `previousRole: null`). */
  const changes = async (actorId: string) => (await events('member.role_set', actorId))
    .filter(e => (e.details as { previousRole: string | null }).previousRole !== null);
  const is = (reply: { status: number; body: any }, status: number, code: string) => assert.deepEqual([reply.status, reply.body?.error], [status, code]);
  const paste = (who: Browserish, tag: string) => who.post('/v1/sources', { title: tag, kind: 'paste', content: `${tag} ${newId()}\n` });

  test('a viewer becomes an approver and back: every open session follows on its next request, and both changes are audited', async () => {
    const { browser, login, actorId } = await join('viewer');
    const laptop = session(api.base);
    assert.equal((await laptop.signIn(login, PASSWORD)).status, 200);
    is(await paste(browser, 'before'), 403, 'role_not_allowed');
    const joinedAt = (await membership(actorId)).joinedAt;

    const up = await change(actorId, 'approver');
    assert.equal(up.status, 200, JSON.stringify(up.body));
    const view = MemberView.parse(up.body);
    assert.deepEqual([view.actorId, view.role, view.canChangeRole, view.aiAllowance?.state], [actorId, 'approver', true, 'off']);
    for (const open of [browser, laptop]) {
      const me = MeResponse.parse((await open.get('/v1/me')).body);
      assert.deepEqual([me.role, me.allowed], ['approver', ['read', 'propose', 'confirm']]);
      assert.equal((await paste(open, 'as approver')).status, 201);
    }

    const down = await change(actorId, 'viewer');
    assert.equal(down.status, 200);
    assert.deepEqual([down.body.role, down.body.aiAllowance], ['viewer', null]);
    for (const open of [browser, laptop]) {
      assert.deepEqual(MeResponse.parse((await open.get('/v1/me')).body).allowed, ['read'], 'still signed in, reading only');
      is(await paste(open, 'as viewer again'), 403, 'role_not_allowed');
    }

    assert.deepEqual((await changes(actorId)).map(e => [e.actorId, e.workspaceId, e.details]), [
      [ownerId, workspaceId, { role: 'approver', previousRole: 'viewer' }], [ownerId, workspaceId, { role: 'viewer', previousRole: 'approver' }],
    ]);
    const row = await membership(actorId);
    assert.deepEqual([row.role, row.joinedAt.getTime(), row.removedAt], ['viewer', joinedAt.getTime(), null], 'the same membership');
  });

  test('the same role again changes nothing and is not audited', async () => {
    const { actorId } = await join('viewer');
    const same = await change(actorId, 'viewer');
    assert.deepEqual([same.status, same.body.role], [200, 'viewer']);
    assert.equal((await changes(actorId)).length, 0);
  });

  test('the owner\'s role is never changed and never given; only a role an invitation can give is accepted', async () => {
    for (const role of ['viewer', 'approver']) is(await change(ownerId, role), 409, 'owner_role_fixed');
    const { actorId } = await join('approver');
    for (const body of [{ role: 'owner' }, { role: 'admin' }, {}, { role: 'viewer', actorId: ownerId }]) {
      is(await owner.patch(`/v1/people/${actorId}`, body), 400, 'validation_failed');
    }
    assert.equal((await membership(actorId)).role, 'approver');
    assert.equal((await membership(ownerId)).role, 'owner');
  });

  test('it needs manage_people: an approver, a viewer, a token and nobody signed in are refused, for themselves too', async () => {
    const approver = await join('approver');
    const viewer = await join('viewer');
    is(await change(viewer.actorId, 'approver', approver.browser), 403, 'role_not_allowed');
    is(await change(viewer.actorId, 'approver', viewer.browser), 403, 'role_not_allowed');
    is(await change(ownerId, 'viewer', approver.browser), 403, 'role_not_allowed');
    const minted = await owner.post('/v1/tokens', { name: 'agent', scopes: ['read', 'propose'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    is(await change(viewer.actorId, 'approver', session(api.base, { bearer: minted.body.secret })), 403, 'authority_required');
    assert.equal((await change(viewer.actorId, 'approver', session(api.base))).status, 401);
    assert.equal((await membership(viewer.actorId)).role, 'viewer');
  });

  test('unknown, removed and a member of another workspace only: the same 404, and nothing changes', async () => {
    const gone = await join('viewer');
    assert.equal((await owner.del(`/v1/people/${gone.actorId}`)).status, 204);
    const elsewhere = newId();
    const stranger = newId();
    await api.db.orm.insert(workspace).values({ id: elsewhere, name: 'Other workspace' });
    try {
      await api.db.orm.insert(actor).values({ id: stranger, workspaceId: elsewhere, kind: 'person', displayName: 'Stranger', details: {} });
      await api.db.orm.insert(workspaceMember).values({ id: newId(), workspaceId: elsewhere, actorId: stranger, role: 'viewer', createdByActorId: stranger });
      const replies = [await change(newId(), 'approver'), await change(gone.actorId, 'approver'), await change(stranger, 'approver')];
      for (const reply of replies) assert.deepEqual([reply.status, reply.body.error, reply.body.message], [404, 'not_found', replies[0]!.body.message]);
      const row = (await api.db.orm.select().from(workspaceMember).where(eq(workspaceMember.actorId, stranger)))[0]!;
      assert.equal(row.role, 'viewer');
      for (const id of [gone.actorId, stranger]) assert.equal((await changes(id)).length, 0);
    } finally {
      await api.db.orm.delete(actor).where(eq(actor.id, stranger));
      await api.db.orm.delete(workspace).where(eq(workspace.id, elsewhere));
    }
  });

  test('the people list says whose role can be changed', async () => {
    const inside = await join('viewer');
    const gone = await join('approver');
    await owner.del(`/v1/people/${gone.actorId}`);
    const { members } = PeopleResponse.parse((await owner.get('/v1/people')).body);
    const flag = (id: string) => members.find(m => m.actorId === id)?.canChangeRole;
    assert.deepEqual([flag(inside.actorId), flag(gone.actorId), flag(ownerId)], [true, false, false]);
  });

  test('a job queued before the change does not run once the role no longer allows it', async () => {
    const { browser, actorId } = await join('approver');
    const runner = api.app.get(JobRunner);
    const bytes = Buffer.from(`queued before the change ${newId()}\n`);
    const upload = UploadView.parse((await browser.post('/v1/uploads', { fileName: 'notes.md', byteLength: bytes.length, sha256: sha(bytes) })).body);
    const put = await fetch(`${api.base}/v1/uploads/${upload.id}/parts/0`, {
      method: 'PUT', body: new Uint8Array(bytes),
      headers: { 'content-type': 'application/octet-stream', cookie: browser.cookie!, 'x-poii-csrf': '1', origin: 'http://127.0.0.1:3000' },
    });
    assert.equal(put.status, 200);
    await browser.post(`/v1/uploads/${upload.id}/complete`, {});
    await runner.drain();
    const started = await browser.post('/v1/sources/files', { uploadId: upload.id });
    assert.equal(started.status, 202, JSON.stringify(started.body));

    assert.equal((await change(actorId, 'viewer')).status, 200);
    await runner.drain();
    const job = JobView.parse((await owner.get(`/v1/jobs/${started.body.jobId}`)).body);
    assert.deepEqual([job.status, job.error?.code], ['failed', 'role_not_allowed']);
    assert.equal((await api.db.orm.select().from(source).where(eq(source.createdByActorId, actorId))).length, 0, 'nothing was brought in');
  });

  test('an approver who becomes a viewer loses their AI allowance, and starts without one if made an approver again', async () => {
    const { browser, actorId } = await join('approver');
    const set = await owner.call('PUT', `/v1/people/${actorId}/ai-allowance`, {
      dailyCapUsd: { anthropic: 1, openai: 0 }, topTierAllowed: true, currentPassword: OWNER_PASSWORD,
    });
    assert.equal(AiAllowanceView.parse(set.body).state, 'on');
    const allowed = async () => MeResponse.parse((await browser.get('/v1/me')).body).allowed ?? [];
    assert.ok((await allowed()).includes('ai_execute'));

    assert.equal((await change(actorId, 'viewer')).status, 200);
    assert.deepEqual(await allowed(), ['read']);
    const removed = await events('member.ai_allowance_removed', actorId);
    assert.deepEqual(removed.map(e => e.details), [
      { previous: { allowed: true, topTierAllowed: true, dailyCapUsd: { anthropic: 1, openai: 0 } }, cause: 'role_changed' },
    ]);

    const back = await change(actorId, 'approver');
    assert.equal(back.body.aiAllowance.state, 'off');
    assert.deepEqual(await allowed(), ['read', 'propose', 'confirm']);
    assert.equal((await api.db.orm.select().from(aiConsent).where(and(eq(aiConsent.grantedByActorId, actorId), isNull(aiConsent.endedAt)))).length, 0);
  });

  test('changes and a removal at the same moment happen one after the other', async () => {
    const both = await join('viewer');
    const replies = await Promise.all([change(both.actorId, 'approver'), change(both.actorId, 'viewer'), change(both.actorId, 'approver')]);
    assert.deepEqual(replies.map(r => r.status), [200, 200, 200]);
    // Each audited change starts from the role the one before it left, and the last one is what stands.
    let role = 'viewer';
    for (const e of await changes(both.actorId)) {
      const d = e.details as { role: string; previousRole: string };
      assert.equal(d.previousRole, role);
      role = d.role;
    }
    assert.equal((await membership(both.actorId)).role, role);

    for (let i = 0; i < 4; i++) {
      const { browser, actorId } = await join('viewer');
      const [changed, removed] = await Promise.all([change(actorId, 'approver'), owner.del(`/v1/people/${actorId}`)]);
      assert.equal(removed.status, 204);
      assert.ok(changed.status === 200 || changed.status === 404, `was ${changed.status}`);
      const row = await membership(actorId);
      assert.ok(row.removedAt, 'removed either way');
      assert.equal(row.role, changed.status === 200 ? 'approver' : 'viewer');
      assert.equal((await events('member.removed', actorId))[0]!.details!.role, row.role, 'the removal saw the role that stood');
      assert.equal((await browser.get('/v1/me')).status, 401);
    }
  });

  test('a change waits for a removal under way, and then finds nobody', async () => {
    const { actorId } = await join('viewer');
    let changed: ReturnType<typeof change> | undefined;
    await api.db.orm.transaction(async tx => {
      await tx.select().from(workspaceMember).where(eq(workspaceMember.actorId, actorId)).for('update');
      changed = change(actorId, 'approver');
      const early = await Promise.race([changed.then(() => 'answered'), new Promise(resolve => setTimeout(() => resolve('waiting'), 300))]);
      assert.equal(early, 'waiting');
      await tx.update(workspaceMember).set({ removedAt: new Date() }).where(eq(workspaceMember.actorId, actorId));
    });
    is(await changed!, 404, 'not_found');
    assert.equal((await membership(actorId)).role, 'viewer');
  });

  test('a repeated request with the same Idempotency-Key answers the first reply and changes nothing twice', async () => {
    const { actorId } = await join('viewer');
    const key = { 'idempotency-key': `role-${newId()}` };
    const first = await change(actorId, 'approver', owner, key);
    const again = await change(actorId, 'approver', owner, key);
    assert.deepEqual([first.status, again.status, again.body], [200, 200, first.body]);
    assert.equal((await changes(actorId)).length, 1);
  });
});
