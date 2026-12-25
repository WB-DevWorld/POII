// Integration tests of the second step at password sign-in (ADR-0009 Amendment 2) through real HTTP, each suite on its own
// freshly created and migrated database. The authenticator app is played by RFC 6238 in this file (`appCode`), not by the
// library the API uses. Nothing is mocked. A code from the app is good for the 30 s before and after its own as well, so
// `freshCode` picks one of the three not used yet, and waits for the next only when none is left. Before each test the
// used codes are forgotten on both sides, as they are after a few minutes, so the suite does not wait for them.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CreatedInvitationResponse, SecondStepStartResponse, SignInResponse, SignInSecondStepResponse } from '@poii/contracts';
import { desc, eq, like } from 'drizzle-orm';
import { SECOND_STEP_MAX_FAILURES } from '../src/adapters/second-step.auth-plugin.js';
import { accessLobbySession, auditEvent, authSession, authTwoFactor, authUser, authVerification } from '../src/db/schema/index.js';
import { main as secondStepOff } from '../src/ops/sign-in-second-step-off.js';
import { DAY, fromNow, OWNER_PASSWORD, session, startSigninApi, testAddress, WEB_ORIGIN, type Browserish } from './auth-helpers.js';
import { REDIRECT_URI, pkce, rawVia, socketTransport, startConnectorApi } from './connector-helpers.js';
import { createFreshDatabase, skipIntegration, type TestApi } from './helpers.js';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// ----- an authenticator app -------------------------------------------------------------------------
function base32(text: string): Buffer {
  let bits = '';
  for (const c of text) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map(b => parseInt(b, 2)));
}
const stepNow = () => Math.floor(Date.now() / 30_000);
function appCode(key: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32(key)).update(counter).digest();
  return String((mac.readUInt32BE(mac[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
const used = new Set<string>();
class App {
  constructor(readonly key: string) {}
  async freshCode(): Promise<string> {
    for (;;) {
      // Not in the last second of a step: the code picked must still be good when the API looks at it.
      if (Date.now() % 30_000 < 29_000) {
        for (const step of [stepNow(), stepNow() + 1, stepNow() - 1]) {
          const code = appCode(this.key, step);
          if (used.has(code)) continue;
          used.add(code);
          return code;
        }
      }
      await sleep(500);
    }
  }
  /** Six digits that none of the codes around now is. */
  wrongCode(): string {
    const right = new Set([-2, -1, 0, 1, 2, 3].map(d => appCode(this.key, stepNow() + d)));
    for (;;) {
      const code = String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
      if (!right.has(code)) return code;
    }
  }
}

// ----- a browser between its password and its code ---------------------------------------------------
const CHALLENGE = /^(poii\.two_factor=[^;]+)/;
/** The right password from a fresh address: the cookie that lets the code follow, and nothing else. */
async function passwordOnly(base: string, login = 'owner', password = OWNER_PASSWORD, extra: Record<string, unknown> = {}) {
  const browser = session(base);
  const reply = await browser.post('/v1/auth/sign-in/username', { username: login, password, ...extra });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const challenge = reply.headers.getSetCookie().map(c => CHALLENGE.exec(c)?.[1]).find(Boolean);
  return { browser, reply, challenge };
}
/** Sends a code with a challenge cookie, from its own address so the per-address limit never answers first. */
const sendCode = (browser: Browserish, challenge: string | undefined, code: unknown, kind: 'verify-totp' | 'verify-backup-code' = 'verify-totp', extra = {}) =>
  browser.post(`/v1/auth/two-factor/${kind}`, { code, ...extra }, { ...(challenge ? { cookie: challenge } : {}), 'x-forwarded-for': testAddress() });
const from = () => ({ 'x-forwarded-for': testAddress() });

async function turnOn(browser: Browserish, password = OWNER_PASSWORD) {
  const start = await browser.post('/v1/auth/two-factor/enable', { password }, from());
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const setup = SecondStepStartResponse.parse(start.body);
  const app = new App(new URL(setup.totpURI).searchParams.get('secret')!);
  const done = await browser.post('/v1/auth/two-factor/verify-totp', { code: await app.freshCode() }, from());
  assert.equal(done.status, 200, JSON.stringify(done.body));
  return { app, codes: setup.backupCodes, uri: setup.totpURI };
}
async function signInWithCode(base: string, app: App, login = 'owner', password = OWNER_PASSWORD): Promise<Browserish> {
  const { browser, challenge } = await passwordOnly(base, login, password);
  const reply = await sendCode(browser, challenge, await app.freshCode());
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return browser;
}
const audits = (api: TestApi, action: string) =>
  api.db.orm.select().from(auditEvent).where(eq(auditEvent.action, action)).orderBy(desc(auditEvent.at));

describe('second step at password sign-in (integration)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let app: App;
  let codes: string[] = [];
  let owner: Browserish;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
  });
  after(async () => {
    await api?.close();
    await database?.drop();
  });

  beforeEach(async () => {
    used.clear();
    await api.db.orm.delete(authVerification).where(like(authVerification.id, 'second-step-code:%'));
  });

  test('off by default: a password alone signs in as before, with no challenge cookie', async () => {
    const { browser, reply, challenge } = await passwordOnly(api.base);
    SignInResponse.parse(reply.body);
    assert.equal(challenge, undefined);
    assert.equal(reply.headers.getSetCookie().length, 1, 'the session cookie only');
    assert.equal((await browser.get('/v1/me')).status, 200);
    assert.equal((await browser.get('/v1/auth/get-session')).body.user.twoFactorEnabled, false);
    assert.equal((await api.db.orm.select().from(authTwoFactor)).length, 0);
    assert.equal((await audits(api, 'auth.signed_in')).length, 1);
  });

  test('turning on needs the session, the password and one right code; until then sign-in stays as it was', async () => {
    assert.equal((await session(api.base).post('/v1/auth/two-factor/enable', { password: OWNER_PASSWORD })).status, 401);
    owner = session(api.base);
    await owner.signIn();
    const wrong = await owner.post('/v1/auth/two-factor/enable', { password: 'not the password' }, from());
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.code, 'INVALID_PASSWORD');
    assert.equal((await api.db.orm.select().from(authTwoFactor)).length, 0);
    const start = await owner.post('/v1/auth/two-factor/enable', { password: OWNER_PASSWORD }, from());
    assert.equal(start.status, 200);
    const pending = new App(new URL(start.body.totpURI).searchParams.get('secret')!);
    const refused = await owner.post('/v1/auth/two-factor/verify-totp', { code: pending.wrongCode() }, from());
    assert.equal(refused.status, 401);
    assert.equal(refused.body.code, 'INVALID_CODE');
    assert.equal((await passwordOnly(api.base)).challenge, undefined, 'started but not confirmed: nothing changes');
    const reasons = (await audits(api, 'auth.second_step_refused')).map(a => a.details);
    assert.deepEqual(reasons, [{ stage: 'turn_on', reason: 'invalid_code' }, { stage: 'turn_on', reason: 'invalid_password' }]);
  });

  test('turned on: every other session ends, this browser goes on, and the key and codes are stored unreadable', async () => {
    const other = session(api.base);
    await other.signIn();
    const oldCookie = owner.cookie;
    const on = await turnOn(owner);
    app = on.app;
    codes = on.codes;
    assert.match(on.uri, /^otpauth:\/\/totp\/POII:owner\?/, 'the app shows the login, not the synthetic address');
    assert.equal(codes.length, 10);
    assert.equal(new Set(codes).size, 10);
    assert.equal((await owner.get('/v1/me')).status, 200);
    assert.equal((await other.get('/v1/me')).status, 401);
    const stale = session(api.base);
    stale.cookie = oldCookie;
    assert.equal((await stale.get('/v1/me')).status, 401, 'the session before the change is replaced');
    assert.equal((await api.db.orm.select().from(authSession)).length, 1);

    const row = (await api.db.orm.select().from(authTwoFactor))[0]!;
    assert.equal(row.verified, true);
    const stored = JSON.stringify([row, await api.db.orm.select().from(authVerification), await api.db.orm.select().from(auditEvent)]);
    for (const secret of [app.key, base32(app.key).toString('utf8'), ...codes]) assert.equal(stored.includes(secret), false);
    assert.equal((await audits(api, 'auth.second_step_turned_on')).length, 1);

    const again = await owner.post('/v1/auth/two-factor/enable', { password: OWNER_PASSWORD }, from());
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'SECOND_STEP_ALREADY_ON');
  });

  test('after the password and before the code there is no session on any route', async () => {
    const before = (await audits(api, 'auth.signed_in')).length;
    const { reply, challenge } = await passwordOnly(api.base);
    SignInSecondStepResponse.parse(reply.body);
    assert.equal(reply.body.token, undefined);
    assert.ok(challenge);
    assert.match(reply.headers.getSetCookie().find(c => CHALLENGE.test(c))!, /Max-Age=600;.*HttpOnly;.*SameSite=Lax/i);
    // Everything the reply set, sent back as it came: the challenge, and whatever stood in the session cookie.
    const all = reply.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    const value = challenge.slice(challenge.indexOf('=') + 1);
    const half = session(api.base);
    for (const cookie of [all, challenge, `poii.session_token=${value}`]) {
      for (const [method, path, body] of [
        ['GET', '/v1/me'], ['GET', '/v1/sources'], ['GET', '/v1/tokens'], ['GET', '/v1/search?q=x'], ['GET', '/v1/records'],
        ['POST', '/v1/sources', { title: 'x', kind: 'paste', content: 'x' }],
        ['POST', '/v1/tokens', { name: 'x', scopes: ['read'], expiresAt: fromNow(DAY) }],
        ['GET', '/v1/auth/list-sessions'], ['POST', '/v1/auth/revoke-sessions', {}],
        ['POST', '/v1/auth/change-password', { currentPassword: OWNER_PASSWORD, newPassword: 'another long passphrase', revokeOtherSessions: true }],
        ['POST', '/v1/auth/two-factor/enable', { password: OWNER_PASSWORD }],
        ['POST', '/v1/auth/two-factor/disable', { password: OWNER_PASSWORD, code: '000000' }],
      ] as const) {
        assert.equal((await half.call(method, path, body, { cookie, ...from() })).status, 401, `${method} ${path}`);
      }
      assert.equal((await half.get('/v1/auth/get-session', { cookie })).body, null);
    }
    assert.equal((await api.db.orm.select().from(authSession)).length, 1, 'only the browser that turned it on');
    assert.equal((await audits(api, 'auth.signed_in')).length, before, 'a password alone is not audited as a sign-in');
    assert.ok((await audits(api, 'auth.second_step_asked')).length >= 1);
  });

  test('the right code signs in; the same code never works again, for this sign-in or another', async () => {
    const { browser, challenge } = await passwordOnly(api.base);
    const code = await app.freshCode();
    assert.equal((await sendCode(browser, challenge, app.wrongCode())).status, 401);
    assert.equal(browser.cookie, undefined);
    assert.equal((await sendCode(browser, challenge, code)).status, 200);
    assert.equal((await browser.get('/v1/me')).status, 200);
    assert.deepEqual((await audits(api, 'auth.signed_in'))[0]!.details, { secondStep: 'app' });

    const replay = await passwordOnly(api.base);
    const refused = await sendCode(replay.browser, replay.challenge, code);
    assert.equal(refused.status, 401);
    assert.equal(refused.body.code, 'CODE_ALREADY_USED');
    assert.equal((await sendCode(session(api.base), challenge, await app.freshCode())).status, 401, 'a finished sign-in is not finished twice');
    assert.equal((await sendCode(session(api.base), undefined, await app.freshCode())).status, 401, 'a code without a password');
  });

  test('two requests with one code at once: one signs in', async () => {
    const a = await passwordOnly(api.base);
    const b = await passwordOnly(api.base);
    const code = await app.freshCode();
    const replies = await Promise.all([sendCode(a.browser, a.challenge, code), sendCode(b.browser, b.challenge, code)]);
    assert.deepEqual(replies.map(r => r.status).sort(), [200, 401]);
  });

  test('a recovery code signs in once, also when two requests bring it at once', async () => {
    const one = await passwordOnly(api.base);
    const spent = codes.shift()!;
    assert.equal((await sendCode(one.browser, one.challenge, spent, 'verify-backup-code')).status, 200);
    assert.equal((await one.browser.get('/v1/me')).status, 200);
    assert.deepEqual((await audits(api, 'auth.signed_in'))[0]!.details, { secondStep: 'recovery_code' });
    const two = await passwordOnly(api.base);
    const again = await sendCode(two.browser, two.challenge, spent, 'verify-backup-code');
    assert.equal(again.status, 401);
    assert.equal(again.body.code, 'INVALID_BACKUP_CODE');

    const a = await passwordOnly(api.base);
    const b = await passwordOnly(api.base);
    const shared = codes.shift()!;
    const replies = await Promise.all([a, b].map(x => sendCode(x.browser, x.challenge, shared, 'verify-backup-code')));
    assert.equal(replies.filter(r => r.status === 200).length, 1, JSON.stringify(replies.map(r => r.body)));
    assert.equal([a, b].filter(x => x.browser.cookie).length, 1);
  });

  test('no device is trusted, no code is checked for someone signed in, and the plugin\'s other endpoints are not served', async () => {
    const { browser, challenge } = await passwordOnly(api.base);
    for (const kind of ['verify-totp', 'verify-backup-code'] as const) {
      const trust = await sendCode(browser, challenge, '123456', kind, { trustDevice: true });
      assert.equal(trust.status, 400);
      assert.equal(trust.body.code, 'TRUST_DEVICE_OFF');
    }
    const checked = await owner.post('/v1/auth/two-factor/verify-totp', { code: app.wrongCode() }, from());
    assert.equal(checked.body.code, 'SECOND_STEP_ALREADY_ON');
    const recovery = await owner.post('/v1/auth/two-factor/verify-backup-code', { code: codes[0] }, from());
    assert.equal(recovery.body.code, 'ALREADY_SIGNED_IN');
    for (const path of ['send-otp', 'verify-otp', 'get-totp-uri', 'generate-backup-codes', 'view-backup-codes']) {
      assert.equal((await owner.post(`/v1/auth/two-factor/${path}`, { password: OWNER_PASSWORD, code: '1' }, from())).status, 404, path);
    }
  });

  test('changing the password goes on as before, and the next sign-in still asks for a code', async () => {
    const newPassword = 'a different long passphrase';
    const changed = await owner.post('/v1/auth/change-password', { currentPassword: OWNER_PASSWORD, newPassword, revokeOtherSessions: true }, from());
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal((await owner.get('/v1/me')).status, 200);
    const next = await passwordOnly(api.base, 'owner', newPassword);
    assert.equal(next.reply.body.twoFactorRedirect, true);
    const back = await owner.post('/v1/auth/change-password', { currentPassword: newPassword, newPassword: OWNER_PASSWORD, revokeOtherSessions: true }, from());
    assert.equal(back.status, 200, JSON.stringify(back.body));
  });

  test('a personal token works as before while the second step is on', async () => {
    const made = await owner.post('/v1/tokens', { name: 'agent', scopes: ['read'], expiresAt: fromNow(DAY) });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal((await session(api.base, { bearer: made.body.secret }).get('/v1/sources')).status, 200);
  });

  test('attempts are limited per address, and wrong codes per account whatever the address', async () => {
    const address = testAddress();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await session(api.base, { address }).post('/v1/auth/two-factor/verify-totp', { code: '000000' })).status);
    assert.deepEqual(statuses, [401, 401, 401, 429]);

    await api.db.orm.update(authTwoFactor).set({ failedVerificationCount: 0, lockedUntil: null });
    // Four to a sign-in, since five end one: the account's count goes on in the next.
    for (let i = 0; i < SECOND_STEP_MAX_FAILURES;) {
      const one = await passwordOnly(api.base);
      for (let n = 0; n < 4 && i < SECOND_STEP_MAX_FAILURES; n++) {
        assert.equal((await sendCode(one.browser, one.challenge, app.wrongCode())).status, 401, `wrong code ${++i}`);
      }
    }
    const { browser, challenge } = await passwordOnly(api.base);
    const locked = await sendCode(browser, challenge, await app.freshCode());
    assert.equal(locked.status, 429);
    assert.equal(locked.body.code, 'ACCOUNT_TEMPORARILY_LOCKED');
    assert.equal((await sendCode(browser, challenge, codes[0], 'verify-backup-code')).status, 429, 'recovery codes share the limit');
    const off = await owner.post('/v1/auth/two-factor/disable', { password: OWNER_PASSWORD, code: codes[0] }, from());
    assert.equal(off.status, 429, 'and so does turning it off');
    assert.equal((await owner.get('/v1/me')).status, 200, 'who is signed in stays signed in');
    // The lock runs out by itself.
    await api.db.orm.update(authTwoFactor).set({ lockedUntil: new Date(Date.now() - 1000) });
    const later = await passwordOnly(api.base);
    assert.equal((await sendCode(later.browser, later.challenge, codes.shift(), 'verify-backup-code')).status, 200);
    assert.equal((await api.db.orm.select().from(authTwoFactor))[0]!.failedVerificationCount, 0);
  });

  test('five wrong codes end one sign-in: the password is needed again', async () => {
    const { browser, challenge } = await passwordOnly(api.base);
    for (let i = 0; i < 5; i++) assert.equal((await sendCode(browser, challenge, app.wrongCode())).status, 401);
    assert.equal((await sendCode(browser, challenge, await app.freshCode())).status, 400);
    assert.equal(browser.cookie, undefined);
    await api.db.orm.update(authTwoFactor).set({ failedVerificationCount: 0, lockedUntil: null });
  });

  test('turning off needs the password and a code; wrong ones are counted and change nothing', async () => {
    const off = (body: unknown) => owner.post('/v1/auth/two-factor/disable', body, from());
    assert.equal((await off({ password: OWNER_PASSWORD })).status, 401, 'no code');
    assert.equal((await off({ password: OWNER_PASSWORD, code: app.wrongCode() })).body.code, 'INVALID_CODE');
    const kept = codes[0]!;
    assert.equal((await off({ password: 'not the password', code: kept })).body.code, 'INVALID_PASSWORD');
    const row = (await api.db.orm.select().from(authTwoFactor))[0]!;
    assert.equal(row.failedVerificationCount, 2);
    assert.equal((await api.db.orm.select().from(authUser))[0]!.twoFactorEnabled, true);

    // Two at once: one change is made, and the browser is still signed in.
    const code = await app.freshCode();
    const replies = await Promise.all([off({ password: OWNER_PASSWORD, code }), off({ password: OWNER_PASSWORD, code })]);
    assert.equal(replies.filter(r => r.status === 200).length, 1, JSON.stringify(replies.map(r => r.body)));
    const signedIn = replies.find(r => r.status === 200)!.headers.getSetCookie().find(c => c.startsWith('poii.session_token='))!;
    owner.cookie = signedIn.split(';')[0];
    assert.equal((await owner.get('/v1/me')).status, 200);
    assert.equal((await api.db.orm.select().from(authTwoFactor)).length, 0);
    assert.equal((await audits(api, 'auth.second_step_turned_off')).length, 1);
    assert.equal((await passwordOnly(api.base)).challenge, undefined, 'the password alone signs in again');
    assert.equal((await off({ password: OWNER_PASSWORD, code: kept })).body.code, 'SECOND_STEP_OFF');
  });

  test('an AccessLobby session neither turns it on nor off', async () => {
    const browser = session(api.base);
    await browser.signIn();
    const row = (await api.db.orm.select().from(authSession).orderBy(desc(authSession.createdAt)).limit(1))[0]!;
    await api.db.orm.insert(accessLobbySession).values({ sessionId: row.id, issuer: 'https://id.example.test', subject: 's', idToken: 't' });
    for (const path of ['enable', 'disable']) {
      const reply = await browser.post(`/v1/auth/two-factor/${path}`, { password: OWNER_PASSWORD, code: '000000' }, from());
      assert.equal(reply.status, 403);
      assert.equal(reply.body.code, 'PASSWORD_SESSION_REQUIRED');
    }
  });

  test('an invited person has their own second step; the server command turns it off for that person alone', async () => {
    const invitation = CreatedInvitationResponse.parse((await owner.post('/v1/people/invitations', { role: 'viewer' })).body);
    const password = 'a long member password';
    const joined = await session(api.base).post(`/v1${invitation.path}/accept`, { login: 'Mina', password, displayName: 'Mina' });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    const mina = session(api.base);
    await mina.signIn('mina', password);
    const minas = await turnOn(mina, password);
    const owners = await turnOn(owner);
    const pending = await passwordOnly(api.base, 'mina', password);
    assert.equal((await sendCode(pending.browser, pending.challenge, await owners.app.freshCode())).status, 401, 'another person\'s code');

    const lines: Record<string, unknown>[] = [];
    const env = { DATABASE_URL: database.url };
    await assert.rejects(secondStepOff(env, ['--login', 'nobody'], () => undefined), /No person signs in/);
    await assert.rejects(secondStepOff(env, [], () => undefined), /Usage/);
    assert.deepEqual(await secondStepOff(env, ['--login', 'MINA'], line => lines.push(line)), { login: 'mina', result: 'turned_off', sessionsEnded: 1 });
    assert.equal(lines.length, 1);
    assert.equal((await mina.get('/v1/me')).status, 401, 'their sessions end');
    assert.equal((await sendCode(pending.browser, pending.challenge, await minas.app.freshCode())).status, 401, 'a waiting sign-in too');
    assert.equal((await passwordOnly(api.base, 'mina', password)).challenge, undefined, 'the password alone signs in');
    assert.equal((await passwordOnly(api.base)).reply.body.twoFactorRedirect, true, 'the owner keeps theirs');
    const event = (await audits(api, 'auth.second_step_turned_off'))[0]!;
    assert.equal(event.actorId, null);
    assert.equal(event.targetId, joined.body.actorId);
    assert.deepEqual(event.details, { by: 'server_command', sessionsEnded: 1 });
    assert.equal((await secondStepOff(env, ['--login', 'mina'], () => undefined)).result, 'already_off');

    // As an operator runs it.
    const cli = fileURLToPath(new URL('../src/ops/sign-in-second-step-off.ts', import.meta.url));
    const run = await promisify(execFile)(process.execPath, ['--import', 'tsx', cli, '--login', 'owner'], { env: { ...process.env, ...env } });
    assert.equal(JSON.parse(run.stdout.trim()).result, 'turned_off');
    await assert.rejects(promisify(execFile)(process.execPath, ['--import', 'tsx', cli, '--login', 'nobody'], { env: { ...process.env, ...env } }));
  });

  test('a password reset keeps the second step on, and ends a sign-in that still waits for its code', async () => {
    const admin = session(api.base); // The owner's own step is off again by now.
    assert.equal((await admin.signIn()).status, 200);
    const invited = CreatedInvitationResponse.parse((await admin.post('/v1/people/invitations', { role: 'viewer' })).body);
    const member = session(api.base);
    const first = 'the first member password';
    const next = 'the next member password';
    const joined = await member.post(`/v1${invited.path}/accept`, { login: 'reset_member', password: first, displayName: 'Reset Member' });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    const { app: theirs } = await turnOn(member, first);
    const waiting = await passwordOnly(api.base, 'reset_member', first);
    const link = await admin.post(`/v1/people/${joined.body.actorId}/password-reset`, { currentPassword: OWNER_PASSWORD });
    assert.equal(link.status, 201, JSON.stringify(link.body));
    const secret = (link.body.path as string).slice('/reset-password/'.length);
    assert.equal((await session(api.base).post(`/v1/password-resets/${secret}`, { newPassword: next })).status, 204);

    assert.equal((await sendCode(waiting.browser, waiting.challenge, await theirs.freshCode())).status, 401, 'it began with the old password');
    assert.equal((await waiting.browser.get('/v1/me')).status, 401);
    const { browser, reply } = await passwordOnly(api.base, 'reset_member', next);
    SignInSecondStepResponse.parse(reply.body);
    assert.equal((await browser.get('/v1/me')).status, 401, 'the new password alone is not enough');
    assert.equal((await (await signInWithCode(api.base, theirs, 'reset_member', next)).get('/v1/me')).status, 200);
  });

  test('a password sign-in under way while the step is turned on never ends up signed in without a code', async () => {
    const browser = session(api.base);
    await browser.signIn();
    const racers: Promise<{ browser: Browserish }>[] = [];
    const start = await browser.post('/v1/auth/two-factor/enable', { password: OWNER_PASSWORD }, from());
    const key = new App(new URL(start.body.totpURI).searchParams.get('secret')!);
    const code = await key.freshCode();
    const race = async () => {
      const b = session(api.base);
      await b.signIn();
      return { browser: b };
    };
    for (let i = 0; i < 4; i++) racers.push(race());
    const on = await browser.post('/v1/auth/two-factor/verify-totp', { code }, from());
    for (let i = 0; i < 4; i++) racers.push(race());
    assert.equal(on.status, 200, JSON.stringify(on.body));
    for (const racer of await Promise.all(racers)) {
      if (racer.browser.cookie) assert.equal((await racer.browser.get('/v1/me')).status, 401);
    }
    assert.equal((await browser.get('/v1/me')).status, 200);
    const ownerId = (await api.db.orm.select().from(authUser).where(eq(authUser.username, 'owner')))[0]!.id;
    assert.equal((await api.db.orm.select().from(authSession).where(eq(authSession.userId, ownerId))).length, 1, 'only the browser that turned it on');
    assert.equal((await api.db.orm.select().from(authVerification).where(like(authVerification.id, 'second-step-change:%'))).length, 0);
  });
});

