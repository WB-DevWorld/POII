// Integration tests of ADR-0012 Amendment 1, items 4 to 6: the verified-email rule, a fresh AccessLobby sign-in for
// Connect, "All connected apps" ending AccessLobby's sign-in, and a different person on the same browser, through real
// HTTP against a fresh, migrated database. AccessLobby itself is MOCKED (test/accesslobby-mock.ts).
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { accessLobbySession, auditEvent, authSession, authUser, identityLink } from '../src/db/schema/index.js';
import { startMockAccessLobby, type MockAccessLobby, type MockLogin } from './accesslobby-mock.js';
import { session, startSigninApi, WEB_ORIGIN, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, skipIntegration, type TestApi } from './helpers.js';

const CLIENT_ID = 'poii-test';
const REDIRECT_URI = `${WEB_ORIGIN}/signin/accesslobby/callback`;
/** Test-only value, never a real key. */
const KEY = Buffer.alloc(32, 6).toString('base64');
const OWNER: MockLogin = { sub: 'subject-v', personId: '0b0e5a51-0000-4000-8000-0000000000c1', sid: 'issuer-session-v' };

describe('AccessLobby sign-in rules (integration; AccessLobby MOCKED)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let mock: MockAccessLobby;

  async function flow(browser: Browserish, intent: 'sign-in' | 'link', login: MockLogin, body: Record<string, unknown> = {}) {
    const started = await browser.post(`/v1/auth/accesslobby/${intent}`, body);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    mock.nextLogin = login;
    const back = await mock.authorize(started.body.url);
    return browser.post('/v1/auth/accesslobby/callback', { code: back.code, state: back.state, iss: back.iss, binding: started.body.binding });
  }

  const links = () => api.db.orm.select().from(identityLink);
  const sessionCount = async () => (await api.db.orm.select().from(authSession)).length;
  const audits = (action: string) => api.db.orm.select().from(auditEvent).where(eq(auditEvent.action, action));

  before(async () => {
    database = await createFreshDatabase();
    mock = await startMockAccessLobby({ clientId: CLIENT_ID, redirectUri: REDIRECT_URI });
    api = await startSigninApi(database.url, {
      POII_ACCESSLOBBY_ISSUER: mock.issuer, POII_ACCESSLOBBY_CLIENT_ID: CLIENT_ID, POII_ACCESSLOBBY_API_URL: mock.base,
      POII_ACCESSLOBBY_ENCRYPTION_KEY: KEY, POII_ACCESSLOBBY_WEB_URL: 'https://app.lobby.example.test',
    });
  });

  after(async () => {
    await api?.close();
    await mock?.close();
    await database?.drop();
  });

  test('status names AccessLobby\'s verify-email page', async () => {
    const status = await session(api.base).get('/v1/auth/accesslobby/status');
    assert.equal(status.body.verifyEmailUrl, 'https://app.lobby.example.test/verify-email');
    assert.equal(status.body.requestEntryUrl, null, 'the ask-to-be-let-in link is off unless switched on');
  });

  test('Connect needs a verified email and an AccessLobby sign-in made inside the flow (prompt=login, max_age=0, auth_time)', async () => {
    const owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    for (const emailVerified of [false, null] as const) {
      const refused = await flow(owner, 'link', { ...OWNER, emailVerified });
      assert.equal(refused.status, 403, String(emailVerified));
      assert.equal(refused.body.code, 'EMAIL_NOT_VERIFIED');
    }
    assert.ok((await audits('identity.accesslobby_signin_refused')).some(a => (a.details as { reason?: string }).reason === 'email_not_verified'));
    for (const authTimeOffset of [-3600, null, 120]) {
      const stale = await flow(owner, 'link', { ...OWNER, authTimeOffset });
      assert.equal(stale.status, 400, String(authTimeOffset));
      assert.equal(stale.body.code, 'STALE_AUTHENTICATION');
    }
    assert.equal((await links()).length, 0, 'nothing was linked');
    const linked = await flow(owner, 'link', OWNER);
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    assert.equal(mock.lastAuthorize?.get('prompt'), 'login');
    assert.equal(mock.lastAuthorize?.get('max_age'), '0');
  });

  test('sign-in needs a verified email; an unverified one creates no session', async () => {
    const before = await sessionCount();
    const refused = await flow(session(api.base), 'sign-in', { ...OWNER, emailVerified: false });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'EMAIL_NOT_VERIFIED');
    assert.equal(await sessionCount(), before);
    const plain = await flow(session(api.base), 'sign-in', OWNER);
    assert.equal(plain.status, 200);
    assert.equal(mock.lastAuthorize?.get('prompt'), null, 'an ordinary sign-in does not force a new login');
    assert.equal(mock.lastAuthorize?.get('max_age'), null);
    const fresh = await flow(session(api.base), 'sign-in', OWNER, { fresh: true });
    assert.equal(fresh.status, 200);
    assert.equal(mock.lastAuthorize?.get('prompt'), 'login', 'after "session ended" the next sign-in asks for a new login');
  });

  test('a browser that signs in with AccessLobby loses whatever session it held, and another person\'s is ended and audited', async () => {
    const owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    const invited = await owner.post('/v1/people/invitations', { role: 'approver' });
    assert.equal(invited.status, 201, JSON.stringify(invited.body));
    const shared = session(api.base);
    const accepted = await shared.post(`/v1/invitations/${(invited.body.path as string).slice('/invitations/'.length)}/accept`, {
      login: 'sharedbrowser', password: 'a long member password', displayName: 'Shared',
    });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
    if ((await shared.get('/v1/me')).status !== 200) assert.equal((await shared.signIn('sharedbrowser', 'a long member password')).status, 200);
    const memberCookie = shared.cookie;
    const [member] = await api.db.orm.select().from(authUser).where(eq(authUser.username, 'sharedbrowser'));
    const memberSessions = async () => (await api.db.orm.select().from(authSession).where(eq(authSession.userId, member!.id))).length;
    const before = await memberSessions();
    assert.ok(before >= 1);
    const signedIn = await flow(shared, 'sign-in', OWNER);
    assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
    assert.notEqual(shared.cookie, memberCookie);
    const me = await shared.get('/v1/me');
    assert.equal(me.body.actor.authority, 'owner', 'the browser is now the owner');
    assert.equal(await memberSessions(), before - 1, 'the member session in this browser ended as the owner session began');
    assert.ok((await audits('identity.accesslobby_other_person_signed_out')).length >= 1);
    // The member's old cookie no longer works.
    const stale = session(api.base);
    stale.cookie = memberCookie;
    assert.equal((await stale.get('/v1/me')).status, 401);
  });

  test('"All connected apps" records the ending at AccessLobby: the access token, else the receipt; nothing for a password session', async () => {
    const viaToken = session(api.base);
    assert.equal((await flow(viaToken, 'sign-in', OWNER)).status, 200);
    let ends = mock.sessionEnds.length;
    const first = await viaToken.post('/v1/auth/accesslobby/sign-out-all', {});
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.accessLobbyEnded, true);
    assert.ok(first.body.endSessionUrl);
    assert.deepEqual(mock.sessionEnds.slice(ends), [{ via: 'access_token', sub: OWNER.sub }]);

    const viaReceipt = session(api.base);
    assert.equal((await flow(viaReceipt, 'sign-in', OWNER)).status, 200);
    const [row] = (await api.db.orm.select().from(accessLobbySession)).slice(-1);
    await api.db.orm.update(accessLobbySession).set({ accessTokenExpiresAt: new Date(Date.now() - 1000) }).where(eq(accessLobbySession.sessionId, row!.sessionId));
    ends = mock.sessionEnds.length;
    const second = await viaReceipt.post('/v1/auth/accesslobby/sign-out-all', {});
    assert.equal(second.body.accessLobbyEnded, true);
    assert.deepEqual(mock.sessionEnds.slice(ends), [{ via: 'receipt', sub: OWNER.sub }]);

    const password = session(api.base);
    assert.equal((await password.signIn()).status, 200);
    ends = mock.sessionEnds.length;
    const third = await password.post('/v1/auth/accesslobby/sign-out-all', {});
    assert.equal(third.body.accessLobbyEnded, false);
    assert.equal(mock.sessionEnds.length, ends);
    assert.ok((await audits('auth.signed_out_all_apps')).length >= 3);
  });
});
