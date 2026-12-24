// `local-signin` identity adapter (ADR-0004, ADR-0009): password sign-in for standalone deployments, backed by
// Better Auth. Better Auth owns password hashing (its scrypt), sessions (auth_session in PostgreSQL), sign-in,
// sign-out, session revocation, password change and rate limiting; its own endpoints are mounted under /v1/auth
// (httpHandlers). POII keeps: mapping the Better Auth user to the owner actor, owner-only mode, the first-run
// bootstrap from POII_OWNER_BOOTSTRAP_PASSWORD, and the CSRF header check on POII's own /v1 mutations.
// #17: with POII_ACCESSLOBBY_ISSUER set, the AccessLobby plugin (accesslobby-oidc.auth-plugin.ts) adds AccessLobby
// sign-in, explicit linking and back-channel logout to the same handler (ADR-0012).
// ADR-0016 slice 1: besides the owner's user (the only one the bootstrap creates, identified by the synthetic owner
// email), a sign-in user exists for each person who accepted an invitation (modules/people). Such a user signs in as
// its own person actor, only while that person's membership is active: a session is never created otherwise, and
// common/membership.ts refuses every request of a removed member. Only the owner's user is ever re-attached after a
// restore, and only it may connect AccessLobby unless team sign-in is on (ADR-0016 Amendment 1, part C): then invited
// people connect it too, or join with it, which makes a user without a password.
// ADR-0015 §13: with POII_CONNECTOR_ENABLED=true, the oauth-provider plugin (modules/connector/connector-oauth.ts) makes
// the same instance an OAuth 2.1 authorisation server for the connector; its authorize, token and revoke endpoints (and
// register, with open registration) join the HTTP allowlist, and only they accept a Basic client authentication header.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, isAPIError } from 'better-auth/api';
import { toNodeHandler } from 'better-auth/node';
import { username } from 'better-auth/plugins/username';
import { and, eq, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import type { Settings } from '../config.js';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../auth/settings.js';
import { AppError } from '../common/errors.js';
import { notAMember } from '../common/membership.js';
import { newId } from '../common/util.js';
import type { Db } from '../db/client.js';
import { actor, auditEvent, authAccount, authUser, betterAuthSchema, identityLink, oauthAuthSchema, workspace, workspaceMember } from '../db/schema/index.js';
import type { ActorRow, Exec, WorkspaceRow } from '../db/types.js';
import type { IdentityPort, IdentityRequest, ResolvedIdentity } from '../ports/identity.js';
import { assertNotCrossSite, clientAddress, header, originOf } from './identity-secrets.js';
import { bootstrapOwnerWorkspace, isLoopbackUrl } from './local-owner.identity.js';
// #17 AccessLobby OIDC
import { ACCESSLOBBY_AUTH_PATHS, accessLobbyPlugin, type AccessLobbyTeam } from './accesslobby-oidc.auth-plugin.js';
import { AccessLobbyClient } from './accesslobby-oidc.identity.js';
import { AccessLobbySessions } from './accesslobby-oidc.auth-sessions.js';
// ADR-0016 Amendment 1, part C: joining with AccessLobby
import { assertUsable, findInvitation, invitationDigest, joinByInvitation } from '../modules/people/join.js';
// ADR-0015 §13 connector
import { CLIENT_AUTHENTICATION_PATHS, connectorAuthPaths, connectorOAuthPlugin } from '../modules/connector/connector-oauth.js';

type SignInSettings = Pick<Settings, 'ownerDisplayName' | 'webBaseUrl' | 'auth'> & Partial<Pick<Settings, 'accesslobby' | 'connector' | 'teamSignIn'>>; // #17, ADR-0015 §13
type Owner = { actor: ActorRow; workspace: WorkspaceRow };
type Log = (event: Record<string, unknown>) => void;
type NodeMiddleware = (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void) => void;

/** Where Better Auth's endpoints are mounted on the API. */
export const AUTH_BASE_PATH = '/v1/auth';
/** Better Auth requires an email; the owner gets this reserved (RFC 2606), never-used address. No email is ever sent. */
export const SYNTHETIC_OWNER_EMAIL = 'owner@poii.invalid';
/** ADR-0016: an invited person's user gets a never-used address of its own under the same reserved domain. */
export const syntheticMemberEmail = (id: string) => `member-${id}@poii.invalid`;
/**
 * ADR-0016: set only while PeopleService creates an invited person's user (createMemberUser). The user create hook
 * accepts a user other than the owner's only inside it, and only with the address it names.
 */
const invitedSignUp = new AsyncLocalStorage<{ email: string }>();
/** Cookie prefix: the session cookie is `poii.session_token` (`__Secure-poii.session_token` with Secure cookies). */
export const AUTH_COOKIE_PREFIX = 'poii';
/**
 * The only header Better Auth reads the client address from (rate limiting, session metadata). The mount
 * middleware always overwrites it: the socket address, or the trusted proxy's X-Forwarded-For entry, or (with
 * POII_CLIENT_IP_HEADER, for a request from a Cloudflare address only) CF-Connecting-IP. See clientAddress.
 */
export const CLIENT_IP_HEADER = 'x-poii-client-ip';
/** Better Auth endpoints reachable over HTTP. Everything else it ships answers 404; sign-up answers 403. */
export const HTTP_AUTH_PATHS: ReadonlySet<string> = new Set([
  '/sign-in/username', '/sign-out', '/get-session', '/list-sessions', '/revoke-session', '/revoke-sessions',
  '/revoke-other-sessions', '/change-password', '/ok',
]);

const unauthenticated = (message = 'Sign in first') => new AppError(401, 'unauthenticated', message);

export interface BetterAuthIdentityOptions {
  log?: Log;
}

/** Whether a sign-in user may hold a session now (ADR-0016): the owner's always; an invited person's while a member. */
type SessionVerdict = 'ok' | 'membership_removed' | 'not_a_member';

function createAuth(db: Db, settings: SignInSettings, hooks: {
  ownerActorId: () => Promise<string>;
  /** Whether the owner's sign-in user exists (the bootstrap made it). */
  hasOwnerUser: () => Promise<boolean>;
  isOwnerUser: (userId: string) => Promise<boolean>;
  sessionVerdict: (userId: string) => Promise<SessionVerdict>;
  audit: (userId: string, action: string, details?: Record<string, unknown>) => Promise<void>;
  /** #17: audit in the owner's workspace, attributed to the user's actor when given. */
  auditOwner: (action: string, details: Record<string, unknown>, userId?: string) => Promise<void>;
  log: Log;
  /** ADR-0012 Amendment 1: present when AccessLobby is configured. */
  accessLobbySessions: AccessLobbySessions | undefined;
  hasPassword: (userId: string) => Promise<boolean>;
  /** ADR-0016 Amendment 1, part C: undefined while team sign-in is off. */
  accessLobbyTeam: AccessLobbyTeam | undefined;
}) {
  const webOrigin = originOf(settings.webBaseUrl);
  // #17 AccessLobby OIDC: its plugin and HTTP paths only when POII_ACCESSLOBBY_ISSUER is configured.
  const accessLobby = hooks.accessLobbySessions
    ? accessLobbyPlugin({
      db, client: hooks.accessLobbySessions.client, sessions: hooks.accessLobbySessions,
      audit: hooks.auditOwner, log: hooks.log, isOwnerUser: hooks.isOwnerUser, hasPassword: hooks.hasPassword, team: hooks.accessLobbyTeam,
    })
    : undefined;
  // ADR-0015 §13 connector: the authorisation server, only when POII_CONNECTOR_ENABLED=true.
  const connector = settings.connector ? connectorOAuthPlugin(settings.connector, settings.webBaseUrl) : undefined;
  const httpPaths: ReadonlySet<string> = new Set([
    ...HTTP_AUTH_PATHS, ...(accessLobby ? ACCESSLOBBY_AUTH_PATHS : []), ...(settings.connector ? connectorAuthPaths(settings.connector) : []),
  ]);
  return betterAuth({
    appName: 'POII',
    baseURL: settings.auth.apiBaseUrl,
    basePath: AUTH_BASE_PATH,
    secret: settings.auth.sessionSecret,
    database: drizzleAdapter(db.orm, { provider: 'pg', schema: connector ? { ...betterAuthSchema, ...oauthAuthSchema } : betterAuthSchema }),
    trustedOrigins: webOrigin ? [webOrigin] : [],
    telemetry: { enabled: false },
    logger: {
      // 'info' routes Better Auth's own error lines through this logger too (its router prints warn/error/debug levels itself).
      level: 'info',
      log: (level, message) => hooks.log({ event: 'better_auth', level, message }),
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      requireEmailVerification: false,
      // Bootstrap creates the owner server-side; it must not leave a session behind.
      autoSignIn: false,
    },
    user: {
      modelName: 'auth_user',
      additionalFields: {
        // The POII actor this user signs in as. Never accepted from a request body.
        actorId: { type: 'string', required: false, input: false },
      },
    },
    session: {
      modelName: 'auth_session',
      expiresIn: Math.max(1, Math.round(settings.auth.sessionTtlHours * 3600)),
      // Absolute lifetime: a session is never extended by use.
      disableSessionRefresh: true,
      // Every request reads the session row, so sign-out and revocation take effect immediately.
      cookieCache: { enabled: false },
    },
    account: {
      modelName: 'auth_account',
      // ND-2: no account linking, in particular none by email.
      accountLinking: { enabled: false },
    },
    verification: { modelName: 'auth_verification' },
    // Better Auth turns rate limiting off outside NODE_ENV=production; POII always wants it.
    rateLimit: { enabled: true, storage: 'memory' },
    advanced: {
      useSecureCookies: !isLoopbackUrl(settings.webBaseUrl),
      cookiePrefix: AUTH_COOKIE_PREFIX,
      // Explicit: Better Auth would skip its Origin check when NODE_ENV=test.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    plugins: [username(), ...(accessLobby ? [accessLobby] : []), ...(connector ? [connector] : [])],
    hooks: {
      before: createAuthMiddleware(async ctx => {
        // Server-side auth.api calls (the bootstrap) carry no request and are trusted.
        if (!ctx.request) return;
        const authorization = ctx.request.headers.get('authorization');
        // ADR-0015 §13: a connector client may authenticate itself with Basic at the token and revoke endpoints only.
        const clientAuthentication = connector !== undefined && CLIENT_AUTHENTICATION_PATHS.has(ctx.path) && /^Basic\s/i.test(authorization ?? '');
        if (authorization !== null && !clientAuthentication) {
          throw APIError.from('FORBIDDEN', { code: 'TOKEN_NOT_ALLOWED', message: 'Tokens cannot sign in or manage sessions' });
        }
        if (ctx.path.startsWith('/sign-up')) {
          throw APIError.from('FORBIDDEN', { code: 'SIGN_UP_DISABLED', message: 'Sign-up is not available: the owner invites people (ADR-0016)' });
        }
        if (!httpPaths.has(ctx.path)) throw APIError.from('NOT_FOUND', { code: 'NOT_FOUND', message: 'Not found' });
        if (ctx.path === '/sign-in/username' && !(await hooks.hasOwnerUser())) {
          throw APIError.from('CONFLICT', {
            code: 'SIGNIN_NOT_CONFIGURED', message: 'No password is set up yet: set POII_OWNER_BOOTSTRAP_PASSWORD and restart the API',
          });
        }
      }),
      after: createAuthMiddleware(async ctx => {
        if (!ctx.request || isAPIError(ctx.context.returned)) return;
        const action = AUDITED[ctx.path];
        const userId = ctx.context.newSession?.user.id ?? ctx.context.session?.user.id;
        if (!action || !userId) return;
        await hooks.audit(userId, action).catch(error => hooks.log({ event: 'identity.audit_failed', action, message: String(error) }));
      }),
    },
    databaseHooks: {
      user: {
        create: {
          // One owner user (the synthetic owner email), attached to the owner actor; every other user is an invited
          // person's, created only inside PeopleService's accept, without an actor until that accept attaches one.
          before: async user => {
            const invited = invitedSignUp.getStore();
            if (invited && user.email === invited.email) return { data: { ...user, actorId: null } };
            // CONFLICT, not FORBIDDEN: Better Auth turns a 403 here into a silent generic sign-up response.
            if (invited || user.email !== SYNTHETIC_OWNER_EMAIL || await hooks.hasOwnerUser()) {
              throw APIError.from('CONFLICT', { code: 'OWNER_ONLY', message: 'The owner has one sign-in user; anyone else joins by an invitation' });
            }
            return { data: { ...user, actorId: await hooks.ownerActorId() } };
          },
        },
      },
      session: {
        create: {
          // ADR-0016: a removed person (or a user whose person is gone) never gets a session, by any sign-in method.
          before: async session => {
            const verdict = await hooks.sessionVerdict(session.userId);
            if (verdict === 'membership_removed') {
              throw APIError.from('UNAUTHORIZED', { code: 'MEMBERSHIP_REMOVED', message: 'You were removed from this workspace' });
            }
            if (verdict === 'not_a_member') {
              throw APIError.from('UNAUTHORIZED', { code: 'NOT_A_MEMBER', message: 'You are not a member of this workspace' });
            }
          },
        },
      },
    },
  });
}

/** Audited Better Auth actions (sign-out is not: Better Auth does not hand the ended session to the after hook). */
const AUDITED: Record<string, string> = {
  '/sign-in/username': 'auth.signed_in',
  '/revoke-sessions': 'auth.signed_out_all',
  '/change-password': 'auth.password_changed',
};

export type BetterAuthInstance = ReturnType<typeof createAuth>;

export class BetterAuthIdentity implements IdentityPort {
  readonly name = 'local-signin';
  readonly requiresSignIn = true;
  readonly auth: BetterAuthInstance;
  private readonly trustedOrigins: string[];
  private readonly log: Log;
  private ready: Promise<Owner> | undefined;
  /** ADR-0012 Amendment 1: follows each AccessLobby session's receipt; undefined while AccessLobby is off. */
  private readonly accessLobbySessions: AccessLobbySessions | undefined;

  constructor(private readonly db: Db, private readonly settings: SignInSettings, options: BetterAuthIdentityOptions = {}) {
    if (!settings.auth.sessionSecret) throw new Error('POII_SESSION_SECRET is required for local-signin');
    this.trustedOrigins = [originOf(settings.webBaseUrl)].filter((o): o is string => !!o);
    this.log = options.log ?? (event => console.info(JSON.stringify(event)));
    this.accessLobbySessions = settings.accesslobby
      ? new AccessLobbySessions(db, new AccessLobbyClient(settings.accesslobby), {
        log: this.log, audit: (action, details, userId) => this.auditOwner(action, details, userId),
      })
      : undefined;
    this.auth = createAuth(db, settings, {
      ownerActorId: async () => (await this.owner()).actor.id,
      hasOwnerUser: () => this.hasOwnerUser(),
      isOwnerUser: userId => this.isOwnerUser(userId),
      sessionVerdict: userId => this.sessionVerdict(userId),
      audit: (userId, action) => this.auditUser(userId, action),
      auditOwner: (action, details, userId) => this.auditOwner(action, details, userId), // #17
      log: this.log,
      accessLobbySessions: this.accessLobbySessions,
      hasPassword: userId => this.hasPassword(userId),
      accessLobbyTeam: settings.teamSignIn ? this.accessLobbyTeam() : undefined,
    });
  }

  invalidate(): void {
    this.ready = undefined;
  }

  /** Workspace, owner and (while no sign-in user exists) the bootstrapped owner user. Cached until invalidate(). */
  ensureReady(): Promise<Owner> {
    this.ready ??= this.bootstrap().catch(error => {
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }

  async resolve(request: IdentityRequest): Promise<ResolvedIdentity> {
    await this.ensureReady();
    const cookie = header(request, 'cookie');
    if (!cookie) throw unauthenticated();
    // Only the cookie is handed to Better Auth: it reads the session row on every call (cookie cache off).
    const found = await this.auth.api.getSession({ headers: new Headers({ cookie }) });
    if (!found) throw unauthenticated();
    assertNotCrossSite(request, this.trustedOrigins);
    // ADR-0012 Amendment 1: a session that came from AccessLobby is followed through its receipt (401 when it ended,
    // 503 during an AccessLobby outage past the grace, and for every write that cannot be rechecked).
    await this.accessLobbySessions?.check(found.session.id, found.user.id, request.method,
      this.settings.teamSignIn === true || found.user.email === SYNTHETIC_OWNER_EMAIL);
    const owner = await this.actorOf(found.user.id, found.user.actorId ?? null, found.user.email);
    return { ...owner, via: 'session' };
  }

  /**
   * Express middleware for `/v1/auth`, mounted before any body parser so Better Auth reads the raw body:
   * sets the client address header, waits for the bootstrap, then hands the request to Better Auth.
   */
  httpHandlers(): NodeMiddleware[] {
    const handler = toNodeHandler(this.auth);
    const { trustProxy, clientIpHeader } = this.settings.auth;
    return [
      (req, res, next) => {
        // ADR-0015 §13: the connector's authorisation server metadata is served once, curated, at the RFC 8414 address
        // (modules/connector); the copy the plugin would answer under /v1/auth is not offered.
        if (req.url?.toLowerCase().startsWith('/.well-known/')) {
          res.statusCode = 404;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found' }));
          return;
        }
        const address = clientAddress(req.headers, req.socket.remoteAddress, trustProxy, clientIpHeader);
        delete req.headers[CLIENT_IP_HEADER];
        if (address) req.headers[CLIENT_IP_HEADER] = address;
        this.ensureReady().then(() => next(), next);
      },
      (req, res, next) => {
        handler(req, res).catch(next);
      },
    ];
  }

  private async hasOwnerUser(): Promise<boolean> {
    return (await this.db.orm.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, SYNTHETIC_OWNER_EMAIL)).limit(1)).length > 0;
  }

  /** ADR-0016: whether this Better Auth user is the owner's (every other one came from an invitation). */
  async isOwnerUser(userId: string): Promise<boolean> {
    const row = (await this.db.orm.select({ email: authUser.email }).from(authUser).where(eq(authUser.id, userId)).limit(1))[0];
    return row?.email === SYNTHETIC_OWNER_EMAIL;
  }

  /** ADR-0016: the owner's user may always sign in; an invited person's only while their person and membership are active. */
  private async sessionVerdict(userId: string): Promise<SessionVerdict> {
    const user = (await this.db.orm.select({ email: authUser.email, actorId: authUser.actorId }).from(authUser).where(eq(authUser.id, userId)).limit(1))[0];
    if (!user) return 'not_a_member';
    if (user.email === SYNTHETIC_OWNER_EMAIL) return 'ok';
    if (!user.actorId) return 'not_a_member';
    const row = (await this.db.orm.select({ removedAt: workspaceMember.removedAt, revokedAt: actor.revokedAt }).from(workspaceMember)
      .innerJoin(actor, and(eq(actor.id, workspaceMember.actorId), eq(actor.workspaceId, workspaceMember.workspaceId)))
      .where(eq(workspaceMember.actorId, user.actorId)).limit(1))[0];
    if (!row) return 'not_a_member';
    return row.removedAt || row.revokedAt ? 'membership_removed' : 'ok';
  }

  /**
   * ADR-0016: creates an invited person's sign-in user, with no actor and no session yet (PeopleService attaches the
   * new person in its accept transaction, then signs them in). Better Auth hashes the password and applies the same
   * rules as for the owner (12 to 128 characters; login 3 to 30 letters, digits, `_` or `.`, unique, case-insensitive).
   */
  async createMemberUser(input: { login: string; password: string; displayName: string }): Promise<string> {
    await this.ensureReady();
    const email = syntheticMemberEmail(newId());
    try {
      const created = await invitedSignUp.run({ email }, () => this.auth.api.signUpEmail({
        body: { name: input.displayName, email, password: input.password, username: input.login },
      }));
      return created.user.id;
    } catch (error) {
      const code = isAPIError(error) ? (error.body as { code?: string } | undefined)?.code : undefined;
      if (code === 'USERNAME_IS_ALREADY_TAKEN') throw new AppError(409, 'login_taken', 'This login is already in use; choose another');
      if (code === 'PASSWORD_TOO_SHORT' || code === 'PASSWORD_TOO_LONG') {
        throw new AppError(400, 'invalid_password', `The password must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters`);
      }
      if (code === 'USERNAME_TOO_SHORT' || code === 'USERNAME_TOO_LONG' || code === 'INVALID_USERNAME') {
        throw new AppError(400, 'invalid_login', 'The login must be 3 to 30 letters, digits, _ or .');
      }
      throw error;
    }
  }

  /** Whether this sign-in user has a password (not when they joined with AccessLobby). */
  private async hasPassword(userId: string): Promise<boolean> {
    return (await this.db.orm.select({ id: authAccount.id }).from(authAccount)
      .where(and(eq(authAccount.userId, userId), eq(authAccount.providerId, 'credential'), isNotNull(authAccount.password))).limit(1)).length > 0;
  }

  /** ADR-0016 Amendment 1, part C: what the AccessLobby plugin needs so that an invited person can join with it. */
  private accessLobbyTeam(): AccessLobbyTeam {
    /** Drops this AccessLobby identity's link to someone no longer in (removed, or gone in a restore); never the owner's. */
    const release = async (exec: Exec, issuer: string, subject: string, personId: string): Promise<void> => {
      const removed = exec.select({ id: authUser.id }).from(authUser)
        .leftJoin(workspaceMember, eq(workspaceMember.actorId, authUser.actorId))
        .where(and(ne(authUser.email, SYNTHETIC_OWNER_EMAIL), or(isNull(workspaceMember.id), isNotNull(workspaceMember.removedAt))));
      await exec.delete(identityLink).where(and(
        or(and(eq(identityLink.issuer, issuer), eq(identityLink.subject, subject)), eq(identityLink.personId, personId)),
        inArray(identityLink.authUserId, removed),
      ));
    };
    return {
      checkInvitation: async secret => {
        const digest = invitationDigest(secret);
        assertUsable(await findInvitation(this.db.orm, digest));
        return digest!;
      },
      releaseRemoved: (issuer, subject, personId) => release(this.db.orm, issuer, subject, personId),
      join: async ({ invitation, displayName, issuer, subject, personId }) => {
        const email = syntheticMemberEmail(newId());
        const context = await this.auth.$context;
        // Better Auth creates the user, as for a password sign-up, but with no login and no credential account.
        const user = await invitedSignUp.run({ email }, () => context.internalAdapter.createUser({ name: displayName, email, emailVerified: false }, { method: 'sso-oidc', sso: { providerId: 'accesslobby' } }));
        try {
          return await this.db.orm.transaction(async tx => {
            await release(tx, issuer, subject, personId);
            const { ctx } = await joinByInvitation(tx, { digest: invitation, userId: user.id, displayName });
            // The unique indexes decide, so an account that is already someone's here cannot join a second time.
            await tx.insert(identityLink).values({ id: newId(), issuer, subject, personId, authUserId: user.id, actorId: ctx.actor.id });
            return { userId: user.id };
          });
        } catch (error) {
          await this.discardUser(user.id).catch(() => undefined);
          const cause = (error as { cause?: { code?: string; constraint?: string } }).cause ?? (error as { code?: string; constraint?: string });
          if (cause.code === '23505' && cause.constraint === 'identity_link_issuer_subject_unique') return { refused: 'IDENTITY_ALREADY_LINKED' };
          if (cause.code === '23505' && cause.constraint === 'identity_link_person_unique') return { refused: 'PERSON_ALREADY_LINKED' };
          throw error;
        }
      },
    };
  }

  /**
   * ADR-0015 §11: whether `password` is the current password of the sign-in user of this person actor (the request's
   * own actor, resolved from its session). Reads the user's credential account and runs Better Auth's own verifier (its
   * scrypt), so it creates, extends and ends no session and writes nothing. False for a person without a password, and
   * for a password outside 1 to 128 characters (never hashed); a person without a password costs the same hashing work
   * as a wrong password. Rate limiting is the caller's (as for every POII route; Better Auth limits only its own).
   */
  async verifyPassword(actorId: string, password: string): Promise<boolean> {
    if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) return false;
    await this.ensureReady();
    const context = await this.auth.$context;
    const row = (await this.db.orm.select({ hash: authAccount.password }).from(authAccount)
      .innerJoin(authUser, eq(authUser.id, authAccount.userId))
      .where(and(eq(authUser.actorId, actorId), eq(authAccount.providerId, 'credential'))).limit(1))[0];
    if (!row?.hash) {
      await context.password.hash(password);
      return false;
    }
    return context.password.verify({ hash: row.hash, password });
  }

  /**
   * ADR-0016: accepting an invitation sets a session cookie, so it gets the same CSRF check as every cookie-authenticated
   * change (a forged cross-site accept could otherwise sign a browser in as someone else).
   */
  assertSameSite(request: IdentityRequest): void {
    assertNotCrossSite(request, this.trustedOrigins);
  }

  /** ADR-0016: whether a login is in use (logins are stored in lower case). */
  async loginTaken(login: string): Promise<boolean> {
    return (await this.db.orm.select({ id: authUser.id }).from(authUser).where(eq(authUser.username, login.toLowerCase())).limit(1)).length > 0;
  }

  /** ADR-0016: removes a user that never got its person (an accept that failed after the user was created). */
  async discardUser(userId: string): Promise<void> {
    await this.db.orm.delete(authUser).where(and(eq(authUser.id, userId), isNull(authUser.actorId)));
  }

  /**
   * ADR-0016: signs a person in right after they accepted an invitation, exactly as a password sign-in would (a
   * Better Auth session, its cookie in the returned Set-Cookie values). Server-side, with the client's address and
   * user agent for the session row.
   */
  async signInMember(login: string, password: string, request: { headers: Record<string, string | string[] | undefined>; socket?: { remoteAddress?: string } }): Promise<string[]> {
    const headers = new Headers();
    const { trustProxy, clientIpHeader } = this.settings.auth;
    const address = clientAddress(request.headers, request.socket?.remoteAddress, trustProxy, clientIpHeader);
    if (address) headers.set(CLIENT_IP_HEADER, address);
    const agent = header(request, 'user-agent');
    if (agent) headers.set('user-agent', agent);
    const result = await this.auth.api.signInUsername({ body: { username: login, password }, headers, returnHeaders: true });
    return result.headers.getSetCookie();
  }

  private owner(): Promise<Owner> {
    return bootstrapOwnerWorkspace(this.db, this.settings.ownerDisplayName, this.name);
  }

  /**
   * The person actor a Better Auth user signs in as. The owner's user is re-attached to the current owner when its actor
   * no longer exists (after a restore); any other user without its person has no access (ADR-0016).
   */
  private async actorOf(userId: string, actorId: string | null, email: string): Promise<Owner> {
    const row = actorId ? await this.person(actorId) : undefined;
    if (!row) {
      if (email !== SYNTHETIC_OWNER_EMAIL) throw notAMember();
      return this.reattach(userId);
    }
    if (row.actor.revokedAt) throw unauthenticated('This person has been revoked');
    return row;
  }

  private async person(actorId: string): Promise<Owner | undefined> {
    return (await this.db.orm.select({ actor, workspace }).from(actor)
      .innerJoin(workspace, eq(workspace.id, actor.workspaceId))
      .where(and(eq(actor.id, actorId), eq(actor.kind, 'person'))).limit(1))[0];
  }

  private async reattach(userId: string): Promise<Owner> {
    const owner = await this.owner();
    await this.db.orm.transaction(async tx => {
      await tx.update(authUser).set({ actorId: owner.actor.id }).where(eq(authUser.id, userId));
      await tx.insert(auditEvent).values({
        id: newId(), workspaceId: owner.workspace.id, actorId: owner.actor.id, action: 'identity.credential_reattached',
        targetType: 'actor', targetId: owner.actor.id, details: {},
      });
    });
    this.log({ event: 'identity.credential_reattached' });
    return owner;
  }

  private async bootstrap(): Promise<Owner> {
    const owner = await this.owner();
    const user = (await this.db.orm.select({ id: authUser.id, actorId: authUser.actorId }).from(authUser)
      .where(eq(authUser.email, SYNTHETIC_OWNER_EMAIL)).limit(1))[0];
    const password = this.settings.auth.bootstrapPassword;
    if (user) {
      if (password) {
        this.log({ event: 'identity.bootstrap_password_ignored', message: 'A sign-in user already exists; remove POII_OWNER_BOOTSTRAP_PASSWORD' });
      }
      // A restore removed the actor the user was attached to: re-attach it to the current owner now.
      if (!user.actorId || !(await this.person(user.actorId))) await this.reattach(user.id);
      return owner;
    }
    if (!password) {
      this.log({ event: 'identity.signin_not_configured', message: 'Set POII_OWNER_BOOTSTRAP_PASSWORD to create the owner password' });
      return owner;
    }
    try {
      // Server-side call: no HTTP request, so the sign-up refusal hook lets it through. Better Auth hashes the password.
      await this.auth.api.signUpEmail({
        body: { name: this.settings.ownerDisplayName, email: SYNTHETIC_OWNER_EMAIL, password, username: this.settings.auth.ownerLogin },
      });
    } catch (error) {
      // Another API process may have created the owner first (auth_user_email_unique); anything else is fatal.
      if (await this.hasOwnerUser()) return owner;
      throw error;
    }
    if (!(await this.hasOwnerUser())) throw new Error('Better Auth did not create the owner user');
    await this.db.orm.insert(auditEvent).values({
      id: newId(), workspaceId: owner.workspace.id, actorId: owner.actor.id, action: 'identity.owner_password_bootstrapped',
      targetType: 'actor', targetId: owner.actor.id, details: { login: this.settings.auth.ownerLogin.toLowerCase() },
    });
    this.log({ event: 'identity.owner_password_bootstrapped', login: this.settings.auth.ownerLogin.toLowerCase() });
    return owner;
  }

  /** #17: an audit event in the owner's workspace, attributed to the user's actor when one is given and still exists. */
  private async auditOwner(action: string, details: Record<string, unknown>, userId?: string): Promise<void> {
    try {
      const owner = await this.ensureReady();
      const row = userId
        ? (await this.db.orm.select({ actor }).from(authUser).innerJoin(actor, eq(actor.id, authUser.actorId)).where(eq(authUser.id, userId)).limit(1))[0]
        : undefined;
      await this.db.orm.insert(auditEvent).values({
        id: newId(), workspaceId: row?.actor.workspaceId ?? owner.workspace.id, actorId: row?.actor.id ?? null, action,
        targetType: 'actor', targetId: row?.actor.id ?? owner.actor.id, details,
      });
    } catch (error) {
      this.log({ event: 'identity.audit_failed', action, message: String(error) });
    }
  }

  private async auditUser(userId: string, action: string): Promise<void> {
    const row = (await this.db.orm.select({ actor }).from(authUser)
      .innerJoin(actor, eq(actor.id, authUser.actorId)).where(eq(authUser.id, userId)).limit(1))[0];
    if (!row) return;
    await this.db.orm.insert(auditEvent).values({
      id: newId(), workspaceId: row.actor.workspaceId, actorId: row.actor.id, action, targetType: 'actor', targetId: row.actor.id, details: {},
    });
  }
}
