// Integration tests of ADR-0012 Amendment 1, item 3: server-side renewal with single-use refresh tokens and a client
// secret (client_secret_basic), through real HTTP against a fresh, migrated database. AccessLobby itself is MOCKED
// (test/accesslobby-mock.ts), including its one-use refresh tokens. Nothing in POII is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { ACCESSLOBBY_SESSION_MAX_MS, sealContext } from '../src/adapters/accesslobby-oidc.auth-sessions.js';
import { openSecret } from '../src/adapters/identity-secrets.js';
import { accessLobbySession, auditEvent, authSession } from '../src/db/schema/index.js';
import { startMockAccessLobby, type MockAccessLobby, type MockLogin } from './accesslobby-mock.js';
import { session, startSigninApi, WEB_ORIGIN, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, skipIntegration, type TestApi } from './helpers.js';

const CLIENT_ID = 'poii-test';
/** Test-only values, never real secrets. */
const CLIENT_SECRET = 'test-only-client-secret-0123456789abcdef';
const KEY = Buffer.alloc(32, 5);
const REDIRECT_URI = `${WEB_ORIGIN}/signin/accesslobby/callback`;
const OWNER: MockLogin = { sub: 'subject-n', personId: '0b0e5a51-0000-4000-8000-0000000000b1', sid: 'issuer-session-n' };

