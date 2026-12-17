// Integration tests of ADR-0012 Amendment 1, items 1, 2 and 7: the peer-session receipt (accesslobby.peer-session.v0.1),
// the application-entry check (accesslobby.app-entry.v0.1) and the sealed secrets, through real HTTP against a fresh,
// migrated database. AccessLobby itself is MOCKED (test/accesslobby-mock.ts). Nothing in POII is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { openSecret, sealSecret } from '../src/adapters/identity-secrets.js';
import { sealContext } from '../src/adapters/accesslobby-oidc.auth-sessions.js';
import { accessLobbySession, auditEvent, authSession, identityLink } from '../src/db/schema/index.js';
import { startMockAccessLobby, type MockAccessLobby, type MockLogin } from './accesslobby-mock.js';
import { OWNER_PASSWORD, session, startSigninApi, WEB_ORIGIN, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, skipIntegration, type TestApi } from './helpers.js';

const CLIENT_ID = 'poii-test';
const REDIRECT_URI = `${WEB_ORIGIN}/signin/accesslobby/callback`;
/** 32 bytes in canonical base64, as POII_ACCESSLOBBY_ENCRYPTION_KEY requires (a fixed test value, never a real key). */
const KEY = Buffer.alloc(32, 3);
const OWNER: MockLogin = { sub: 'subject-r', personId: '0b0e5a51-0000-4000-8000-0000000000a1', sid: 'issuer-session-r' };

describe('sealed secrets (ADR-0012 Amendment 1, item 7)', () => {
  test('a sealed value opens only with the same key and context, and an altered one never opens', () => {
    const sealed = sealSecret(KEY, 'receipt-value', 'accesslobby_session:s1:receipt');
    assert.ok(!sealed.includes('receipt-value'));
    assert.equal(openSecret(KEY, sealed, 'accesslobby_session:s1:receipt'), 'receipt-value');
    assert.equal(openSecret(KEY, sealed, 'accesslobby_session:s2:receipt'), undefined, 'another row');
    assert.equal(openSecret(KEY, sealed, 'accesslobby_session:s1:access_token'), undefined, 'another column');
    assert.equal(openSecret(Buffer.alloc(32, 4), sealed, 'accesslobby_session:s1:receipt'), undefined, 'another key');
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    assert.equal(openSecret(KEY, parts.join('.'), 'accesslobby_session:s1:receipt'), undefined, 'altered');
    assert.notEqual(sealSecret(KEY, 'x', 'c'), sealSecret(KEY, 'x', 'c'), 'a fresh nonce each time');
  });
});

