// Integration tests of changing and resetting a password (ADR-0009 Amendment 1) through real HTTP, under local-signin and
// local-owner, and of the server command. Each suite uses its own freshly created database. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { after, before, describe, mock, test } from 'node:test';
import { ChangePasswordRequest, CreatedPasswordResetResponse, MeResponse, MyPasswordResponse, PasswordResetCheck, PeopleResponse } from '@poii/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { BetterAuthIdentity } from '../src/adapters/better-auth.identity.js';
import { loggedPath } from '../src/common/exception.filter.js';
import { IDENTITY_PORT } from '../src/common/tokens.js';
import { newId } from '../src/common/util.js';
import { auditEvent, authAccount, authSession, authUser, authVerification, idempotencyKey, workspace, workspaceMember } from '../src/db/schema/index.js';
import { main as resetCli } from '../src/password-reset-cli.js';
import { OWNER_PASSWORD, session, startApiWith, startSigninApi, TEST_SESSION_SECRET, WEB_ORIGIN, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, skipIntegration, type TestApi } from './helpers.js';

const FIRST = 'the first member password';
const NEXT = 'the next member password';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const secretOf = (path: string) => path.slice('/reset-password/'.length);

describe('changing and resetting a password under local-signin (integration)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let ownerActorId: string;
  let n = 0;
  /** Everything written to the console while the suite runs. */
  const logged: string[] = [];
  const secrets: string[] = [];

  before(async () => {
    for (const level of ['log', 'info', 'warn', 'error'] as const) mock.method(console, level, (...args: unknown[]) => { logged.push(args.map(String).join(' ')); });
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    ownerActorId = MeResponse.parse((await owner.get('/v1/me')).body).actor.id;
  });

  after(async () => {
    mock.restoreAll();
    await api?.close();
    await database?.drop();
  });

  async function join(role: 'approver' | 'viewer' = 'viewer') {
    const invited = await owner.post('/v1/people/invitations', { role });
    const browser = session(api.base);
    const login = `member_${++n}`;
    const reply = await browser.post(`/v1${invited.body.path}/accept`, { login, password: FIRST, displayName: login });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    const actorId = reply.body.actorId as string;
    const userId = (await api.db.orm.select({ id: authUser.id }).from(authUser).where(eq(authUser.actorId, actorId)))[0]!.id;
    return { browser, login, actorId, userId };
  }

  async function makeLink(actorId: string, headers: Record<string, string> = {}): Promise<string> {
    const reply = await owner.post(`/v1/people/${actorId}/password-reset`, { currentPassword: OWNER_PASSWORD }, headers);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    const secret = secretOf(CreatedPasswordResetResponse.parse(reply.body).path);
    secrets.push(secret);
    return secret;
  }

  const use = (secret: string, newPassword = NEXT, browser = session(api.base)) => browser.post(`/v1/password-resets/${secret}`, { newPassword });
  const events = (action: string, targetId: string) => api.db.orm.select().from(auditEvent)
    .where(and(eq(auditEvent.action, action), eq(auditEvent.targetId, targetId))).orderBy(desc(auditEvent.at));
  const refused = (reply: { status: number; body: any }) => assert.deepEqual([reply.status, reply.body.error], [404, 'password_reset_not_valid'], JSON.stringify(reply.body));

  test('changing the password ends the other sessions unless told not to, is audited, and ends an open reset link', async () => {
    assert.equal(ChangePasswordRequest.parse({ currentPassword: 'x', newPassword: NEXT }).revokeOtherSessions, true);
    const { browser, login, actorId } = await join();
    assert.deepEqual(MyPasswordResponse.parse((await browser.get('/v1/me/password')).body), { hasPassword: true });
    const phone = session(api.base);
    assert.equal((await phone.signIn(login, FIRST)).status, 200);
    const link = await makeLink(actorId);

    const kept = await browser.post('/v1/auth/change-password', { currentPassword: FIRST, newPassword: NEXT, revokeOtherSessions: false });
    assert.equal(kept.status, 200, JSON.stringify(kept.body));
    assert.equal((await phone.get('/v1/me')).status, 200, 'the other session was asked to stay');
    assert.equal((await browser.get('/v1/me')).status, 200);
    refused(await use(link));

    const ended = await browser.post('/v1/auth/change-password', { currentPassword: NEXT, newPassword: FIRST });
    assert.equal(ended.status, 200, JSON.stringify(ended.body));
    assert.equal((await phone.get('/v1/me')).status, 401, 'by default the other sessions end');
    assert.equal((await browser.get('/v1/me')).status, 200, 'this browser got a fresh session');
    const audited = await events('auth.password_changed', actorId);
    assert.deepEqual(audited.map(e => e.details), [{ otherSessionsEnded: true }, { otherSessionsEnded: false }]);
    assert.ok(audited.every(e => e.actorId === actorId));
  });

  test('changing the password: refused with a wrong current one, from another origin, without a session, and past three tries', async () => {
    const { browser, login } = await join();
    const body = { currentPassword: 'not the password', newPassword: NEXT };
    const foreign = session(api.base, { origin: 'https://elsewhere.example' });
    foreign.cookie = browser.cookie;
    assert.equal((await foreign.post('/v1/auth/change-password', { ...body, currentPassword: FIRST })).status, 403);
    assert.equal((await session(api.base).post('/v1/auth/change-password', body)).status, 401);
    for (let i = 0; i < 3; i++) assert.equal((await browser.post('/v1/auth/change-password', body)).body.code, 'INVALID_PASSWORD');
    const limited = await browser.post('/v1/auth/change-password', { ...body, currentPassword: FIRST });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('x-retry-after')) > 0);
    assert.equal((await session(api.base).signIn(login, FIRST)).status, 200, 'nothing changed');
  });

  test('a link needs the password of the person who makes it, entered again', async () => {
    const { actorId, userId } = await join();
    assert.equal((await owner.post(`/v1/people/${actorId}/password-reset`, {})).status, 400);
    const wrong = await owner.post(`/v1/people/${actorId}/password-reset`, { currentPassword: 'not the password' });
    assert.deepEqual([wrong.status, wrong.body.error], [403, 'wrong_password']);
    assert.equal((await api.db.orm.select().from(authVerification).where(eq(authVerification.identifier, `poii-password-reset:${userId}`))).length, 0);
    assert.deepEqual((await events('password_reset.link_refused', actorId)).map(e => [e.actorId, e.details]), [[ownerActorId, { reason: 'wrong_password' }]]);
    await makeLink(actorId);
  });

  test('a sign-in with the old password that was under way at a reset leaves no session', async () => {
    const { login, actorId, userId } = await join();
    const secret = await makeLink(actorId);
    const identity = api.app.get(IDENTITY_PORT);
    const { password } = await ((identity.inner ?? identity) as BetterAuthIdentity).auth.$context;
    const verify = password.verify;
    let resets = 0;
    // The reset lands after the old password was found right and before the session is made.
    password.verify = async input => {
      const right = await verify(input);
      if (right && resets++ === 0) assert.equal((await use(secret)).status, 204);
      return right;
    };
    const late = session(api.base);
    try {
      const reply = await late.signIn(login, FIRST);
      assert.deepEqual([reply.status, reply.body.code], [401, 'PASSWORD_JUST_CHANGED'], JSON.stringify(reply.body));
    } finally {
      password.verify = verify;
    }
    assert.equal(resets, 1);
    assert.equal((await late.get('/v1/me')).status, 401);
    assert.equal((await api.db.orm.select().from(authSession).where(eq(authSession.userId, userId))).length, 0);
    assert.equal((await session(api.base).signIn(login, NEXT)).status, 200);
  });

  test('an account without a POII password is offered neither a change nor a reset', async () => {
    const { browser, actorId, userId } = await join();
    const link = await makeLink(actorId);
    await api.db.orm.delete(authAccount).where(eq(authAccount.userId, userId));
    assert.deepEqual((await browser.get('/v1/me/password')).body, { hasPassword: false });
    const change = await browser.post('/v1/auth/change-password', { currentPassword: FIRST, newPassword: NEXT });
    assert.deepEqual([change.status, change.body.code], [400, 'CREDENTIAL_ACCOUNT_NOT_FOUND']);
    const reset = await owner.post(`/v1/people/${actorId}/password-reset`, { currentPassword: OWNER_PASSWORD });
    assert.deepEqual([reset.status, reset.body.error], [409, 'no_local_password']);
    refused(await use(link));
    assert.equal((await api.db.orm.select().from(authAccount).where(eq(authAccount.userId, userId))).length, 0, 'none was created');
    const people = PeopleResponse.parse((await owner.get('/v1/people')).body);
    assert.equal(people.members.find(m => m.actorId === actorId)?.canResetPassword, false);
  });

  test('an owner\'s link: shown once, stored as a hash, one hour; it sets the password, ends every session, and is audited', async () => {
    const { browser, login, actorId, userId } = await join('approver');
    const people = PeopleResponse.parse((await owner.get('/v1/people')).body);
    assert.equal(people.members.find(m => m.actorId === actorId)?.canResetPassword, true);
    assert.equal(people.members.find(m => m.actorId === ownerActorId)?.canResetPassword, false);

    const secret = await makeLink(actorId, { 'idempotency-key': `reset-${Date.now()}` });
    assert.match(secret, /^poii_rst_[A-Za-z0-9_-]{43}$/);
    const row = (await api.db.orm.select().from(authVerification).where(eq(authVerification.id, sha(secret))))[0]!;
    assert.ok(!JSON.stringify(row).includes(secret), 'the row never holds the secret');
    const minutes = (row.expiresAt.getTime() - row.createdAt.getTime()) / 60_000;
    assert.ok(minutes > 59 && minutes < 61, `valid for an hour, was ${minutes}`);
    assert.ok(!JSON.stringify(await api.db.orm.select().from(idempotencyKey)).includes(secret), 'no stored replay holds it');

    const check = await session(api.base).get(`/v1/password-resets/${secret}`);
    assert.equal(check.status, 200);
    PasswordResetCheck.parse(check.body);
    assert.deepEqual(Object.keys(check.body), ['expiresAt'], 'nothing about whose account it is');

    const short = await use(secret, 'too short');
    assert.deepEqual([short.status, short.body.error], [400, 'validation_failed']);
    const visitor = session(api.base);
    assert.equal((await use(secret, NEXT, visitor)).status, 204);
    assert.equal(visitor.cookie, undefined, 'using a link signs nobody in');
    assert.equal((await browser.get('/v1/me')).status, 401, 'every session ended');
    assert.equal((await session(api.base).signIn(login, FIRST)).status, 401);
    assert.equal((await session(api.base).signIn(login, NEXT)).status, 200);
    refused(await use(secret));
    refused(await session(api.base).get(`/v1/password-resets/${secret}`));

    const made = (await events('password_reset.link_made', actorId))[0]!;
    assert.equal(made.actorId, ownerActorId);
    const used = (await events('auth.password_reset', actorId))[0]!;
    assert.equal(used.actorId, actorId);
    const linkId = (made.details as { linkId: string }).linkId;
    assert.deepEqual(used.details, { via: 'link', linkId, linkMadeByActorId: ownerActorId, sessionsEnded: 1 });
    assert.equal((await api.db.orm.select().from(authVerification).where(eq(authVerification.identifier, `poii-password-reset:${userId}`))).length, 0);
  });

  test('a new link ends the one before it; an expired, unknown or malformed one gets the same answer', async () => {
    const { login, actorId } = await join();
    const first = await makeLink(actorId);
    const second = await makeLink(actorId);
    refused(await use(first));
    await api.db.orm.update(authVerification).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(authVerification.id, sha(second)));
    refused(await use(second));
    refused(await session(api.base).get(`/v1/password-resets/${second}`));
    refused(await use(`poii_rst_${'A'.repeat(43)}`));
    refused(await use('not-a-secret'));
    assert.equal((await session(api.base).signIn(login, FIRST)).status, 200, 'the password is unchanged');
  });

  test('two uses of one link at the same moment: one sets the password, the other is refused', async () => {
    const { login, actorId } = await join();
    const secret = await makeLink(actorId);
    const passwords = ['the password of racer one', 'the password of racer two'];
    const replies = await Promise.all(passwords.map(p => use(secret, p)));
    assert.deepEqual(replies.map(r => r.status).sort(), [204, 404]);
    const won = replies.findIndex(r => r.status === 204);
    assert.equal((await session(api.base).signIn(login, passwords[won])).status, 200);
    assert.equal((await session(api.base).signIn(login, passwords[1 - won])).status, 401);
    assert.equal((await events('auth.password_reset', actorId)).length, 1);
  });

  test('only who manages people makes a link, and never for an owner, someone removed or someone unknown', async () => {
    const { browser: approver, actorId } = await join('approver');
    const target = await join();
    const role = await approver.post(`/v1/people/${target.actorId}/password-reset`, { currentPassword: OWNER_PASSWORD });
    assert.deepEqual([role.status, role.body.error], [403, 'role_not_allowed']);
    assert.equal((await session(api.base).post(`/v1/people/${target.actorId}/password-reset`, { currentPassword: OWNER_PASSWORD })).status, 401);
    const own = await owner.post(`/v1/people/${ownerActorId}/password-reset`, { currentPassword: OWNER_PASSWORD });
    assert.deepEqual([own.status, own.body.error], [409, 'password_reset_not_for_owner']);
    assert.equal((await owner.post(`/v1/people/${newId()}/password-reset`, { currentPassword: OWNER_PASSWORD })).status, 404);
    const open = await makeLink(actorId);
    assert.equal((await owner.del(`/v1/people/${actorId}`)).status, 204);
    assert.equal((await owner.post(`/v1/people/${actorId}/password-reset`, { currentPassword: OWNER_PASSWORD })).status, 404);
    refused(await use(open));
  });

  test('someone who belongs to another workspace: refused when the link is made, and when it is used', async () => {
    const { actorId, login } = await join();
    const before = await makeLink(actorId);
    const other = newId();
    await api.db.orm.insert(workspace).values({ id: other, name: 'Other workspace' });
    try {
      await api.db.orm.insert(workspaceMember).values({ id: newId(), workspaceId: other, actorId, role: 'viewer', createdByActorId: actorId });
      const reply = await owner.post(`/v1/people/${actorId}/password-reset`, { currentPassword: OWNER_PASSWORD });
      assert.deepEqual([reply.status, reply.body.error], [409, 'password_reset_other_workspace']);
      refused(await use(before));
      assert.equal(PeopleResponse.parse((await owner.get('/v1/people')).body).members.find(m => m.actorId === actorId)?.canResetPassword, false);
      assert.equal((await session(api.base).signIn(login, FIRST)).status, 200);
      // A member of the other workspace only is unknown here.
      await api.db.orm.delete(workspaceMember).where(and(eq(workspaceMember.actorId, actorId), sql`${workspaceMember.workspaceId} <> ${other}`));
      assert.equal((await owner.post(`/v1/people/${actorId}/password-reset`, { currentPassword: OWNER_PASSWORD })).status, 404);
    } finally {
      await api.db.orm.delete(workspace).where(eq(workspace.id, other));
    }
  });

  test('using a link is refused from another origin or without the header, which leaves it usable, and is limited per address', async () => {
    const { actorId } = await join();
    const secret = await makeLink(actorId);
    for (const browser of [session(api.base, { origin: 'https://elsewhere.example' }), session(api.base, { csrf: false })]) {
      const reply = await use(secret, NEXT, browser);
      assert.deepEqual([reply.status, reply.body.error], [403, 'csrf_rejected']);
    }
    const eager = session(api.base);
    for (let i = 0; i < 3; i++) refused(await use(`poii_rst_${'B'.repeat(43)}`, NEXT, eager));
    const limited = await use(secret, NEXT, eager);
    assert.deepEqual([limited.status, limited.body.error], [429, 'rate_limited']);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    assert.equal((await use(secret)).status, 204, 'the link still worked');
  });

  const cliEnv = () => ({
    DATABASE_URL: database.url, WEB_BASE_URL: WEB_ORIGIN, POII_IDENTITY_ADAPTER: 'local-signin', POII_SESSION_SECRET: TEST_SESSION_SECRET,
    POII_STORAGE_LOCAL_DIR: api.storageDir,
  });
  async function cli(args: string[], input = ''): Promise<string[]> {
    const stdin = new PassThrough();
    stdin.end(input);
    const lines: string[] = [];
    await resetCli(args, cliEnv(), { stdin, out: line => lines.push(line) });
    return lines;
  }

  test('the server command: a link or a password from standard input for the owner, never an argument', async () => {
    const link = (await cli([])).at(-1)!;
    assert.ok(link.startsWith(`${WEB_ORIGIN}/reset-password/poii_rst_`));
    const secret = secretOf(new URL(link).pathname);
    secrets.push(secret);
    assert.equal((await use(secret, 'an owner password from a link')).status, 204);
    assert.equal((await owner.get('/v1/me')).status, 401, 'the owner\'s sessions ended');
    const made = (await events('password_reset.link_made', ownerActorId))[0]!;
    assert.deepEqual([made.actorId, (made.details as { via: string }).via], [null, 'server']);

    const open = secretOf(new URL((await cli([])).at(-1)!).pathname);
    secrets.push(open);
    await cli(['--password-stdin'], `${OWNER_PASSWORD}\n`);
    refused(await use(open));
    assert.equal((await owner.signIn()).status, 200);
    assert.deepEqual((await events('auth.password_reset', ownerActorId))[0]!.details, { via: 'server', sessionsEnded: 0 });

    await assert.rejects(cli(['--password-stdin'], 'short'), /12 to 128 characters; nothing was changed/);
    await assert.rejects(cli(['a password typed here']), (error: Error) => !error.message.includes('a password typed here') && /never given as one/.test(error.message));
    assert.equal((await owner.get('/v1/me')).status, 200);
  });

  test('no link\'s secret or hash, and no password, is in the audit log, the console or a logged path', async () => {
    assert.equal(loggedPath({ url: `/v1/password-resets/${secrets[0]}?x=1` }), '/v1/password-resets/:secret');
    const audit = JSON.stringify(await api.db.orm.select().from(auditEvent));
    assert.ok(secrets.length > 5);
    for (const value of [...secrets, ...secrets.map(sha), FIRST, NEXT, OWNER_PASSWORD]) {
      assert.ok(!audit.includes(value), 'not in the audit log');
      assert.ok(!logged.join('\n').includes(value), 'not on the console');
    }
    assert.equal((await api.db.orm.select().from(authSession).where(sql`${authSession.token} like 'poii_rst_%'`)).length, 0);
  });

  test('making links is limited per person', async () => {
    const { actorId } = await join();
    let last = 201;
    for (let i = 0; i < 31 && last === 201; i++) last = (await owner.post(`/v1/people/${actorId}/password-reset`, { currentPassword: OWNER_PASSWORD })).status;
    assert.equal(last, 429);
  });
});

describe('passwords under local-owner (integration)', { skip: skipIntegration }, () => {
  test('there is none: nothing to change, no link to make, no link works', async () => {
    const database = await createFreshDatabase();
    const api = await startApiWith(database.url);
    try {
      const browser = session(api.base);
      assert.deepEqual((await browser.get('/v1/me/password')).body, { hasPassword: false });
      const made = await browser.post(`/v1/people/${newId()}/password-reset`, { currentPassword: OWNER_PASSWORD });
      assert.deepEqual([made.status, made.body.error], [409, 'password_reset_needs_local_signin']);
      for (const reply of [await browser.get(`/v1/password-resets/poii_rst_${'C'.repeat(43)}`), await browser.post(`/v1/password-resets/poii_rst_${'C'.repeat(43)}`, { newPassword: NEXT })]) {
        assert.deepEqual([reply.status, reply.body.error], [404, 'password_reset_not_valid']);
      }
      await assert.rejects(resetCli([], { DATABASE_URL: database.url, POII_IDENTITY_ADAPTER: 'local-owner', WEB_BASE_URL: WEB_ORIGIN }), /has no passwords/);
    } finally {
      await api.close();
      await database.drop();
    }
  });
});