describe('second step and the connector (integration)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let socket: Awaited<ReturnType<typeof socketTransport>>;

  before(async () => {
    database = await createFreshDatabase();
    api = await startConnectorApi(database.url);
    socket = await socketTransport(api);
  });
  after(async () => {
    await socket?.close();
    await api?.close();
    await database?.drop();
  });

  test('a password without its code authorises no assistant: no consent, no code, no token, no MCP', async () => {
    const raw = rawVia(socket.fetch);
    const owner = session(api.base);
    await owner.signIn();
    const client = await owner.post('/v1/connector/clients', { name: 'Assistant', redirectUris: [REDIRECT_URI] });
    assert.equal(client.status, 201, JSON.stringify(client.body));
    const { app } = await turnOn(owner);
    const query = new URLSearchParams({
      response_type: 'code', client_id: client.body.client.clientId, redirect_uri: REDIRECT_URI, scope: 'read', state: 'state-123456',
      code_challenge: pkce().challenge, code_challenge_method: 'S256', resource: `${api.base}/v1/mcp`,
    });
    const authorize = async (cookie: string) => raw(`${api.base}/v1/auth/oauth2/authorize?${query}`, { headers: { cookie } });
    // Without a session the authorisation page is where the browser is sent: its signed query starts the flow.
    const sentTo = new URL((await authorize('')).headers.get('location')!);
    assert.equal(`${sentTo.origin}${sentTo.pathname}`, `${WEB_ORIGIN}/connector/authorize`);
    const oauthQuery = sentTo.search.slice(1);

    // Even signing in with the flow's query, which continues it once there is a session.
    const { reply, challenge } = await passwordOnly(api.base, 'owner', OWNER_PASSWORD, { oauth_query: oauthQuery });
    SignInSecondStepResponse.parse(reply.body);
    const cookie = reply.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    for (const held of [cookie, challenge!]) {
      const again = await authorize(held);
      assert.equal(new URL(again.headers.get('location')!).pathname, '/connector/authorize', 'sent to sign in, never back with a code');
      assert.equal(again.headers.get('location')!.includes('code='), false);
      const half = session(api.base);
      assert.equal((await half.get(`/v1/connector/authorization?oauthQuery=${encodeURIComponent(oauthQuery)}`, { cookie: held })).status, 401);
      assert.equal((await half.post('/v1/connector/authorization', { oauthQuery, decision: 'allow' }, { cookie: held })).status, 401);
      const mcp = await raw(`${api.base}/v1/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: held }, body: '{}' });
      assert.equal(mcp.status, 401);
    }
    // With the code the same browser is let through to the consent.
    const signed = await signInWithCode(api.base, app);
    const view = await signed.get(`/v1/connector/authorization?oauthQuery=${encodeURIComponent(oauthQuery)}`);
    assert.equal(view.status, 200, JSON.stringify(view.body));
  });
});
