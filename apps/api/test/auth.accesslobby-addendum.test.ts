// Integration tests of AccessLobby's peer guide §15, rules 7 and 8 (the addendum to ADR-0012 Amendment 1): a sid can
// come back with a later auth_time and must get through; Disconnect or "Sign out other devices" at AccessLobby is a
// sign-out (the account and its link stay) and the next sign-in asks AccessLobby for a new login. Real HTTP against a
// fresh, migrated database. AccessLobby itself is MOCKED (test/accesslobby-mock.ts).
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { like } from 'drizzle-orm';
import { accessLobbySession, auditEvent, authSession, authUser, authVerification, identityLink } from '../src/db/schema/index.js';
import { MOCK_API_AUDIENCE, startMockAccessLobby, type MockAccessLobby, type MockLogin } from './accesslobby-mock.js';
import { session, startSigninApi, WEB_ORIGIN, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, skipIntegration, type TestApi } from './helpers.js';

const CLIENT_ID = 'poii-test';
/** Test-only values, never real secrets. */
const CLIENT_SECRET = 'test-only-client-secret-addendum-0123456789';
const KEY = Buffer.alloc(32, 7).toString('base64');
const REDIRECT_URI = `${WEB_ORIGIN}/signin/accesslobby/callback`;
/** The same sid on every sign-in: Keycloak may reuse it. */
const OWNER: MockLogin = { sub: 'subject-w', personId: '0b0e5a51-0000-4000-8000-0000000000d1', sid: 'issuer-session-w' };

async function backchannel(base: string, logoutToken: string) {
  const response = await fetch(`${base}/v1/auth/accesslobby/backchannel-logout`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ logout_token: logoutToken }),
  });
  return response.status;
}

