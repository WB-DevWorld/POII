// Team sign-in (ADR-0016 Amendment 1, part C) through real HTTP against a fresh, migrated database: invited people join
// and sign in with AccessLobby, connect it, and are signed out by it. AccessLobby is MOCKED (test/accesslobby-mock.ts).
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { config } from '../src/config.js';
import { auditEvent, authAccount, authSession, authUser, authVerification, identityLink, invitation, workspaceMember } from '../src/db/schema/index.js';
import { startMockAccessLobby, type MockAccessLobby, type MockLogin } from './accesslobby-mock.js';
import { session, startSigninApi, WEB_ORIGIN, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, skipIntegration, type TestApi } from './helpers.js';

const CLIENT_ID = 'poii-test';
const REDIRECT_URI = `${WEB_ORIGIN}/signin/accesslobby/callback`;
const MEMBER_PASSWORD = 'a long member password';
let n = 0;
const lobbyPerson = (over: Partial<MockLogin> = {}): MockLogin => {
  n += 1;
  return { sub: `team-subject-${n}`, personId: `0b0e5a51-0000-4000-8000-${String(n).padStart(12, '0')}`, sid: `team-sid-${n}`, ...over };
};

test('POII_TEAM_SIGNIN_ENABLED: off unless true; anything else stops the start', () => {
  const env = { DATABASE_URL: 'postgres://unused', WEB_BASE_URL: 'http://localhost:3000' };
  assert.equal(config(env).teamSignIn, false);
  assert.equal(config({ ...env, POII_TEAM_SIGNIN_ENABLED: '' }).teamSignIn, false);
  assert.equal(config({ ...env, POII_TEAM_SIGNIN_ENABLED: 'false' }).teamSignIn, false);
  assert.equal(config({ ...env, POII_TEAM_SIGNIN_ENABLED: 'true' }).teamSignIn, true);
  assert.throws(() => config({ ...env, POII_TEAM_SIGNIN_ENABLED: 'yes' }), /POII_TEAM_SIGNIN_ENABLED/);
});

