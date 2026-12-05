// Integration tests of people, roles and invitations (ADR-0016 slice 1) through real HTTP, under local-signin and
// local-owner. Each suite uses its own freshly created and migrated database, dropped afterwards. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { RequestMethod } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import {
  AcceptInvitationResponse, CreatedInvitationResponse, InvitationCheck, MeResponse, PeopleResponse, RecordDetail,
} from '@poii/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { PUBLIC_INVITATION_PREFIX } from '../src/common/context.interceptor.js';
import { loggedPath } from '../src/common/exception.filter.js';
import { newId } from '../src/common/util.js';
import {
  actor, approval, auditEvent, authSession, authUser, idempotencyKey, invitation, workspaceMember,
} from '../src/db/schema/index.js';
import { DAY, fromNow, session, startApiWith, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, skipIntegration, span, type TestApi } from './helpers.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const MEMBER_PASSWORD = 'a long member password';
const secretOf = (path: string) => path.slice('/invitations/'.length);

/** Every route a controller declares, as [METHOD, path] with each :param filled with a fresh id. */
function declaredRoutes(api: TestApi): Array<{ method: string; template: string; path: string }> {
  const out: Array<{ method: string; template: string; path: string }> = [];
  const names: Record<number, string> = {
    [RequestMethod.GET]: 'GET', [RequestMethod.POST]: 'POST', [RequestMethod.PUT]: 'PUT', [RequestMethod.DELETE]: 'DELETE', [RequestMethod.PATCH]: 'PATCH',
  };
  for (const mod of api.app.get(ModulesContainer).values()) {
    for (const wrapper of mod.controllers.values()) {
      const type = wrapper.metatype as (new (...args: never[]) => unknown) | null;
      if (!type) continue;
      const bases = [Reflect.getMetadata('path', type)].flat() as string[];
      for (const name of Object.getOwnPropertyNames(type.prototype)) {
        const fn = (type.prototype as Record<string, unknown>)[name];
        if (typeof fn !== 'function' || name === 'constructor') continue;
        const paths = Reflect.getMetadata('path', fn) as string | string[] | undefined;
        const method = Reflect.getMetadata('method', fn) as number | undefined;
        if (paths === undefined || method === undefined || !names[method]) continue;
        for (const base of bases) {
          for (const p of [paths].flat()) {
            const template = `/${[base, p].map(s => s.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`;
            out.push({ method: names[method]!, template, path: template.replace(/:[A-Za-z]+/g, () => newId()) });
          }
        }
      }
    }
  }
  return out;
}