describe('AccessLobby renewal (integration; AccessLobby MOCKED)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let mock: MockAccessLobby;

  async function flow(browser: Browserish, intent: 'sign-in' | 'link', login: MockLogin) {
    const started = await browser.post(`/v1/auth/accesslobby/${intent}`, intent === 'sign-in' ? { next: '/records' } : {});
    assert.equal(started.status, 200, JSON.stringify(started.body));
    mock.nextLogin = login;
    const back = await mock.authorize(started.body.url);
    return browser.post('/v1/auth/accesslobby/callback', { code: back.code, state: back.state, iss: back.iss, binding: started.body.binding });
  }

  async function signedIn() {
    const browser = session(api.base);
    const reply = await flow(browser, 'sign-in', OWNER);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const rows = await api.db.orm.select().from(accessLobbySession).orderBy(accessLobbySession.createdAt);
    return { browser, sessionId: rows.at(-1)!.sessionId };
  }

  const row = async (sessionId: string) => (await api.db.orm.select().from(accessLobbySession).where(eq(accessLobbySession.sessionId, sessionId)))[0];
  const authRow = async (sessionId: string) => (await api.db.orm.select().from(authSession).where(eq(authSession.id, sessionId)))[0];
  /** Moves the receipt's expiry to `msFromNow` (negative: already expired). */
  const receiptExpiresIn = (sessionId: string, msFromNow: number) => api.db.orm.update(accessLobbySession)
    .set({ receiptExpiresAt: new Date(Date.now() + msFromNow) }).where(eq(accessLobbySession.sessionId, sessionId));

  before(async () => {
    database = await createFreshDatabase();
    mock = await startMockAccessLobby({ clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET });
    api = await startSigninApi(database.url, {
      POII_ACCESSLOBBY_ISSUER: mock.issuer, POII_ACCESSLOBBY_CLIENT_ID: CLIENT_ID, POII_ACCESSLOBBY_API_URL: mock.base,
      POII_ACCESSLOBBY_CLIENT_SECRET: CLIENT_SECRET, POII_ACCESSLOBBY_ENCRYPTION_KEY: KEY.toString('base64'),
    });
    const owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    const linked = await flow(owner, 'link', OWNER);
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
  });

  beforeEach(() => {
    mock.refreshMode = 'normal';
    mock.statusMode = 'normal';
  });

  after(async () => {
    await api?.close();
    await mock?.close();
    await database?.drop();
  });

  test('a confidential client keeps the refresh token sealed, and the session may last to the 30-day deadline', async () => {
    const { sessionId } = await signedIn();
    const recorded = (await row(sessionId))!;
    assert.ok(recorded.refreshTokenCiphertext);
    assert.ok(openSecret(KEY, recorded.refreshTokenCiphertext, sealContext(sessionId, 'refresh_token')));
    assert.equal(recorded.refreshClaimedAt, null);
    assert.equal(recorded.deadlineAt!.getTime() - recorded.signedInAt!.getTime(), ACCESSLOBBY_SESSION_MAX_MS);
    assert.equal((await authRow(sessionId))!.expiresAt.getTime(), recorded.deadlineAt!.getTime());
  });

  test('near the receipt expiry a request renews once: new tokens, a fresh receipt, the old refresh token replaced, the deadline kept', async () => {
    const { browser, sessionId } = await signedIn();
    const old = (await row(sessionId))!;
    await receiptExpiresIn(sessionId, 60_000);
    const refreshes = mock.refreshCalls;
    const statuses = mock.statusCalls;
    assert.equal((await browser.get('/v1/me')).status, 200);
    assert.equal(mock.refreshCalls, refreshes + 1);
    assert.equal(mock.statusCalls, statuses, 'a fresh receipt needs no status call');
    const now = (await row(sessionId))!;
    assert.notEqual(now.refreshTokenCiphertext, old.refreshTokenCiphertext);
    assert.notEqual(now.receiptCiphertext, old.receiptCiphertext);
    assert.equal(now.refreshClaimedAt, null);
    assert.ok(now.receiptExpiresAt!.getTime() > Date.now() + 4 * 60_000);
    assert.equal(now.deadlineAt!.getTime(), old.deadlineAt!.getTime(), 'the deadline never moves');
    assert.equal(now.signedInAt!.getTime(), old.signedInAt!.getTime());
    const renewed = await api.db.orm.select().from(auditEvent).where(eq(auditEvent.action, 'identity.accesslobby_session_renewed'));
    assert.ok(renewed.length >= 1);
    assert.equal(mock.reusedRefreshTokens, 0);
  });

  test('an expired receipt is renewed too, as long as the refresh token still works', async () => {
    const { browser, sessionId } = await signedIn();
    await receiptExpiresIn(sessionId, -5 * 60_000);
    assert.equal((await browser.post('/v1/sources', { title: 'After a pause', kind: 'paste', content: 'Written after the computer slept.' })).status, 201);
    assert.ok((await row(sessionId))!.receiptExpiresAt!.getTime() > Date.now());
  });

  test('requests arriving together renew once between them, and no refresh token is ever sent twice', async () => {
    const { browser, sessionId } = await signedIn();
    await receiptExpiresIn(sessionId, 30_000);
    const refreshes = mock.refreshCalls;
    const replies = await Promise.all([browser.get('/v1/me'), browser.get('/v1/me'), browser.get('/v1/me'), browser.get('/v1/me')]);
    assert.deepEqual(replies.map(r => r.status), [200, 200, 200, 200]);
    assert.equal(mock.refreshCalls, refreshes + 1);
    assert.equal(mock.reusedRefreshTokens, 0);
  });

  test('AccessLobby unreachable during renewal: the claimed token is never retried, and the session ends with its receipt', async () => {
    const { browser, sessionId } = await signedIn();
    await receiptExpiresIn(sessionId, 60_000);
    mock.refreshMode = 'error';
    const refreshes = mock.refreshCalls;
    assert.equal((await browser.get('/v1/me')).status, 200, 'the current receipt is still valid');
    assert.equal(mock.refreshCalls, refreshes + 1);
    assert.ok((await row(sessionId))!.refreshClaimedAt, 'the claim stays committed');
    mock.refreshMode = 'normal';
    // Later requests do not send the claimed token again.
    await api.db.orm.update(accessLobbySession).set({ refreshClaimedAt: new Date(Date.now() - 60_000) }).where(eq(accessLobbySession.sessionId, sessionId));
    assert.equal((await browser.get('/v1/me')).status, 200);
    assert.equal(mock.refreshCalls, refreshes + 1);
    await receiptExpiresIn(sessionId, -1_000);
    assert.equal((await browser.get('/v1/me')).status, 401);
    assert.equal(await authRow(sessionId), undefined);
    assert.equal(mock.reusedRefreshTokens, 0);
  });

  test('a refused renewal (invalid_grant, or no entry any more) ends the session at once', async () => {
    const first = await signedIn();
    await receiptExpiresIn(first.sessionId, 60_000);
    mock.refreshMode = 'invalid_grant';
    assert.equal((await first.browser.get('/v1/me')).status, 401);
    assert.equal(await authRow(first.sessionId), undefined);
    mock.refreshMode = 'normal';

    const second = await signedIn();
    await receiptExpiresIn(second.sessionId, 60_000);
    // The mock answers /v1/me and /v1/application-entry from the subject's latest login: sign the same person in
    // once more at the mock, now without entry.
    const denied = { ...OWNER, entryDenied: true };
    const probe = session(api.base);
    const started = await probe.post('/v1/auth/accesslobby/sign-in', {});
    mock.nextLogin = denied;
    await mock.authorize(started.body.url);
    assert.equal((await second.browser.get('/v1/me')).status, 401);
    const ended = await api.db.orm.select().from(auditEvent).where(eq(auditEvent.action, 'identity.accesslobby_session_ended'));
    assert.ok(ended.some(a => /renewal_refused/.test(String((a.details as { reason?: string }).reason))));
  });

  test('the 30-day deadline ends the session without asking AccessLobby', async () => {
    const { browser, sessionId } = await signedIn();
    await api.db.orm.update(accessLobbySession).set({ deadlineAt: new Date(Date.now() - 1_000) }).where(eq(accessLobbySession.sessionId, sessionId));
    const refreshes = mock.refreshCalls;
    assert.equal((await browser.get('/v1/me')).status, 401);
    assert.equal(mock.refreshCalls, refreshes);
  });
});