describe('team sign-in with AccessLobby (integration; AccessLobby MOCKED)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let mock: MockAccessLobby;
  let owner: Browserish;

  const env = () => ({
    POII_ACCESSLOBBY_ISSUER: mock.issuer, POII_ACCESSLOBBY_CLIENT_ID: CLIENT_ID, POII_ACCESSLOBBY_API_URL: mock.base,
    POII_ACCESSLOBBY_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), POII_TEAM_ADMIN_ENABLED: 'true',
  });
  const invite = async (role: 'approver' | 'viewer' = 'approver') => {
    const made = await owner.post('/v1/people/invitations', { role });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    return (made.body.path as string).slice('/invitations/'.length);
  };
  async function finish(browser: Browserish, started: { url: string; binding: string }, login: MockLogin) {
    mock.nextLogin = login;
    const back = await mock.authorize(started.url);
    return browser.post('/v1/auth/accesslobby/callback', { ...back, binding: started.binding });
  }
  async function join(browser: Browserish, secret: string, login: MockLogin, displayName = 'Lobby Joiner') {
    const started = await browser.post('/v1/auth/accesslobby/join', { secret, displayName });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return finish(browser, started.body, login);
  }
  async function signIn(browser: Browserish, login: MockLogin) {
    const started = await browser.post('/v1/auth/accesslobby/sign-in', {});
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return finish(browser, started.body, login);
  }
  async function passwordMember(login: string) {
    const browser = session(api.base);
    const accepted = await browser.post(`/v1/invitations/${await invite()}/accept`, { login, password: MEMBER_PASSWORD, displayName: login });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
    return browser;
  }
  const counts = async () => ({
    users: (await api.db.orm.select().from(authUser)).length,
    members: (await api.db.orm.select().from(workspaceMember)).length,
    links: (await api.db.orm.select().from(identityLink)).length,
    used: (await api.db.orm.select().from(invitation)).filter(i => i.usedAt).length,
    sessions: (await api.db.orm.select().from(authSession)).length,
  });

  before(async () => {
    database = await createFreshDatabase();
    mock = await startMockAccessLobby({ clientId: CLIENT_ID, redirectUri: REDIRECT_URI });
    api = await startSigninApi(database.url, { ...env(), POII_TEAM_SIGNIN_ENABLED: 'true' });
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
  });
  after(async () => {
    await api?.close();
    await mock?.close();
    await database?.drop();
  });

  test('joining: a fresh AccessLobby sign-in, then a person with the invited role, a link, a session and no password', async () => {
    const secret = await invite('viewer');
    const browser = session(api.base);
    const started = await browser.post('/v1/auth/accesslobby/join', { secret, displayName: '  Ada Lobby  ' });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const q = new URL(started.body.url).searchParams;
    assert.equal(q.get('prompt'), 'login');
    assert.equal(q.get('max_age'), '0');
    const flows = JSON.stringify(await api.db.orm.select().from(authVerification));
    assert.ok(!flows.includes(secret), 'the invitation secret is never stored');
    const login = lobbyPerson({ email: 'someone@example.test' });
    const reply = await finish(browser, started.body, login);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.deepEqual(reply.body, { intent: 'join' });

    const me = await browser.get('/v1/me');
    assert.equal(me.status, 200, JSON.stringify(me.body));
    assert.equal(me.body.actor.displayName, 'Ada Lobby');
    assert.ok(me.body.allowed.includes('read') && !me.body.allowed.includes('confirm'), 'a viewer');
    const user = (await api.db.orm.select().from(authUser).where(eq(authUser.actorId, me.body.actor.id)))[0]!;
    assert.match(user.email, /^member-.*@poii\.invalid$/, 'the AccessLobby address is never kept');
    assert.equal(user.username, null);
    assert.equal((await api.db.orm.select().from(authAccount).where(eq(authAccount.userId, user.id))).length, 0);
    const status = (await browser.get('/v1/auth/accesslobby/status')).body;
    assert.equal(status.sessionVia, 'accesslobby');
    assert.equal(status.hasPassword, false);
    assert.equal(status.teamSignIn, true);
    const actions = (await api.db.orm.select().from(auditEvent).where(eq(auditEvent.actorId, me.body.actor.id))).map(a => a.action);
    for (const action of ['invitation.used', 'member.joined', 'member.role_set', 'identity.accesslobby_linked', 'auth.signed_in']) {
      assert.equal(actions.filter(a => a === action).length, 1, action);
    }
    const team = (await owner.get('/v1/team')).body;
    assert.equal(team.features.teamSignIn, true);
    const row = team.members.find((m: { actorId: string }) => m.actorId === me.body.actor.id);
    assert.equal(row.password, false);
    assert.equal(row.accessLobby, true);

    // Unlinking needs a password they do not have: they can never lose their only way in.
    assert.equal((await browser.post('/v1/auth/accesslobby/unlink', { password: 'anything at all here' })).status, 400);
    // The next sign-in is a plain AccessLobby one.
    const later = session(api.base);
    assert.equal((await signIn(later, login)).status, 200);
    assert.equal((await later.get('/v1/me')).body.actor.id, me.body.actor.id);
  });

  test('a link that cannot be used starts nothing, and one used, or withdrawn, meanwhile creates nothing', async () => {
    const browser = session(api.base);
    const unknown = await browser.post('/v1/auth/accesslobby/join', { secret: `poii_inv_${'x'.repeat(43)}`, displayName: 'X' });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, 'INVITATION_NOT_FOUND');
    const secret = await invite();
    const first = (await browser.post('/v1/auth/accesslobby/join', { secret, displayName: 'First' })).body;
    const secondBrowser = session(api.base);
    const second = (await secondBrowser.post('/v1/auth/accesslobby/join', { secret, displayName: 'Second' })).body;
    assert.equal((await finish(browser, first, lobbyPerson())).status, 200);
    const before = await counts();
    const late = await finish(secondBrowser, second, lobbyPerson());
    assert.equal(late.status, 410, JSON.stringify(late.body));
    assert.equal(late.body.code, 'INVITATION_USED');
    assert.equal(secondBrowser.cookie, undefined);
    assert.deepEqual(await counts(), before);
    assert.equal((await browser.post('/v1/auth/accesslobby/join', { secret, displayName: 'Again' })).status, 410);
  });

  test('two people with one link at the same moment: one joins', async () => {
    const secret = await invite();
    const browsers = [session(api.base), session(api.base)];
    const starts = await Promise.all(browsers.map(b => b.post('/v1/auth/accesslobby/join', { secret, displayName: 'Racer' })));
    const before = await counts();
    const callbacks: Array<{ code: string; state: string; iss: string }> = [];
    for (const s of starts) {
      mock.nextLogin = lobbyPerson();
      callbacks.push(await mock.authorize(s.body.url));
    }
    const replies = await Promise.all(browsers.map((b, i) => b.post('/v1/auth/accesslobby/callback', { ...callbacks[i], binding: starts[i]!.body.binding })));
    assert.deepEqual(replies.map(r => r.status).sort(), [200, 410], JSON.stringify(replies.map(r => r.body)));
    const now = await counts();
    assert.deepEqual([now.users - before.users, now.members - before.members, now.links - before.links, now.used - before.used], [1, 1, 1, 1]);
  });

  test('refused at AccessLobby (no entry, unverified email, an old sign-in): nothing is created and the invitation still works', async () => {
    const secret = await invite();
    const before = await counts();
    for (const [over, code] of [[{ entryDenied: true }, 'NO_ACCESS'], [{ emailVerified: false }, 'EMAIL_NOT_VERIFIED'], [{ authTimeOffset: -3600 }, 'STALE_AUTHENTICATION']] as const) {
      const reply = await join(session(api.base), secret, lobbyPerson(over));
      assert.equal(reply.body.code, code, JSON.stringify(reply.body));
    }
    assert.deepEqual(await counts(), before);
    assert.equal((await join(session(api.base), secret, lobbyPerson())).status, 200);
  });

  test('an AccessLobby account someone here already uses cannot join again; the invitation stays unused', async () => {
    const login = lobbyPerson();
    assert.equal((await join(session(api.base), await invite(), login)).status, 200);
    const secret = await invite();
    const before = await counts();
    const again = await join(session(api.base), secret, login);
    assert.equal(again.status, 409, JSON.stringify(again.body));
    assert.equal(again.body.code, 'IDENTITY_ALREADY_LINKED');
    const samePerson = await join(session(api.base), secret, { ...lobbyPerson(), personId: login.personId });
    assert.equal(samePerson.body.code, 'PERSON_ALREADY_LINKED');
    assert.deepEqual(await counts(), before);
  });

  test('a removed person cannot sign in with AccessLobby, and joins again as a new person with a new invitation', async () => {
    const login = lobbyPerson();
    const browser = session(api.base);
    assert.equal((await join(browser, await invite(), login)).status, 200);
    const actorId = (await browser.get('/v1/me')).body.actor.id as string;
    assert.equal((await owner.del(`/v1/people/${actorId}`)).status, 204);
    assert.equal((await browser.get('/v1/me')).status, 401);
    const refused = await signIn(session(api.base), login);
    assert.equal(refused.status, 401, JSON.stringify(refused.body));
    assert.equal(refused.body.code, 'MEMBERSHIP_REMOVED');
    const back = session(api.base);
    assert.equal((await join(back, await invite(), login)).status, 200);
    assert.notEqual((await back.get('/v1/me')).body.actor.id, actorId);
  });

  test('a person who joined with a password connects AccessLobby, signs in with it, and unlinks it', async () => {
    const member = await passwordMember('connector');
    const login = lobbyPerson();
    const status = (await member.get('/v1/auth/accesslobby/status')).body;
    assert.equal(status.canConnect, true);
    assert.equal(status.hasPassword, true);
    const started = await member.post('/v1/auth/accesslobby/link', {});
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal((await finish(member, started.body, login)).status, 200);
    const via = session(api.base);
    assert.equal((await signIn(via, login)).status, 200);
    assert.equal((await via.get('/v1/me')).body.actor.displayName, 'connector');
    assert.equal((await member.post('/v1/auth/accesslobby/unlink', { password: MEMBER_PASSWORD })).status, 200);
    assert.equal((await via.get('/v1/me')).status, 401);
    assert.equal((await member.get('/v1/me')).status, 200);
  });

  test('back-channel logout ends only the sessions from the named AccessLobby sign-in', async () => {
    const login = lobbyPerson();
    const member = await passwordMember('logout_member');
    assert.equal((await finish(member, (await member.post('/v1/auth/accesslobby/link', {})).body, login)).status, 200);
    const phone = session(api.base);
    const laptop = session(api.base);
    assert.equal((await signIn(phone, { ...login, sid: 'sid-phone' })).status, 200);
    assert.equal((await signIn(laptop, { ...login, sid: 'sid-laptop' })).status, 200);
    const bystander = session(api.base);
    assert.equal((await join(bystander, await invite(), lobbyPerson({ sid: 'sid-bystander' }))).status, 200);
    const logout = async (claims: Record<string, unknown>) => assert.equal(
      (await session(api.base, { origin: null, csrf: false }).post('/v1/auth/accesslobby/backchannel-logout', { logout_token: await mock.logoutToken(claims) })).status, 200);
    const alive = async () => Promise.all([phone, laptop, member, bystander, owner].map(async b => (await b.get('/v1/me')).status === 200));
    await logout({ sub: 'someone-else', sid: 'sid-phone' });
    assert.deepEqual(await alive(), [true, true, true, true, true], 'the sid must belong to the subject');
    await logout({ sub: login.sub, sid: 'sid-phone' });
    assert.deepEqual(await alive(), [false, true, true, true, true]);
    await logout({ sub: login.sub });
    assert.deepEqual(await alive(), [false, false, true, true, true], 'without a sid: all of that person’s, never a password session');
  });

  test('switched off: joining is 404, invited people cannot connect or sign in with AccessLobby, their sessions end; the owner is untouched', async () => {
    const login = lobbyPerson();
    const browser = session(api.base);
    assert.equal((await join(browser, await invite(), login)).status, 200);
    const member = await passwordMember('off_member');
    const secret = await invite();
    const off = await startSigninApi(database.url, env());
    try {
      const at = (b: Browserish) => { const s = session(off.base); s.cookie = b.cookie; return s; };
      assert.equal((await session(off.base).post('/v1/auth/accesslobby/join', { secret, displayName: 'X' })).status, 404);
      const linked = at(browser);
      assert.equal((await linked.get('/v1/me')).status, 401);
      assert.equal((await browser.get('/v1/me')).status, 401, 'the session is gone, not only refused');
      const started = (await session(off.base).post('/v1/auth/accesslobby/sign-in', {})).body;
      const refused = await finish(session(off.base), started, login);
      assert.equal(refused.status, 403);
      assert.equal(refused.body.code, 'OWNER_ONLY');
      const link = await at(member).post('/v1/auth/accesslobby/link', {});
      assert.equal(link.body.code, 'OWNER_ONLY');
      assert.equal((await at(member).get('/v1/auth/accesslobby/status')).body.canConnect, false);
      assert.equal((await at(owner).post('/v1/auth/accesslobby/link', {})).status, 200);
      assert.equal((await at(member).get('/v1/me')).status, 200, 'a password session stays');
    } finally {
      await off.close();
    }
  });
});
