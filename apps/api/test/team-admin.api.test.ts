// Team admin (ADR-0016 Amendment 1, part B) through real HTTP against a fresh database: off by default, what an admin
// may and may not do, role changes from the next request, ended sign-ins, and the switch taken away again.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AcceptInvitationResponse, CreatedInvitationResponse, MeResponse, PeopleResponse, TeamResponse } from '@poii/contracts';
import { and, desc, eq } from 'drizzle-orm';
import { newId } from '../src/common/util.js';
import { auditEvent, memberAiAllowance } from '../src/db/schema/index.js';
import { session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, skipIntegration, type TestApi } from './helpers.js';

const PASSWORD = 'a long member password';
type Joined = { browser: Browserish; actorId: string; login: string };

describe('team admin (integration)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let me: MeResponse;
  let n = 0;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url, { POII_TEAM_ADMIN_ENABLED: 'true', POII_AUDIT_LOG_ENABLED: 'true' });
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    me = MeResponse.parse((await owner.get('/v1/me')).body);
  });
  after(async () => {
    await api?.close();
    await database?.drop();
  });

  async function join(role: 'approver' | 'viewer', by = owner): Promise<Joined> {
    const made = await by.post('/v1/people/invitations', { role });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const browser = session(api.base);
    const login = `person_${++n}`;
    const joined = await browser.post(`/v1/invitations/${CreatedInvitationResponse.parse(made.body).path.split('/').pop()}/accept`, { login, password: PASSWORD, displayName: login });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    return { browser, login, actorId: AcceptInvitationResponse.parse(joined.body).actorId };
  }
  const setRole = (by: Browserish, actorId: string, role: string) => by.call('PUT', `/v1/people/${actorId}/role`, { role });
  async function admin(): Promise<Joined> {
    const person = await join('approver');
    assert.equal((await setRole(owner, person.actorId, 'admin')).status, 200);
    return person;
  }
  const allowed = async (browser: Browserish) => MeResponse.parse((await browser.get('/v1/me')).body).allowed!;
  const lastAudit = async (action: string) => (await api.db.orm.select().from(auditEvent).where(eq(auditEvent.action, action)).orderBy(desc(auditEvent.at)).limit(1))[0];

  test('off by default: no routes, me offers nothing of it, and a stored admin is an approver', async () => {
    const person = await admin();
    const off = await startSigninApi(database.url);
    try {
      const browser = session(off.base);
      await browser.signIn();
      assert.equal((await browser.get('/v1/team')).status, 404);
      assert.equal((await browser.call('PUT', `/v1/people/${person.actorId}/role`, { role: 'viewer' })).status, 404);
      assert.equal((await browser.post(`/v1/people/${person.actorId}/sign-out`)).status, 404);
      const offered = MeResponse.parse((await browser.get('/v1/me')).body).allowed!;
      assert.ok(!offered.includes('manage_roles') && !offered.includes('manage_admins'));
      const stored = session(off.base);
      assert.equal((await stored.signIn(person.login, PASSWORD)).status, 200);
      const asApprover = MeResponse.parse((await stored.get('/v1/me')).body);
      assert.equal(asApprover.role, 'approver');
      assert.deepEqual(asApprover.allowed, ['read', 'propose', 'confirm']);
      assert.equal((await stored.get('/v1/people')).status, 403);
    } finally {
      await off.close();
    }
  });

  test('an admin runs the team but never touches an admin, the owner or what is the owner\'s', async () => {
    const { browser, actorId } = await admin();
    const other = await admin();
    assert.deepEqual((await allowed(browser)).sort(), ['confirm', 'manage_organising', 'manage_people', 'manage_roles', 'oversee_work', 'propose', 'read', 'view_audit']);
    const viewer = await join('viewer', browser);
    assert.equal((await setRole(browser, viewer.actorId, 'approver')).status, 200);
    assert.equal((await browser.get('/v1/audit')).status, 200);
    const people = PeopleResponse.parse((await browser.get('/v1/people')).body);
    assert.ok(people.members.every(m => m.aiAllowance === null), 'AI allowances are the owner\'s to see and set');

    const refused = async (reply: Promise<{ status: number; body: any }>, capability: string) => {
      const { status, body } = await reply;
      assert.deepEqual([status, body.error, body.details?.capability], [403, 'role_not_allowed', capability]);
    };
    await refused(setRole(browser, viewer.actorId, 'admin'), 'manage_admins');
    await refused(setRole(browser, other.actorId, 'viewer'), 'manage_admins');
    await refused(setRole(browser, actorId, 'viewer'), 'manage_admins');
    await refused(browser.del(`/v1/people/${other.actorId}`), 'manage_admins');
    await refused(browser.post(`/v1/people/${other.actorId}/sign-out`), 'manage_admins');
    await refused(browser.post('/v1/backups', {}), 'backup');
    await refused(browser.del(`/v1/people/${viewer.actorId}/ai-allowance`), 'manage_caps');
    for (const reply of [await setRole(browser, me.actor.id, 'viewer'), await browser.post(`/v1/people/${me.actor.id}/sign-out`), await setRole(owner, me.actor.id, 'admin')]) {
      assert.deepEqual([reply.status, reply.body.error], [409, 'owner_cannot_be_changed']);
    }
    assert.equal((await browser.del(`/v1/people/${me.actor.id}`)).status, 409);
    assert.equal((await browser.del(`/v1/people/${viewer.actorId}`)).status, 204);
    assert.equal((await setRole(browser, viewer.actorId, 'viewer')).status, 404, 'removed');
    assert.equal((await setRole(owner, newId(), 'viewer')).status, 404);
    for (const role of ['owner', 'contributor']) assert.equal((await setRole(owner, other.actorId, role)).status, 400);
    assert.equal((await owner.del(`/v1/people/${other.actorId}`)).status, 204, 'the owner removes an admin');
    assert.equal((await other.browser.get('/v1/me')).status, 401);
  });

  test('approvers, viewers and tokens reach none of it', async () => {
    const target = await join('viewer');
    const token = await owner.post('/v1/tokens', { name: 't', scopes: ['read', 'propose'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    const callers = [(await join('approver')).browser, (await join('viewer')).browser, session(api.base, { bearer: token.body.secret })];
    for (const caller of callers) {
      assert.equal((await caller.get('/v1/team')).status, 403);
      assert.equal((await setRole(caller, target.actorId, 'approver')).status, 403);
      assert.equal((await caller.post(`/v1/people/${target.actorId}/sign-out`)).status, 403);
    }
  });

  test('a role counts from the next request; leaving a role takes what came with it', async () => {
    const person = await join('approver');
    await api.db.orm.insert(memberAiAllowance).values({
      id: newId(), workspaceId: me.workspace.id, actorId: person.actorId, allowed: true, topTierAllowed: true, allowedAt: new Date(),
      createdByActorId: me.actor.id, updatedByActorId: me.actor.id,
    });
    assert.ok((await allowed(person.browser)).includes('ai_execute'));
    assert.equal((await setRole(owner, person.actorId, 'viewer')).status, 200);
    assert.deepEqual(await allowed(person.browser), ['read']);
    assert.deepEqual((await lastAudit('member.role_set'))!.details, { role: 'viewer', previousRole: 'approver', aiAllowanceRemoved: true });
    assert.equal((await setRole(owner, person.actorId, 'approver')).status, 200);
    assert.ok(!(await allowed(person.browser)).includes('ai_execute'), 'the allowance does not come back with the role');

    assert.equal((await setRole(owner, person.actorId, 'admin')).status, 200);
    const link = CreatedInvitationResponse.parse((await person.browser.post('/v1/people/invitations', { role: 'viewer' })).body);
    assert.equal((await setRole(owner, person.actorId, 'viewer')).status, 200);
    assert.equal((await session(api.base).get(`/v1/invitations/${link.path.split('/').pop()}`)).status, 410, 'their unused links stop working');
    const before = await api.db.orm.$count(auditEvent, and(eq(auditEvent.action, 'member.role_set'), eq(auditEvent.targetId, person.actorId)));
    assert.equal((await setRole(owner, person.actorId, 'viewer')).status, 200);
    assert.equal(await api.db.orm.$count(auditEvent, and(eq(auditEvent.action, 'member.role_set'), eq(auditEvent.targetId, person.actorId))), before, 'the same role again is no change');
  });

  test('ending sign-ins ends every browser at once; the person can sign in again', async () => {
    const person = await join('viewer');
    const second = session(api.base);
    await second.signIn(person.login, PASSWORD);
    const reply = await owner.post(`/v1/people/${person.actorId}/sign-out`);
    assert.deepEqual([reply.status, reply.body], [200, { sessionsEnded: 2 }]);
    assert.equal((await person.browser.get('/v1/me')).status, 401);
    assert.equal((await second.get('/v1/me')).status, 401);
    assert.equal((await owner.get('/v1/me')).status, 200);
    assert.equal((await person.browser.signIn(person.login, PASSWORD)).status, 200);
    assert.deepEqual((await lastAudit('member.sessions_ended'))!.details, { sessionsEnded: 2 });
  });

  test('the overview: who is in, their sign-ins, in pages, small', async () => {
    const person = await join('viewer');
    const reply = await owner.get('/v1/team?limit=100');
    const team = TeamResponse.parse(reply.body);
    assert.equal(team.total, team.members.length);
    const [self, joined] = [team.members.find(m => m.actorId === me.actor.id)!, team.members.find(m => m.actorId === person.actorId)!];
    assert.deepEqual([self.role, self.manageable, self.password, self.accessLobby], ['owner', false, true, false]);
    assert.deepEqual([joined.sessions, joined.manageable, joined.password], [1, true, true]);
    assert.ok(Math.abs(Date.parse(joined.lastSignInAt!) - Date.now()) < 60_000);
    assert.deepEqual(team.features, { passwordSignIn: true, accessLobby: false, teamSignIn: false, auditLog: true, connector: false, ai: false });
    const pages = [TeamResponse.parse((await owner.get('/v1/team?limit=2')).body), TeamResponse.parse((await owner.get('/v1/team?limit=2&offset=2')).body)];
    assert.deepEqual(pages.flatMap(p => p.members.map(m => m.actorId)), team.members.slice(0, 4).map(m => m.actorId));
    assert.equal((await owner.get('/v1/team?limit=101')).status, 400);
    assert.ok(JSON.stringify(reply.body).length / team.members.length < 400, 'a full page of 100 stays under 40 KB');
  });
});