describe('AccessLobby peer guide §15 rules 7 and 8 (integration; AccessLobby MOCKED)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let mock: MockAccessLobby;

  async function signedIn(body: Record<string, unknown> = {}) {
    const browser = session(api.base);
    const started = await browser.post('/v1/auth/accesslobby/sign-in', body);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    mock.nextLogin = OWNER;
    const back = await mock.authorize(started.body.url);
    const reply = await browser.post('/v1/auth/accesslobby/callback', { code: back.code, state: back.state, iss: back.iss, binding: started.body.binding });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const rows = await api.db.orm.select().from(accessLobbySession).orderBy(accessLobbySession.createdAt);
    return { browser, sessionId: rows.at(-1)!.sessionId };
  }

  const authRow = async (sessionId: string) => (await api.db.orm.select().from(authSession).where(eq(authSession.id, sessionId)))[0];
  const endReasons = async () => (await api.db.orm.select().from(auditEvent).where(eq(auditEvent.action, 'identity.accesslobby_session_ended')))
    .map(a => String((a.details as { reason?: string }).reason));
  const accountKept = async () => {
    assert.equal((await api.db.orm.select().from(identityLink)).length, 1, 'the link stays');
    assert.equal((await api.db.orm.select().from(authUser)).length >= 1, true, 'the account stays');
  };
  let notes = 0;
  const write = (browser: Browserish) => browser.post('/v1/sources', { title: 'Addendum check', kind: 'paste', content: `A short fictional note, addendum ${++notes}.` });

  before(async () => {
    database = await createFreshDatabase();
    mock = await startMockAccessLobby({ clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET });
    api = await startSigninApi(database.url, {
      POII_ACCESSLOBBY_ISSUER: mock.issuer, POII_ACCESSLOBBY_CLIENT_ID: CLIENT_ID, POII_ACCESSLOBBY_API_URL: mock.base,
      POII_ACCESSLOBBY_CLIENT_SECRET: CLIENT_SECRET, POII_ACCESSLOBBY_ENCRYPTION_KEY: KEY,
    });
    const owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    const started = await owner.post('/v1/auth/accesslobby/link', {});
    mock.nextLogin = OWNER;
    const back = await mock.authorize(started.body.url);
    const linked = await owner.post('/v1/auth/accesslobby/callback', { code: back.code, state: back.state, iss: back.iss, binding: started.body.binding });
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
  });

  beforeEach(() => {
    mock.disconnected.clear();
    mock.accessTokenAudience = 'accesslobby-api';
    mock.refreshMode = 'normal';
  });

  after(async () => {
    await api?.close();
    await mock?.close();
    await database?.drop();
  });

  test('Disconnect at AccessLobby: the receipt check answers 401 invalid_peer_session, which is a sign-out that keeps the account', async () => {
    const { browser, sessionId } = await signedIn();
    assert.equal((await write(browser)).status < 300, true, 'works before');
    mock.disconnected.add(OWNER.sub);
    const reply = await write(browser);
    assert.equal(reply.status, 401);
    assert.equal(reply.body.error, 'accesslobby_session_ended', 'the web app offers a sign-in with prompt=login');
    assert.equal(await authRow(sessionId), undefined);
    assert.ok((await endReasons()).includes('inactive'));
    await accountKept();
  });

  test('renewed tokens after "Sign out other devices": /v1/me answers 401 session_ended, which is a sign-out that keeps the account', async () => {
    const { browser, sessionId } = await signedIn();
    await api.db.orm.update(accessLobbySession).set({ receiptExpiresAt: new Date(Date.now() + 60_000) }).where(eq(accessLobbySession.sessionId, sessionId));
    mock.disconnected.add(OWNER.sub);
    const reply = await browser.get('/v1/me');
    assert.equal(reply.status, 401);
    assert.equal(reply.body.error, 'accesslobby_session_ended');
    assert.equal(await authRow(sessionId), undefined);
    assert.ok((await endReasons()).includes('renewal_refused:session_ended'));
    await accountKept();
  });

  test('signing in again with prompt=login gets through, although AccessLobby reuses the same sid', async () => {
    const { browser } = await signedIn();
    mock.disconnected.add(OWNER.sub);
    assert.equal((await write(browser)).status, 401);
    mock.disconnected.clear();
    const again = await signedIn({ fresh: true });
    assert.equal(mock.lastAuthorize?.get('prompt'), 'login');
    assert.equal((await api.db.orm.select().from(accessLobbySession).where(eq(accessLobbySession.sessionId, again.sessionId)))[0]?.sid, OWNER.sid);
    assert.equal((await write(again.browser)).status < 300, true, 'the new sign-in with the reused sid works');
  });

  test('a back-channel logout by sid never ends a session that started after AccessLobby issued it', async () => {
    const old = await signedIn();
    await api.db.orm.update(authSession).set({ createdAt: new Date(Date.now() - 120_000) }).where(eq(authSession.id, old.sessionId));
    const later = await signedIn();
    const status = await backchannel(api.base, await mock.logoutToken({ sid: OWNER.sid, sub: undefined, iat: Math.floor(Date.now() / 1000) - 60 }));
    assert.equal(status, 200);
    assert.equal(await authRow(old.sessionId), undefined, 'the session the event was about ended');
    assert.ok(await authRow(later.sessionId), 'the later sign-in with the same sid stays');
    assert.equal((await later.browser.get('/v1/me')).status, 200);
  });

  // AccessLobby's upcoming release sends the access token's `aud` as the plain string "accesslobby-api" instead of a
  // list. POII accepts both forms (jose's audience check) and nothing else.
  test('access token aud as the plain string "accesslobby-api": sign-in, requests and renewal work', async () => {
    mock.accessTokenAudience = MOCK_API_AUDIENCE;
    const { browser, sessionId } = await signedIn();
    assert.equal((await write(browser)).status < 300, true);
    await api.db.orm.update(accessLobbySession).set({ receiptExpiresAt: new Date(Date.now() + 60_000) }).where(eq(accessLobbySession.sessionId, sessionId));
    const before = mock.refreshCalls;
    assert.equal((await browser.get('/v1/me')).status, 200);
    assert.equal(mock.refreshCalls, before + 1, 'renewed with a string-aud access token');
  });

  test('access token aud as a list containing "accesslobby-api": sign-in, requests and renewal work', async () => {
    mock.accessTokenAudience = ['account', MOCK_API_AUDIENCE];
    const { browser, sessionId } = await signedIn();
    assert.equal((await write(browser)).status < 300, true);
    await api.db.orm.update(accessLobbySession).set({ receiptExpiresAt: new Date(Date.now() + 60_000) }).where(eq(accessLobbySession.sessionId, sessionId));
    const before = mock.refreshCalls;
    assert.equal((await browser.get('/v1/me')).status, 200);
    assert.equal(mock.refreshCalls, before + 1, 'renewed with a list-aud access token');
  });

  test('an access token whose aud is another string, or a list without "accesslobby-api", is refused and creates no session', async () => {
    for (const audience of ['account', 'accesslobby-api-other', ['account', 'another-api'], []] as const) {
      mock.accessTokenAudience = audience as string | string[];
      const count = (await api.db.orm.select().from(authSession)).length;
      const browser = session(api.base);
      const started = await browser.post('/v1/auth/accesslobby/sign-in', {});
      mock.nextLogin = OWNER;
      const back = await mock.authorize(started.body.url);
      const reply = await browser.post('/v1/auth/accesslobby/callback', { code: back.code, state: back.state, iss: back.iss, binding: started.body.binding });
      assert.notEqual(reply.status, 200, JSON.stringify(audience));
      assert.equal(reply.body.code, 'INVALID_ACCESS_TOKEN', JSON.stringify(audience));
      assert.equal((await api.db.orm.select().from(authSession)).length, count, 'nothing was created');
    }
  });

  // Cases a stand-in answers too kindly (Tool Tracker L-028, POII issue 446): the real AccessLobby can hand out a
  // sign-in that has just ended, and ends a sign-in after 30 minutes without use.
  test('signing straight back in after a sign-out everywhere: an ended sign-in is refused cleanly, and the next try asks for a new login', async () => {
    mock.disconnected.add(OWNER.sub);
    const count = (await api.db.orm.select().from(authSession)).length;
    const browser = session(api.base);
    const started = await browser.post('/v1/auth/accesslobby/sign-in', {});
    mock.nextLogin = OWNER;
    const back = await mock.authorize(started.body.url);
    const reply = await browser.post('/v1/auth/accesslobby/callback', { code: back.code, state: back.state, iss: back.iss, binding: started.body.binding });
    assert.equal(reply.body.code, 'SESSION_ENDED', JSON.stringify(reply.body));
    assert.equal((await api.db.orm.select().from(authSession)).length, count, 'nothing was created');
    await accountKept();
    mock.disconnected.clear();
    const again = await signedIn({ fresh: true });
    assert.equal(mock.lastAuthorize?.get('prompt'), 'login', 'the sign-in page offers a new login, not the ended one');
    assert.equal((await again.browser.get('/v1/me')).status, 200);
  });

  test('back after more than 30 minutes without use (AccessLobby refuses the renewal): a clean sign-out, the account kept, a new login offered', async () => {
    const { browser, sessionId } = await signedIn();
    // The receipt ran out long ago; AccessLobby has ended the idle sign-in, so its refresh token is refused.
    await api.db.orm.update(accessLobbySession).set({ receiptExpiresAt: new Date(Date.now() - 20 * 60_000) }).where(eq(accessLobbySession.sessionId, sessionId));
    mock.refreshMode = 'invalid_grant';
    const reply = await browser.get('/v1/me');
    assert.equal(reply.status, 401);
    assert.equal(reply.body.error, 'accesslobby_session_ended', 'the web app sends the browser to sign in again with prompt=login');
    assert.equal(await authRow(sessionId), undefined);
    await accountKept();
  });

  test('back after a quiet spell shorter than AccessLobby\'s limit: the expired receipt is renewed and work goes on', async () => {
    const { browser, sessionId } = await signedIn();
    await api.db.orm.update(accessLobbySession).set({ receiptExpiresAt: new Date(Date.now() - 20 * 60_000) }).where(eq(accessLobbySession.sessionId, sessionId));
    const before = mock.refreshCalls;
    assert.equal((await write(browser)).status < 300, true);
    assert.equal(mock.refreshCalls, before + 1);
  });

  // AccessLobby's peer guide: a new person may take minutes to open the email confirmation link, which works for 30
  // minutes, so a pending sign-in is kept that long (DonLoft on POII issue 446).
  test('a started sign-in is kept for more than 30 minutes, and one started 31 minutes ago still completes', async () => {
    const browser = session(api.base);
    const started = await browser.post('/v1/auth/accesslobby/sign-in', {});
    const flows = await api.db.orm.select().from(authVerification).where(like(authVerification.identifier, 'accesslobby-flow:%'));
    const newest = flows.sort((a, b) => b.expiresAt.getTime() - a.expiresAt.getTime())[0]!;
    const left = newest.expiresAt.getTime() - Date.now();
    assert.ok(left > 30 * 60_000 && left <= 36 * 60_000, `kept ${Math.round(left / 60_000)} min`);
    // As if 31 minutes had passed: 4 minutes are left.
    await api.db.orm.update(authVerification).set({ expiresAt: new Date(Date.now() + 4 * 60_000) }).where(eq(authVerification.id, newest.id));
    mock.nextLogin = OWNER;
    const back = await mock.authorize(started.body.url);
    const reply = await browser.post('/v1/auth/accesslobby/callback', { code: back.code, state: back.state, iss: back.iss, binding: started.body.binding });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
  });
});
