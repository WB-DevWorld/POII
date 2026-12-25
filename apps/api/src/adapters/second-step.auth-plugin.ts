// A second step at password sign-in (ADR-0009 Amendment 1): a code from an authenticator app (TOTP), or one of ten
// recovery codes. Better Auth's own two-factor plugin does the work: it makes and encrypts the key and the recovery codes,
// checks them, ends the session a right password made until the code is right too, and keeps the per-account lock. The
// POII plugin beside it adds the rules that plugin leaves to the app:
// - a code from the app works once: it is reserved for its person before it is checked, so two requests cannot share it;
// - turning the second step off needs a code besides the password, counted in the same per-account limit;
// - turning it on ends every other session, and a password sign-in that was under way at that moment is refused;
// - no "trust this device"; a code is never checked for someone already signed in, other than to turn the step on or off;
// - it is turned on and off from a password session only: an AccessLobby session follows its receipt (ADR-0012
//   Amendment 1), and the plugin gives the browser a new session on each change;
// - one change at a time per person; every change and every refused code is audited, never with a code or a key.
import { createHmac } from 'node:crypto';
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware, getAuthoritativeSessionFromCtx, isAPIError } from 'better-auth/api';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { and, eq, like, lt, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { accessLobbySession, authSession, authTwoFactor, authUser, authVerification } from '../db/schema/index.js';

/** Better Auth paths the second step serves over HTTP; the plugin's other endpoints answer 404 like any POII does not use. */
export const SECOND_STEP_AUTH_PATHS = [
  '/two-factor/enable', '/two-factor/verify-totp', '/two-factor/verify-backup-code', '/two-factor/disable',
] as const;

/** Wrong codes in a row before the account's second step is locked, and for how long. Per account, whatever the address. */
export const SECOND_STEP_MAX_FAILURES = 10;
export const SECOND_STEP_LOCK_SECONDS = 15 * 60;
/** How long after the right password the code may follow. */
export const SECOND_STEP_CHALLENGE_SECONDS = 10 * 60;
/** Better Auth takes the code before and after the current one too, so a code lives at most 90 s; it is kept as used for longer. */
const USED_CODE_SECONDS = 150;
/** A change that never reported back stops holding its person's place after this long. */
const CHANGE_SECONDS = 15;
const TWO_FACTOR_COOKIE = 'two_factor';
const APP_CODE = /^\d{6}$/;

const MESSAGES = {
  TRUST_DEVICE_OFF: 'POII asks for a code at every password sign-in; a device cannot be trusted instead',
  INVALID_CODE: 'Invalid code',
  CODE_ALREADY_USED: 'This code was already used. Wait for the next one in your app',
  SECOND_STEP_ALREADY_ON: 'The second step is already on',
  SECOND_STEP_OFF: 'The second step is not on',
  ALREADY_SIGNED_IN: 'You are already signed in',
  PASSWORD_SESSION_REQUIRED: 'Sign in with your POII password to change the second step',
  SECOND_STEP_BUSY: 'Another change of the second step is under way. Try again in a moment',
  SECOND_STEP_JUST_TURNED_ON: 'The second step was just turned on. Sign in again',
  ACCOUNT_TEMPORARILY_LOCKED: 'Too many wrong codes. Try again in 15 minutes',
} as const;
type Code = keyof typeof MESSAGES;
const refuse = (status: 'BAD_REQUEST' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'CONFLICT' | 'TOO_MANY_REQUESTS', code: Code) =>
  APIError.from(status, { code, message: MESSAGES[code] });

type Stage = 'sign_in' | 'turn_on' | 'turn_off';

export interface SecondStepDeps {
  db: Db;
  /** Keys the digest of a used code, so the stored row does not tell the code. */
  secret: string;
  audit: (userId: string, action: string, details?: Record<string, unknown>) => Promise<void>;
  log: (event: Record<string, unknown>) => void;
}

const newTwoFactor = () => twoFactor({
  issuer: 'POII',
  twoFactorCookieMaxAge: SECOND_STEP_CHALLENGE_SECONDS,
  backupCodeOptions: { storeBackupCodes: 'encrypted' },
  accountLockout: { enabled: true, maxFailedAttempts: SECOND_STEP_MAX_FAILURES, durationSeconds: SECOND_STEP_LOCK_SECONDS },
  schema: { twoFactor: { modelName: 'auth_two_factor' } },
});

/** Better Auth's two-factor plugin, then POII's rules around it (their after hooks run in this order). */
export function secondStepPlugins(deps: SecondStepDeps): [ReturnType<typeof newTwoFactor>, BetterAuthPlugin] {
  const plugin = newTwoFactor();
  return [plugin, rulesPlugin(plugin, deps)];
}

function rulesPlugin(plugin: ReturnType<typeof newTwoFactor>, { db, secret, audit, log }: SecondStepDeps): BetterAuthPlugin {
  /** What the before hook learned about a request, for its after hook. */
  const seen = new WeakMap<Request, { userId: string; stage: Stage; change?: string }>();

  const note = (userId: string, action: string, details: Record<string, unknown> = {}) =>
    audit(userId, action, details).catch(error => log({ event: 'identity.audit_failed', action, message: String(error) }));
  const refused = (userId: string, stage: Stage, code: string) => note(userId, 'auth.second_step_refused', { stage, reason: code.toLowerCase() });

  const digest = (value: string) => createHmac('sha256', secret).update(`poii-second-step:${value}`).digest('base64url');

  /** Takes `key` for `seconds`; false when somebody holds it. One statement, so two requests can never both take it. */
  async function reserve(key: string, seconds: number): Promise<boolean> {
    const expiresAt = new Date(Date.now() + seconds * 1000);
    const taken = await db.orm.insert(authVerification).values({ id: key, identifier: key, value: 'taken', expiresAt })
      .onConflictDoUpdate({ target: authVerification.id, set: { expiresAt, updatedAt: new Date() }, setWhere: lt(authVerification.expiresAt, new Date()) })
      .returning({ id: authVerification.id });
    return taken.length > 0;
  }
  const release = (key: string) => db.orm.delete(authVerification).where(eq(authVerification.id, key));
  /** Used codes, held places and sign-ins that never gave their code are short-lived rows; the expired ones go. */
  const purgeExpired = () => db.orm.delete(authVerification)
    .where(and(or(like(authVerification.identifier, 'second-step-%'), like(authVerification.identifier, '2fa-%')), lt(authVerification.expiresAt, new Date())));

  async function useAppCode(userId: string, code: unknown): Promise<void> {
    if (typeof code !== 'string' || !APP_CODE.test(code)) throw refuse('UNAUTHORIZED', 'INVALID_CODE');
    if (!(await reserve(`second-step-code:${digest(`${userId}:${code}`)}`, USED_CODE_SECONDS))) throw refuse('UNAUTHORIZED', 'CODE_ALREADY_USED');
  }

  /**
   * Counts one attempt against the account before the code is looked at, and locks it at the limit: the same two columns
   * the plugin counts a sign-in's wrong codes in. A right code that turns the step off removes the row with its count.
   */
  async function countAttempt(userId: string): Promise<void> {
    const t = authTwoFactor;
    const next = sql`CASE WHEN ${t.lockedUntil} IS NULL THEN ${t.failedVerificationCount} + 1 ELSE 1 END`;
    const counted = await db.orm.update(t).set({
      failedVerificationCount: next,
      lockedUntil: sql`CASE WHEN ${next} >= ${SECOND_STEP_MAX_FAILURES} THEN now() + make_interval(secs => ${SECOND_STEP_LOCK_SECONDS}) ELSE NULL END`,
    }).where(and(eq(t.userId, userId), or(sql`${t.lockedUntil} IS NULL`, sql`${t.lockedUntil} <= now()`))).returning({ id: t.id });
    if (!counted.length) throw refuse('TOO_MANY_REQUESTS', 'ACCOUNT_TEMPORARILY_LOCKED');
  }

  async function assertPasswordSession(sessionId: string): Promise<void> {
    const row = await db.orm.select({ id: accessLobbySession.sessionId }).from(accessLobbySession).where(eq(accessLobbySession.sessionId, sessionId)).limit(1);
    if (row.length) throw refuse('FORBIDDEN', 'PASSWORD_SESSION_REQUIRED');
  }

  const isOn = async (userId: string) =>
    (await db.orm.select({ on: authUser.twoFactorEnabled }).from(authUser).where(eq(authUser.id, userId)).limit(1))[0]?.on === true;

  const before = createAuthMiddleware(async ctx => {
    if (!ctx.request) return;
    const body = (ctx.body ?? {}) as Record<string, unknown>;
    if (body.trustDevice !== undefined && body.trustDevice !== false) throw refuse('BAD_REQUEST', 'TRUST_DEVICE_OFF');
    await purgeExpired();
    const session = await getAuthoritativeSessionFromCtx(ctx);

    if (!session) {
      // Turning on or off without a session: the plugin answers 401.
      if (ctx.path !== '/two-factor/verify-totp' && ctx.path !== '/two-factor/verify-backup-code') return;
      const cookie = await ctx.getSignedCookie(ctx.context.createAuthCookie(TWO_FACTOR_COOKIE).name, ctx.context.secret);
      const challenge = cookie ? await ctx.context.internalAdapter.findVerificationValue(cookie) : null;
      if (!challenge) return; // Unknown or expired: the plugin refuses it (INVALID_TWO_FACTOR_COOKIE).
      const userId = challenge.value;
      seen.set(ctx.request, { userId, stage: 'sign_in' });
      if (ctx.path === '/two-factor/verify-backup-code') return;
      try {
        await useAppCode(userId, body.code);
      } catch (error) {
        if (isAPIError(error)) await refused(userId, 'sign_in', codeOf(error));
        throw error;
      }
      return;
    }

    const userId = session.user.id;
    if (ctx.path === '/two-factor/verify-backup-code') throw refuse('CONFLICT', 'ALREADY_SIGNED_IN');
    await assertPasswordSession(session.session.id);
    const stage: Stage = ctx.path === '/two-factor/disable' ? 'turn_off' : 'turn_on';
    const change = `second-step-change:${digest(userId)}`;
    if (!(await reserve(change, CHANGE_SECONDS))) throw refuse('CONFLICT', 'SECOND_STEP_BUSY');
    try {
      const on = await isOn(userId);
      if (stage === 'turn_on' && on) throw refuse('CONFLICT', 'SECOND_STEP_ALREADY_ON');
      if (stage === 'turn_off' && !on) throw refuse('BAD_REQUEST', 'SECOND_STEP_OFF');
      if (ctx.path === '/two-factor/verify-totp') await useAppCode(userId, body.code);
      if (stage === 'turn_off') {
        // The password first: a wrong one never spends a code.
        await ctx.context.password.checkPassword(userId, ctx);
        await countAttempt(userId);
        const code = typeof body.code === 'string' ? body.code : '';
        const inner = { ...ctx, method: 'POST' as const, asResponse: false as const, returnHeaders: false as const };
        if (APP_CODE.test(code)) {
          await useAppCode(userId, code);
          await plugin.endpoints.verifyTOTP({ ...inner, body: { code } });
        } else {
          // Single use here too: the plugin takes it off the list.
          await plugin.endpoints.verifyBackupCode({ ...inner, body: { code, disableSession: true } });
        }
      }
    } catch (error) {
      await release(change);
      if (isAPIError(error)) await refused(userId, stage, codeOf(error));
      throw error;
    }
    seen.set(ctx.request, { userId, stage, change });
  });

  const after = createAuthMiddleware(async ctx => {
    const known = ctx.request ? seen.get(ctx.request) : undefined;
    if (!known) return;
    const { userId, stage, change } = known;
    try {
      const returned = ctx.context.returned;
      if (isAPIError(returned)) {
        await refused(userId, stage, codeOf(returned));
        return;
      }
      if (ctx.path === '/two-factor/enable') return ctx.json(await withLogin(userId, returned));
      if (stage === 'sign_in') {
        await note(userId, 'auth.signed_in', { secondStep: ctx.path === '/two-factor/verify-totp' ? 'app' : 'recovery_code' });
      } else if (stage === 'turn_on') {
        const keep = ctx.context.newSession?.session.id;
        const ended = await db.orm.delete(authSession)
          .where(and(eq(authSession.userId, userId), ...(keep ? [ne(authSession.id, keep)] : []))).returning({ id: authSession.id });
        await note(userId, 'auth.second_step_turned_on', { otherSessionsEnded: ended.length });
      } else {
        await note(userId, 'auth.second_step_turned_off');
      }
    } finally {
      if (change) await release(change);
    }
  });

  /** The app shows this label beside its codes: the person's login, not the synthetic address the user row holds. */
  async function withLogin(userId: string, returned: unknown): Promise<Record<string, unknown>> {
    const reply = returned as Record<string, unknown> & { totpURI?: string };
    if (!reply.totpURI) return reply;
    const login = (await db.orm.select({ username: authUser.username }).from(authUser).where(eq(authUser.id, userId)).limit(1))[0]?.username ?? 'POII';
    return { ...reply, totpURI: `otpauth://totp/POII:${encodeURIComponent(login)}${reply.totpURI.slice(reply.totpURI.indexOf('?'))}` };
  }

  /**
   * A password sign-in reads the person before it checks the password. When the second step was turned on in between,
   * the session it then made is ended here: either turning on ended it already, or this sees the step on.
   */
  const afterPassword = createAuthMiddleware(async ctx => {
    const made = ctx.context.newSession;
    if (!made || !(await isOn(made.user.id))) return;
    await db.orm.delete(authSession).where(eq(authSession.id, made.session.id));
    ctx.context.setNewSession(null);
    throw refuse('UNAUTHORIZED', 'SECOND_STEP_JUST_TURNED_ON');
  });

  const paths: ReadonlySet<string> = new Set(SECOND_STEP_AUTH_PATHS);
  const served = (ctx: { path?: string }) => paths.has(ctx.path ?? '');
  return {
    id: 'poii-second-step',
    hooks: {
      before: [{ matcher: served, handler: before }],
      after: [{ matcher: served, handler: after }, { matcher: ctx => ctx.path === '/sign-in/username', handler: afterPassword }],
    },
  };
}

function codeOf(error: unknown): string {
  const code = (error as { body?: { code?: unknown } }).body?.code;
  return typeof code === 'string' ? code : 'refused';
}