describe('people and invitations under local-signin (integration)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let ownerActorId: string;
  let logins = 0;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    ownerActorId = MeResponse.parse((await owner.get('/v1/me')).body).actor.id;
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  async function invite(role: 'approver' | 'viewer') {
    const reply = await owner.post('/v1/people/invitations', { role });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    const created = CreatedInvitationResponse.parse(reply.body);
    return { ...created, secret: secretOf(created.path) };
  }

  /** Invites and accepts: a signed-in browser for a new person with `role`. */
  async function join(role: 'approver' | 'viewer', displayName = `${role} ${++logins}`) {
    const { secret, invitation: inv } = await invite(role);
    const browser = session(api.base);
    const login = `${role}${logins}_${Date.now() % 100000}`;
    const reply = await browser.post(`/v1/invitations/${secret}/accept`, { login, password: MEMBER_PASSWORD, displayName });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    const accepted = AcceptInvitationResponse.parse(reply.body);
    assert.equal(accepted.signedIn, true);
    assert.ok(browser.cookie, 'the accept answered with a session cookie');
    return { browser, login, actorId: accepted.actorId, invitationId: inv.id, secret };
  }

  /** A source and a candidate record citing it, made by the owner. */
  async function candidate(tag: string) {
    const content = `People fixture ${tag} ${Date.now()}\nWe decided to keep the queue.\n`;
    const source = await owner.post('/v1/sources', { title: `People ${tag}`, kind: 'paste', content });
    assert.equal(source.status, 201, JSON.stringify(source.body));
    const r = await owner.post('/v1/records', {
      kind: 'decision', title: `Keep the queue ${tag}`, statementMode: 'quoted', statedRole: 'unknown',
      evidence: [{ sourceId: source.body.id, ...span(content, 'We decided to keep the queue.') }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return { sourceId: source.body.id as string, record: RecordDetail.parse(r.body) };
  }

  test('the owner is the one member with the owner role; me says so; only manage_people sees the people list', async () => {
    const me = MeResponse.parse((await owner.get('/v1/me')).body);
    assert.equal(me.role, 'owner');
    assert.ok(me.allowed?.includes('manage_people'));
    assert.deepEqual(me.capabilities, { canConfirm: true, canDelete: true, canPropose: true }, 'unchanged for the owner');
    const people = PeopleResponse.parse((await owner.get('/v1/people')).body);
    const self = people.members.find(m => m.actorId === ownerActorId);
    assert.ok(self);
    assert.equal(self.role, 'owner');
    assert.equal(self.invitedByActorId, null);
    assert.equal(self.removedAt, null);
  });

  test('an invitation shows its secret once, in the link path; only its SHA-256 is stored; the check says nothing about the workspace', async () => {
    const created = await invite('viewer');
    assert.match(created.path, /^\/invitations\/poii_inv_[A-Za-z0-9_-]{43}$/);
    const stored = (await api.db.orm.select().from(invitation).where(eq(invitation.id, created.invitation.id)))[0]!;
    assert.equal(stored.secretSha256, sha(created.secret));
    assert.ok(!JSON.stringify(stored).includes(created.secret), 'the row never holds the secret');
    assert.equal(stored.role, 'viewer');
    const days = (stored.expiresAt.getTime() - stored.createdAt.getTime()) / 86_400_000;
    assert.ok(days > 6.99 && days < 7.01, `valid for 7 days, was ${days}`);

    const people = await owner.get('/v1/people');
    assert.ok(!JSON.stringify(people.body).includes(created.secret), 'the list never shows it');
    assert.ok(PeopleResponse.parse(people.body).invitations.some(i => i.id === created.invitation.id));

    // An Idempotency-Key never stores the reply that holds the secret.
    const keyed = await owner.post('/v1/people/invitations', { role: 'approver' }, { 'idempotency-key': `inv-${Date.now()}` });
    assert.equal(keyed.status, 201);
    const replays = await api.db.orm.select().from(idempotencyKey);
    assert.ok(!JSON.stringify(replays).includes(secretOf(keyed.body.path)), 'no stored replay holds an invitation secret');

    const check = await session(api.base).get(`/v1/invitations/${created.secret}`);
    assert.equal(check.status, 200, JSON.stringify(check.body));
    assert.deepEqual(Object.keys(check.body).sort(), ['expiresAt', 'role']);
    assert.equal(InvitationCheck.parse(check.body).role, 'viewer');

    const events = await api.db.orm.select().from(auditEvent).where(sql`${auditEvent.action} like 'invitation.%' or ${auditEvent.action} like 'member.%'`);
    assert.ok(events.some(e => e.action === 'invitation.created' && e.targetId === created.invitation.id));
    assert.ok(!JSON.stringify(events).includes(created.secret), 'no audit event holds the secret');
  });

  test('accepting creates the person, the membership and a working sign-in; the link is single-use', async () => {
    const { browser, login, actorId, invitationId, secret } = await join('viewer', 'Vera Viewer');
    const me = MeResponse.parse((await browser.get('/v1/me')).body);
    assert.equal(me.actor.id, actorId);
    assert.equal(me.actor.kind, 'person');
    assert.equal(me.actor.displayName, 'Vera Viewer');
    assert.equal(me.actor.authority, null);
    assert.equal(me.role, 'viewer');
    assert.deepEqual(me.allowed, ['read']);
    assert.deepEqual(me.capabilities, { canConfirm: false, canDelete: false, canPropose: false });

    const member = (await api.db.orm.select().from(workspaceMember).where(eq(workspaceMember.actorId, actorId)))[0]!;
    assert.equal(member.role, 'viewer');
    assert.equal(member.invitedByActorId, ownerActorId);
    const used = (await api.db.orm.select().from(invitation).where(eq(invitation.id, invitationId)))[0]!;
    assert.ok(used.usedAt);
    assert.equal(used.usedByActorId, actorId);
    const user = (await api.db.orm.select().from(authUser).where(eq(authUser.actorId, actorId)))[0]!;
    assert.equal(user.username, login.toLowerCase());
    assert.match(user.email, /^member-.+@poii\.invalid$/);

    // The password works for a later sign-in too.
    assert.equal((await browser.post('/v1/auth/sign-out', {})).status, 200);
    assert.equal((await browser.get('/v1/me')).status, 401);
    const again = session(api.base);
    assert.equal((await again.signIn(login, MEMBER_PASSWORD)).status, 200);
    assert.equal(MeResponse.parse((await again.get('/v1/me')).body).actor.id, actorId);

    // Used once: the same link is refused, by the check and by a second accept.
    const reuse = await session(api.base).post(`/v1/invitations/${secret}/accept`, { login: 'someoneelse', password: MEMBER_PASSWORD, displayName: 'Other' });
    assert.equal(reuse.status, 410);
    assert.equal(reuse.body.error, 'invitation_used');
    assert.equal((await session(api.base).get(`/v1/invitations/${secret}`)).body.error, 'invitation_used');
    assert.equal((await api.db.orm.select().from(authUser).where(eq(authUser.username, 'someoneelse'))).length, 0, 'no user left behind');

    const actions = (await api.db.orm.select({ action: auditEvent.action, actorId: auditEvent.actorId }).from(auditEvent)
      .where(and(eq(auditEvent.actorId, actorId)))).map(e => e.action);
    for (const action of ['invitation.used', 'member.joined', 'member.role_set', 'auth.signed_in']) assert.ok(actions.includes(action), action);
  });

  test('two accepts of one link at the same moment: one person joins, the other gets invitation_used and leaves no user', async () => {
    const { secret } = await invite('viewer');
    const tries = await Promise.all(['racer_a', 'racer_b'].map(login =>
      session(api.base).post(`/v1/invitations/${secret}/accept`, { login, password: MEMBER_PASSWORD, displayName: login })));
    assert.deepEqual(tries.map(t => t.status).sort(), [201, 410]);
    const users = await api.db.orm.select().from(authUser).where(sql`${authUser.username} in ('racer_a', 'racer_b')`);
    assert.equal(users.length, 1);
    assert.ok(users[0]!.actorId);
  });

  test('revoked, expired, unknown and malformed links are refused; revoking twice is a no-op', async () => {
    const revoked = await invite('approver');
    assert.equal((await owner.del(`/v1/people/invitations/${revoked.invitation.id}`)).status, 204);
    assert.equal((await owner.del(`/v1/people/invitations/${revoked.invitation.id}`)).status, 204);
    const r1 = await session(api.base).get(`/v1/invitations/${revoked.secret}`);
    assert.deepEqual([r1.status, r1.body.error], [410, 'invitation_revoked']);
    const r2 = await session(api.base).post(`/v1/invitations/${revoked.secret}/accept`, { login: 'too_late', password: MEMBER_PASSWORD, displayName: 'Late' });
    assert.deepEqual([r2.status, r2.body.error], [410, 'invitation_revoked']);
    assert.ok(!PeopleResponse.parse((await owner.get('/v1/people')).body).invitations.some(i => i.id === revoked.invitation.id));

    const expired = await invite('viewer');
    await api.db.orm.update(invitation).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invitation.id, expired.invitation.id));
    const e1 = await session(api.base).get(`/v1/invitations/${expired.secret}`);
    assert.deepEqual([e1.status, e1.body.error], [410, 'invitation_expired']);
    const e2 = await session(api.base).post(`/v1/invitations/${expired.secret}/accept`, { login: 'expired_one', password: MEMBER_PASSWORD, displayName: 'Late' });
    assert.deepEqual([e2.status, e2.body.error], [410, 'invitation_expired']);

    for (const secret of [`poii_inv_${'A'.repeat(43)}`, 'not-a-secret', expired.secret.slice(0, -1)]) {
      const u = await session(api.base).get(`/v1/invitations/${secret}`);
      assert.deepEqual([u.status, u.body.error], [404, 'invitation_not_found'], secret);
    }
    const used = await join('viewer');
    const u = await owner.del(`/v1/people/invitations/${used.invitationId}`);
    assert.deepEqual([u.status, u.body.error], [409, 'invitation_used']);
    assert.equal((await owner.del(`/v1/people/invitations/${newId()}`)).status, 404);
  });

  test('accept applies the owner\'s password and login rules, refuses a taken login and a cross-site request, and keeps the link', async () => {
    const { secret, invitation: inv } = await invite('viewer');
    const anon = session(api.base);
    const short = await anon.post(`/v1/invitations/${secret}/accept`, { login: 'shorty', password: 'too short', displayName: 'Short' });
    assert.deepEqual([short.status, short.body.error], [400, 'validation_failed']);
    const badLogin = await anon.post(`/v1/invitations/${secret}/accept`, { login: 'no spaces allowed', password: MEMBER_PASSWORD, displayName: 'Bad' });
    assert.deepEqual([badLogin.status, badLogin.body.error], [400, 'validation_failed']);
    const taken = await anon.post(`/v1/invitations/${secret}/accept`, { login: 'OWNER', password: MEMBER_PASSWORD, displayName: 'Impostor' });
    assert.deepEqual([taken.status, taken.body.error], [409, 'login_taken']);
    const forged = await session(api.base, { csrf: false }).post(`/v1/invitations/${secret}/accept`, { login: 'forged', password: MEMBER_PASSWORD, displayName: 'Forged' });
    assert.deepEqual([forged.status, forged.body.error], [403, 'csrf_rejected']);
    const crossSite = await session(api.base, { origin: 'https://evil.example' }).post(`/v1/invitations/${secret}/accept`, { login: 'forged', password: MEMBER_PASSWORD, displayName: 'Forged' });
    assert.equal(crossSite.status, 403);
    const still = (await api.db.orm.select().from(invitation).where(eq(invitation.id, inv.id)))[0]!;
    assert.equal(still.usedAt, null, 'refused accepts do not use the link');
    assert.equal((await anon.get(`/v1/invitations/${secret}`)).status, 200);
    // HTTP sign-up stays closed: an invitation is the only way in.
    const signUp = await session(api.base).post('/v1/auth/sign-up/email', { name: 'x', email: 'x@poii.invalid', password: MEMBER_PASSWORD });
    assert.equal(signUp.status, 403);
  });

  test('a viewer reads, and every write endpoint answers 403', async () => {
    const { browser: viewer } = await join('viewer');
    const { sourceId, record } = await candidate('viewer');
    for (const path of ['/v1/me', '/v1/sources', `/v1/sources/${sourceId}`, '/v1/records', `/v1/records/${record.id}`, '/v1/actors', '/v1/projects']) {
      const r = await viewer.get(path);
      assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`);
    }
    // Writes that are the viewer's own, not the workspace's: their display settings and "since your last visit".
    // Read-class POSTs: a context pack, the agent-instructions export and a conversation-import preview only read
    // (docs/api.md, capability table). Page timing is the viewer's own browser reporting how fast pages were, and error
    // counts the web app reporting what failed for the viewer: both add to counts on /metrics and change nothing in the
    // workspace (ADR-0015 Targets).
    const ownOrReadOnly = new Set([
      'PATCH /v1/me/settings', 'POST /v1/me/visit', 'POST /v1/exports/context-pack', 'POST /v1/exports/agent-instructions',
      'POST /v1/imports/conversations/preview', 'POST /v1/page-timing', 'POST /v1/web-errors',
    ]);
    const writes = declaredRoutes(api).filter(r => r.method !== 'GET' && !r.template.startsWith(PUBLIC_INVITATION_PREFIX));
    assert.ok(writes.length > 40, `found ${writes.length} write routes`);
    const wrong: string[] = [];
    for (const route of writes) {
      if (ownOrReadOnly.has(`${route.method} ${route.template}`)) continue;
      const reply = await viewer.call(route.method, route.path, {});
      if (reply.status !== 403) wrong.push(`${route.method} ${route.template}: ${reply.status} ${reply.body?.error}`);
    }
    assert.deepEqual(wrong, [], 'every write endpoint refuses a viewer with 403');
    assert.equal((await viewer.post('/v1/page-timing', { route: '/start', device: 'phone', cls: 0 })).status, 204, 'a viewer reports page timing');
    assert.equal((await viewer.post('/v1/web-errors', { side: 'browser', kind: 'error', route: '/start' })).status, 204, 'a viewer\'s browser counts an error');
    // A concrete one, with the code the web app shows.
    const confirm = await viewer.post(`/v1/records/${record.id}/confirm`, {});
    assert.deepEqual([confirm.status, confirm.body.error, confirm.body.details], [403, 'role_not_allowed', { role: 'viewer', capability: 'confirm' }]);
  });

  test('an approver confirms with delegated authority and is named; cannot delete, manage people or tokens, back up, restore, use AI or loosen never-send', async () => {
    const { browser: approver, actorId } = await join('approver', 'Ada Approver');
    const me = MeResponse.parse((await approver.get('/v1/me')).body);
    assert.equal(me.role, 'approver');
    assert.equal(me.actor.authority, null, 'the role lives in the membership, not on the actor row');
    assert.deepEqual(me.allowed, ['read', 'propose', 'confirm']);
    assert.deepEqual(me.capabilities, { canConfirm: true, canDelete: false, canPropose: true });

    const { record } = await candidate('approver');
    const confirmed = await approver.post(`/v1/records/${record.id}/confirm`, { note: 'checked' });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    const detail = RecordDetail.parse(confirmed.body);
    assert.equal(detail.reviewState, 'confirmed');
    const row = (await api.db.orm.select().from(approval).where(eq(approval.recordId, record.id)))[0]!;
    assert.equal(row.authority, 'delegated');
    assert.equal(row.approvedByActorId, actorId);
    assert.ok(JSON.stringify(detail).includes('Ada Approver'), 'the record names who confirmed');

    const { record: other } = await candidate('approver-reject');
    const rejected = await approver.post(`/v1/records/${other.id}/reject`, { reason: 'not what was said' });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));

    const refused = async (reply: { status: number; body: any }, code = 'role_not_allowed') => {
      assert.equal(reply.status, 403, JSON.stringify(reply.body));
      assert.equal(reply.body.error, code);
    };
    await refused(await approver.del(`/v1/records/${record.id}`));
    await refused(await approver.get('/v1/people'));
    await refused(await approver.post('/v1/people/invitations', { role: 'viewer' }));
    await refused(await approver.del(`/v1/people/${ownerActorId}`));
    await refused(await approver.post('/v1/tokens', { name: 'x', scopes: ['read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() }), 'owner_required');
    await refused(await approver.get('/v1/tokens'), 'owner_required');
    await refused(await approver.post('/v1/backup', {}));
    await refused(await approver.post('/v1/backups', {}));
    await refused(await approver.get('/v1/backups'));
    await refused(await approver.post('/v1/restore', {}));
    await refused(await approver.post('/v1/ai/execute', {}));

    // Never-send: an approver may make a project stricter, never looser (ADR-0015 §5).
    const project = await owner.post('/v1/projects', { name: `Never-send ${Date.now()}`, neverSendDefault: true });
    assert.equal(project.status, 201, JSON.stringify(project.body));
    await refused(await approver.patch(`/v1/projects/${project.body.id}`, { neverSendDefault: false }));
    const owned = await owner.patch(`/v1/projects/${project.body.id}`, { neverSendDefault: false });
    assert.equal(owned.status, 200, JSON.stringify(owned.body));
  });

  test('rules and merging or archiving labels are the owner\'s; an approver still decides label and link suggestions', async () => {
    const { browser: approver } = await join('approver');
    const refused = async (reply: { status: number; body: any }, what: string) => {
      assert.equal(reply.status, 403, `${what}: ${JSON.stringify(reply.body)}`);
      assert.equal(reply.body.error, 'role_not_allowed', what);
      assert.equal(reply.body.details?.capability, 'manage_organising', what);
    };
    const tag = `org${Date.now()}`;
    const project = await owner.post('/v1/projects', { name: `Organising ${tag}` });
    assert.equal(project.status, 201, JSON.stringify(project.body));
    const source = await owner.post('/v1/sources', { title: `Harbour ${tag}`, kind: 'paste', content: `Harbour ${tag}\nWe keep one region.\n` });
    const other = await owner.post('/v1/sources', { title: `Quay ${tag}`, kind: 'paste', content: `Quay ${tag}\nWe keep two regions.\n` });
    const from = await owner.post('/v1/labels', { kind: 'tag', name: `from ${tag}` });
    const into = await owner.post('/v1/labels', { kind: 'tag', name: `into ${tag}` });
    for (const r of [source, other, from, into]) assert.equal(r.status, 201, JSON.stringify(r.body));

    // Rules: create, change, run, undo and remove are the owner's.
    const ruleBody = { name: `Harbour ${tag}`, condition: { titleContains: `harbour ${tag}` }, action: { projectId: project.body.id } };
    await refused(await approver.post('/v1/rules', ruleBody), 'create a rule');
    const rule = await owner.post('/v1/rules', ruleBody);
    assert.equal(rule.status, 201, JSON.stringify(rule.body));
    const ruleId = rule.body.rule.id as string;
    await refused(await approver.patch(`/v1/rules/${ruleId}`, { name: 'renamed' }), 'change a rule');
    await refused(await approver.post(`/v1/rules/${ruleId}/run`, {}), 'run a rule');
    await refused(await approver.post(`/v1/rules/${ruleId}/undo`, {}), 'undo a rule');
    await refused(await approver.del(`/v1/rules/${ruleId}`), 'remove a rule');
    assert.equal((await owner.post(`/v1/rules/${ruleId}/run`, {})).status, 200, 'the owner runs it');

    // Labels: merging and archiving are the owner's; an approver still creates and renames.
    await refused(await approver.post(`/v1/labels/${from.body.id}/merge`, { into: into.body.id }), 'merge labels');
    await refused(await approver.patch(`/v1/labels/${from.body.id}`, { archived: true }), 'archive a label');
    assert.equal((await approver.patch(`/v1/labels/${from.body.id}`, { description: 'renamed by an approver' })).status, 200);
    assert.equal((await owner.patch(`/v1/labels/${into.body.id}`, { archived: true })).status, 200, 'the owner archives');
    assert.equal((await owner.post(`/v1/labels/${from.body.id}/merge`, { into: (await owner.post('/v1/labels', { kind: 'tag', name: `target ${tag}` })).body.id })).status, 200, 'the owner merges');

    // Suggestions made by an agent token: the approver confirms one and rejects the other.
    const minted = await owner.post('/v1/tokens', { name: `suggester ${tag}`, scopes: ['propose'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    const agent = session(api.base, { bearer: minted.body.secret });
    const label = await owner.post('/v1/labels', { kind: 'tag', name: `suggested ${tag}` });
    const suggestion = await agent.post('/v1/assignments', { labelId: label.body.id, target: { sourceId: source.body.id } });
    assert.equal(suggestion.status, 201, JSON.stringify(suggestion.body));
    assert.equal(suggestion.body.state, 'suggested');
    const decided = await approver.patch(`/v1/assignments/${suggestion.body.id}`, { state: 'confirmed' });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(decided.body.state, 'confirmed');
    const link = await agent.post('/v1/links', { fromSourceId: source.body.id, toSourceId: other.body.id, kind: 'supports' });
    assert.equal(link.status, 201, JSON.stringify(link.body));
    assert.equal(link.body.state, 'suggested');
    const rejected = await approver.patch(`/v1/links/${link.body.id}`, { state: 'rejected' });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
    assert.equal(rejected.body.state, 'rejected');
  });

  test('removal takes effect on the next request: sessions are gone, sign-in is refused, the history stays', async () => {
    const { browser: viewer, login, actorId } = await join('viewer', 'Removed Ruth');
    const laptop = session(api.base);
    assert.equal((await laptop.signIn(login, MEMBER_PASSWORD)).status, 200);
    assert.equal((await viewer.get('/v1/me')).status, 200);
    const userId = (await api.db.orm.select({ id: authUser.id }).from(authUser).where(eq(authUser.actorId, actorId)))[0]!.id;
    assert.equal((await api.db.orm.select().from(authSession).where(eq(authSession.userId, userId))).length, 2);

    assert.equal((await owner.del(`/v1/people/${actorId}`)).status, 204);
    assert.equal((await api.db.orm.select().from(authSession).where(eq(authSession.userId, userId))).length, 0, 'every session ended');
    for (const browser of [viewer, laptop]) assert.equal((await browser.get('/v1/me')).status, 401);
    const back = await session(api.base).signIn(login, MEMBER_PASSWORD);
    assert.equal(back.status, 401);
    assert.equal(back.body.code, 'MEMBERSHIP_REMOVED');

    const people = PeopleResponse.parse((await owner.get('/v1/people')).body);
    assert.ok(people.members.find(m => m.actorId === actorId)?.removedAt, 'the membership is kept, marked removed');
    assert.equal((await api.db.orm.select().from(actor).where(eq(actor.id, actorId))).length, 1, 'the person stays for attribution');
    const removed = (await api.db.orm.select().from(auditEvent).where(and(eq(auditEvent.action, 'member.removed'), eq(auditEvent.targetId, actorId))))[0]!;
    assert.equal(removed.actorId, ownerActorId);
    assert.equal((removed.details as { sessionsEnded?: number }).sessionsEnded, 2);
    assert.equal((await owner.del(`/v1/people/${actorId}`)).status, 204, 'removing twice is a no-op');
    assert.equal((await owner.del(`/v1/people/${newId()}`)).status, 404);
  });

  test('the membership is checked on every request: a session that outlives the membership gets 401 membership_removed', async () => {
    const { browser: approver, actorId } = await join('approver');
    assert.equal((await approver.get('/v1/me')).status, 200);
    // Ended behind the API's back (as a concurrent removal would), so the session row is still there.
    await api.db.orm.update(workspaceMember).set({ removedAt: new Date() }).where(eq(workspaceMember.actorId, actorId));
    const reply = await approver.get('/v1/me');
    assert.deepEqual([reply.status, reply.body.error], [401, 'membership_removed']);
    const write = await approver.post('/v1/sources', { title: 'after removal', kind: 'paste', content: 'nothing' });
    assert.deepEqual([write.status, write.body.error], [401, 'membership_removed']);
  });

  test('the owner cannot be removed, and the database refuses a second active owner', async () => {
    const reply = await owner.del(`/v1/people/${ownerActorId}`);
    assert.deepEqual([reply.status, reply.body.error], [409, 'owner_cannot_be_removed']);
    const workspaceId = MeResponse.parse((await owner.get('/v1/me')).body).workspace.id;
    const second = (await api.db.orm.insert(actor).values({
      id: newId(), workspaceId, kind: 'person', displayName: 'Second owner', authority: 'owner', details: {},
    }).returning())[0]!;
    await assert.rejects(
      api.db.orm.insert(workspaceMember).values({ id: newId(), workspaceId, actorId: second.id, role: 'owner', createdByActorId: ownerActorId }),
      (error: { cause?: { constraint?: string } }) => error.cause?.constraint === 'workspace_member_one_owner',
    );
    // A person whose actor row says owner but who has no owner membership is not the owner.
    assert.equal((await owner.get('/v1/me')).status, 200);
  });

  test('an invitation\'s secret never reaches a log line', () => {
    assert.equal(loggedPath({ url: '/v1/invitations/poii_inv_secretpart/accept' }), '/v1/invitations/:secret/accept');
    assert.equal(loggedPath({ url: '/V1/Invitations/poii_inv_secretpart?x=1' }), '/V1/Invitations/:secret');
    assert.equal(loggedPath({ url: '/v1/people/invitations' }), '/v1/people/invitations');
  });
});

describe('people under local-owner (integration)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;

  before(async () => {
    database = await createFreshDatabase();
    api = await startApiWith(database.url);
    owner = session(api.base);
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('the owner is listed; invitations need local-signin, with a clear code', async () => {
    const me = MeResponse.parse((await owner.get('/v1/me')).body);
    assert.equal(me.role, 'owner');
    const people = PeopleResponse.parse((await owner.get('/v1/people')).body);
    assert.deepEqual(people.members.map(m => [m.actorId, m.role]), [[me.actor.id, 'owner']]);
    const create = await owner.post('/v1/people/invitations', { role: 'viewer' });
    assert.deepEqual([create.status, create.body.error], [409, 'invitations_need_local_signin']);
    const check = await owner.get(`/v1/invitations/poii_inv_${'A'.repeat(43)}`);
    assert.deepEqual([check.status, check.body.error], [409, 'invitations_need_local_signin']);
    const accept = await owner.post(`/v1/invitations/poii_inv_${'A'.repeat(43)}/accept`, { login: 'someone', password: MEMBER_PASSWORD, displayName: 'X' });
    assert.deepEqual([accept.status, accept.body.error], [409, 'invitations_need_local_signin']);
    const remove = await owner.del(`/v1/people/${me.actor.id}`);
    assert.deepEqual([remove.status, remove.body.error], [409, 'owner_cannot_be_removed']);
  });
});