describe('AccessLobby receipts and application entry (integration; AccessLobby MOCKED)', { skip: skipIntegration }, () => {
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

  /** A browser signed in through AccessLobby as the owner, and its POII session id. */
  async function signedIn(login: MockLogin = OWNER) {
    const browser = session(api.base);
    const reply = await flow(browser, 'sign-in', login);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const rows = await api.db.orm.select().from(accessLobbySession).orderBy(accessLobbySession.createdAt);
    return { browser, sessionId: rows.at(-1)!.sessionId };
  }

  const row = async (sessionId: string) => (await api.db.orm.select().from(accessLobbySession).where(eq(accessLobbySession.sessionId, sessionId)))[0];
  const sessionExists = async (sessionId: string) => (await api.db.orm.select().from(authSession).where(eq(authSession.id, sessionId))).length === 1;
  /** Makes the next request find its status check due. */
  const makeDue = (sessionId: string, lastGoodAgoMs = 31_000) => api.db.orm.update(accessLobbySession).set({
    nextCheckAt: new Date(Date.now() - 1_000), lastGoodCheckAt: new Date(Date.now() - lastGoodAgoMs),
  }).where(eq(accessLobbySession.sessionId, sessionId));
  let notes = 0;
  /** A write: a new pasted source (new text each time, so it is never answered as a duplicate). */
  const write = (browser: Browserish) => browser.post('/v1/sources', { title: 'Receipt check', kind: 'paste', content: `A short fictional note, number ${++notes}.` });

  before(async () => {
    database = await createFreshDatabase();
    mock = await startMockAccessLobby({ clientId: CLIENT_ID, redirectUri: REDIRECT_URI });
    api = await startSigninApi(database.url, {
      POII_ACCESSLOBBY_ISSUER: mock.issuer, POII_ACCESSLOBBY_CLIENT_ID: CLIENT_ID, POII_ACCESSLOBBY_API_URL: mock.base,
      POII_ACCESSLOBBY_ENCRYPTION_KEY: KEY.toString('base64'),
    });
    // The owner links once, from a password session.
    const owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    const linked = await flow(owner, 'link', OWNER);
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
  });

  beforeEach(() => {
    mock.statusMode = 'normal';
    mock.peerSessionOverrides = undefined;
  });

  after(async () => {
    await api?.close();
    await mock?.close();
    await database?.drop();
  });

  test('sign-in asks for a receipt, keeps it and the access token sealed, and caps the session at the receipt', async () => {
    const { browser, sessionId } = await signedIn();
    assert.equal(mock.lastAuthorize?.get('scope'), 'openid email');
    const receipt = mock.receipts.at(-1)!;
    const recorded = (await row(sessionId))!;
    assert.ok(recorded.receiptCiphertext && !recorded.receiptCiphertext.includes(receipt.receipt), 'the receipt is sealed');
    assert.equal(openSecret(KEY, recorded.receiptCiphertext, sealContext(sessionId, 'receipt')), receipt.receipt);
    assert.ok(recorded.accessTokenCiphertext && !recorded.accessTokenCiphertext.startsWith('ey'), 'the access token is sealed');
    assert.equal(recorded.personId, OWNER.personId);
    assert.equal(recorded.receiptExpiresAt!.getTime(), receipt.expiresAt * 1000);
    assert.equal(recorded.checkAfterSeconds, 30);
    assert.equal(recorded.offlineGraceSeconds, 90);
    assert.ok(recorded.deadlineAt!.getTime() - recorded.signedInAt!.getTime() === 30 * 24 * 3_600_000, 'absolute deadline of 30 days');
    const [auth] = await api.db.orm.select().from(authSession).where(eq(authSession.id, sessionId));
    assert.ok(auth!.expiresAt.getTime() <= receipt.expiresAt * 1000, 'the session never outlives the receipt');
    assert.ok(!(browser.cookie ?? '').includes(receipt.receipt), 'the receipt never reaches the browser');
    assert.equal((await browser.get('/v1/me')).status, 200);
  });

  test('a missing or malformed peerSession fails the sign-in and creates no session', async () => {
    const before = (await api.db.orm.select().from(authSession)).length;
    const now = Math.floor(Date.now() / 1000);
    const cases: Array<Record<string, unknown> | null> = [
      null,
      { receipt: 'too-short' },
      { expiresAt: now + 4 * 3600 },
      { expiresAt: now - 10 },
      { checkAfterSeconds: 0 },
      { checkAfterSeconds: 31 },
      { offlineGraceSeconds: 120 },
      { offlineGraceSeconds: 10, checkAfterSeconds: 20 },
      { contract: 'accesslobby.peer-session.v9' },
    ];
    for (const overrides of cases) {
      mock.peerSessionOverrides = overrides;
      const reply = await flow(session(api.base), 'sign-in', OWNER);
      assert.equal(reply.status, 400, JSON.stringify(overrides));
      assert.equal(reply.body.code, 'ACCESSLOBBY_SETUP');
    }
    assert.equal((await api.db.orm.select().from(authSession)).length, before);
  });

  test('a sign-in without the same sid in both tokens is refused', async () => {
    const reply = await flow(session(api.base), 'sign-in', { ...OWNER, sid: undefined });
    assert.equal(reply.status, 400);
    assert.equal(reply.body.code, 'INVALID_ID_TOKEN');
  });

  test('no application entry: sign-in and Connect are refused with NO_ACCESS and nothing is created or linked', async () => {
    const sessionsBefore = (await api.db.orm.select().from(authSession)).length;
    const signIn = await flow(session(api.base), 'sign-in', { ...OWNER, entryDenied: true });
    assert.equal(signIn.status, 403);
    assert.equal(signIn.body.code, 'NO_ACCESS');
    assert.equal((await api.db.orm.select().from(authSession)).length, sessionsBefore);
    // Connect: the owner unlinks first (password), then tries to connect a person without entry.
    const owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    assert.equal((await owner.post('/v1/auth/accesslobby/unlink', { password: OWNER_PASSWORD })).status, 200);
    const link = await flow(owner, 'link', { ...OWNER, entryDenied: true });
    assert.equal(link.status, 403);
    assert.equal(link.body.code, 'NO_ACCESS');
    assert.equal((await api.db.orm.select().from(identityLink)).length, 0);
    const relinked = await flow(owner, 'link', OWNER);
    assert.equal(relinked.status, 200, JSON.stringify(relinked.body));
    const refused = await api.db.orm.select().from(auditEvent).where(eq(auditEvent.action, 'identity.accesslobby_signin_refused'));
    assert.ok(refused.some(a => (a.details as { reason?: string }).reason === 'no_access'));
  });

  test('reads check the receipt only when due; a write always checks it', async () => {
    const { browser, sessionId } = await signedIn();
    const calls = mock.statusCalls;
    assert.equal((await browser.get('/v1/me')).status, 200);
    assert.equal(mock.statusCalls, calls, 'not due: no call');
    assert.equal((await write(browser)).status, 201);
    assert.equal(mock.statusCalls, calls + 1, 'a write rechecks');
    await makeDue(sessionId);
    assert.equal((await browser.get('/v1/me')).status, 200);
    assert.equal(mock.statusCalls, calls + 2, 'due: one call');
    const after = (await row(sessionId))!;
    assert.ok(after.nextCheckAt!.getTime() > Date.now() + 20_000, 'next check in about 30 s');
    assert.equal(after.checkClaimedUntil, null, 'the claim is released');
  });

  test('two requests that find the check due make one status call between them', async () => {
    const { browser, sessionId } = await signedIn();
    await makeDue(sessionId);
    const calls = mock.statusCalls;
    const replies = await Promise.all([browser.get('/v1/me'), browser.get('/v1/me'), browser.get('/v1/me')]);
    assert.deepEqual(replies.map(r => r.status), [200, 200, 200]);
    assert.equal(mock.statusCalls, calls + 1);
  });

  test('an inactive receipt ends that session only; a password session of the same person stays', async () => {
    const password = session(api.base);
    assert.equal((await password.signIn()).status, 200);
    const { browser, sessionId } = await signedIn();
    const other = await signedIn();
    const sealed = (await row(sessionId))!.receiptCiphertext!;
    const receipt = openSecret(KEY, sealed, sealContext(sessionId, 'receipt'))!;
    mock.receipts.find(r => r.receipt === receipt)!.active = false;
    await makeDue(sessionId);
    const reply = await browser.get('/v1/me');
    assert.equal(reply.status, 401);
    assert.equal(await sessionExists(sessionId), false, 'that session ended');
    assert.equal(await row(sessionId), undefined);
    assert.equal(await sessionExists(other.sessionId), true, 'another AccessLobby session is untouched');
    assert.equal((await password.get('/v1/me')).status, 200, 'the password session is untouched');
    assert.equal((await api.db.orm.select().from(identityLink)).length, 1, 'the link stays');
    const ended = await api.db.orm.select().from(auditEvent).where(eq(auditEvent.action, 'identity.accesslobby_session_ended'));
    assert.ok(ended.some(a => (a.details as { reason?: string }).reason === 'inactive'));
  });

  test('during an outage reads are served within the grace and refused after it; writes are refused at once; it recovers', async () => {
    const { browser, sessionId } = await signedIn();
    mock.statusMode = 'error';
    await makeDue(sessionId, 40_000);
    assert.equal((await browser.get('/v1/me')).status, 200, 'read inside 90 s of the last good check');
    const write1 = await write(browser);
    assert.equal(write1.status, 503, 'a write gets no grace');
    assert.equal(write1.body.error, 'accesslobby_unavailable');
    // Past the grace.
    await makeDue(sessionId, 91_000);
    assert.equal((await browser.get('/v1/me')).status, 503);
    assert.equal(await sessionExists(sessionId), true, 'the session is kept for when AccessLobby answers again');
    mock.statusMode = 'normal';
    await makeDue(sessionId, 91_000);
    assert.equal((await browser.get('/v1/me')).status, 200, 'recovered after a good check');
    assert.equal((await write(browser)).status, 201);
  });

  test('a status call that never answers is cut off after 3 s and treated as an outage', async () => {
    const { browser, sessionId } = await signedIn();
    mock.statusMode = 'hang';
    await makeDue(sessionId, 95_000);
    const started = Date.now();
    assert.equal((await browser.get('/v1/me')).status, 503);
    assert.ok(Date.now() - started < 5_000);
    mock.statusMode = 'normal';
  });

  test('a session recorded before the amendment (no receipt) ends at its next request', async () => {
    const { browser, sessionId } = await signedIn();
    await api.db.orm.update(accessLobbySession).set({ receiptCiphertext: null }).where(eq(accessLobbySession.sessionId, sessionId));
    assert.equal((await browser.get('/v1/me')).status, 401);
    assert.equal(await sessionExists(sessionId), false);
  });

  test('a receipt sealed under another key (the key changed) ends the session at its next check', async () => {
    const { browser, sessionId } = await signedIn();
    await api.db.orm.update(accessLobbySession)
      .set({ receiptCiphertext: sealSecret(Buffer.alloc(32, 9), 'x'.repeat(43), sealContext(sessionId, 'receipt')) })
      .where(eq(accessLobbySession.sessionId, sessionId));
    await makeDue(sessionId);
    assert.equal((await browser.get('/v1/me')).status, 401);
    assert.equal(await sessionExists(sessionId), false);
  });

  test('an expired receipt ends the session without asking AccessLobby', async () => {
    const { browser, sessionId } = await signedIn();
    const calls = mock.statusCalls;
    await api.db.orm.update(accessLobbySession).set({ receiptExpiresAt: new Date(Date.now() - 1_000) }).where(eq(accessLobbySession.sessionId, sessionId));
    assert.equal((await browser.get('/v1/me')).status, 401);
    assert.equal(mock.statusCalls, calls);
  });
});
