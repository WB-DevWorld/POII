import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { catchError, from, mergeMap, of, throwError, type Observable } from 'rxjs';
import { v7 } from 'uuid';
import type { Db } from '../db/client.js';
import { idempotencyKey } from '../db/schema/index.js';
import type { IdentityPort } from '../ports/identity.js';
import { badRequest, conflict } from './errors.js';
import { withMembership } from './membership.js';
import { headerValue, requestPath, type PoiiRequest, type PoiiResponse } from './request-context.js';
import { DB, IDENTITY_PORT } from './tokens.js';
import { canonicalJson, sha256Hex } from './util.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/**
 * Restore is idempotent by itself and replaces the workspace; backups are too large to keep as replies.
 * AI previews carry source text in their reply and must never be stored as a replay (#13 AI).
 * Token creation is excluded too: its response holds the token secret, which must never be stored (#14). So is creating
 * an invitation or a share link, whose response holds the link's secret (ADR-0016). Changing an AI cap carries the
 * password in its body, and the stored request hash would be a hash of it (ADR-0015 §11); setting a cap is idempotent.
 * Giving an AI consent is never stored either: a standing one carries the password the same way (ADR-0019 §9).
 * The preview of an Ask POII turn carries the whole request, history and items included (ADR-0020 §10): never stored.
 */
const NOT_IDEMPOTENT_BY_KEY = new Set([
  '/v1/restore', '/v1/backup', '/v1/ai/preview', '/v1/tokens', '/v1/people/invitations', '/v1/share-links', '/v1/ai/caps', '/v1/ai/consents',
  // ADR-0015 §13: a registered client's secret, and a redirect carrying an authorisation code, are never stored either.
  '/v1/connector/clients', '/v1/connector/authorization',
  // ADR-0026: connecting Claude Code answers its capture token's secret, never stored either.
  '/v1/captures/connections',
]);
/** ADR-0022: turning an approver's AI allowance on carries the owner's password, so it is never stored either. */
const AI_ALLOWANCE_ROUTE = /^\/v1\/people\/[^/]+\/ai-allowance$/;
/** Routes with an id in their path whose reply must never be stored for replay (see NOT_IDEMPOTENT_BY_KEY). */
const NOT_IDEMPOTENT_PATTERNS = [
  /^\/v1\/chats\/[^/]+\/turns\/[^/]+\/preview$/,
  // ADR-0009 Amendment 1: the reply holds the reset link's secret.
  /^\/v1\/people\/[^/]+\/password-reset$/,
];
/**
 * Routes whose Idempotency-Key is claimed before the handler runs: a row is inserted first, on the key's primary key, so
 * that of two requests with the same key and body arriving together (a double press without JavaScript, a resend after
 * a network error) only one runs. The other waits for the first reply and answers it as a replay, or `409
 * send_in_progress` when the first is still on its way after IN_FLIGHT_WAIT_MS; a first request that fails lets the key
 * go, so the next one runs. Sending an Ask POII turn may start a paid provider call (ADR-0020 §6; gated: AI spend), so its
 * key is claimed first. Every other route stores its reply after the handler, as before.
 */
const CLAIM_FIRST_PATTERNS = [/^\/v1\/chats\/[^/]+\/turns\/[^/]+\/send$/];
/** The `status` of a claimed key whose first request has not answered yet: never an HTTP status, never replayed. */
export const IN_FLIGHT_STATUS = 0;
/** How long a request waits for the first request with its key to answer, looking every IN_FLIGHT_POLL_MS. */
export const IN_FLIGHT_WAIT_MS = 5_000;
const IN_FLIGHT_POLL_MS = 100;
/** A claim this old was left by a request that never finished (the API stopped while it ran): the next request takes it over. */
export const IN_FLIGHT_STALE_SECONDS = 120;

type StoredReply = typeof idempotencyKey.$inferSelect;
interface Claim { key: string; workspaceId: string; requestSha256: string; token: string }
/** /v1/auth/* is Better Auth's own handler (local-signin), mounted before Nest; nothing there is resolved per request. */
const AUTH_PREFIX = '/v1/auth/';
/**
 * ADR-0016: the invitation page's two calls (checking a link, accepting it) come from someone who has no session yet.
 * They are answered without resolving an actor; the link's secret is their only credential (modules/people).
 */
export const PUBLIC_INVITATION_PREFIX = '/v1/invitations/';
/**
 * ADR-0016 §6: a shared item is read by someone without a session (a guest with the link). Answered without resolving
 * an actor; the link's secret is the only credential, and the read stays inside the link's workspace (modules/sharing).
 */
export const PUBLIC_SHARED_PREFIX = '/v1/shared/';
/**
 * ADR-0009 Amendment 1: a password reset link is used by someone who cannot sign in. Answered without resolving an actor;
 * the link's secret is the only credential (modules/people, auth/password-reset.ts).
 */
export const PUBLIC_PASSWORD_RESET_PREFIX = '/v1/password-resets/';
/**
 * ADR-0015 §13: the connector's MCP endpoint takes a connector access token only, never a session or an owner token; it
 * resolves its own actor (modules/connector) and exists only while the connector is on.
 */
export const CONNECTOR_MCP_ROUTE = '/v1/mcp';

/** Lower-case path without trailing slashes ('/' stays '/'). */
export function normalizedPath(path: string): string {
  const trimmed = path.toLowerCase().replace(/\/+$/, '');
  return trimmed || '/';
}

/**
 * For every /v1 request except /v1/auth/*, /v1/invitations/*, /v1/shared/*, /v1/password-resets/* and /v1/mcp: resolves the actor and workspace through the identity
 * port (which also checks a person's membership in that workspace, ADR-0016), then applies
 * Idempotency-Key semantics to mutating calls (same key + same body → the stored first response;
 * same key + different body → 409 idempotency_mismatch). On the routes of CLAIM_FIRST_PATTERNS the key is claimed
 * before the handler runs, so a second request while the first is on its way never runs it.
 */
@Injectable()
export class ContextInterceptor implements NestInterceptor {
  constructor(
    @Inject(IDENTITY_PORT) private readonly identity: IdentityPort,
    @Inject(DB) private readonly db: Db,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<PoiiRequest>();
    const res = context.switchToHttp().getResponse<PoiiResponse>();
    const path = requestPath(req);
    // Express matches routes case-insensitively and ignores a trailing slash: decide on the normalized path.
    const route = normalizedPath(path);
    if (route !== '/v1' && !route.startsWith('/v1/')) return next.handle();
    if (route.startsWith(AUTH_PREFIX) || route.startsWith(PUBLIC_INVITATION_PREFIX) || route.startsWith(PUBLIC_SHARED_PREFIX)
      || route.startsWith(PUBLIC_PASSWORD_RESET_PREFIX)) return next.handle();
    if (route === CONNECTOR_MCP_ROUTE) return next.handle();

    const resolved = await this.identity.resolve({ headers: req.headers, method: req.method });
    // The identity port normally checks the membership (OwnerTokenIdentity wraps every adapter); a port composed
    // without that wrapper still gets the check here, so no person ever acts without an active membership.
    const who = resolved.actor.kind === 'person' && resolved.actor.role === undefined
      ? await withMembership(this.db.orm, resolved.actor, resolved.workspace.id)
      : resolved.actor;
    const requestId = req.requestId ?? v7();
    req.poii = { actor: who, workspace: { id: resolved.workspace.id, name: resolved.workspace.name }, requestId };

    const method = req.method.toUpperCase();
    const key = headerValue(req, 'idempotency-key');
    if (key === undefined || !MUTATING.has(method) || NOT_IDEMPOTENT_BY_KEY.has(route) || route.startsWith('/v1/tokens/')
      || AI_ALLOWANCE_ROUTE.test(route) || NOT_IDEMPOTENT_PATTERNS.some(p => p.test(route))) return next.handle();
    if (!key || key.length > 200) throw badRequest('invalid_idempotency_key', 'Idempotency-Key must be 1 to 200 characters');

    const workspaceId = resolved.workspace.id;
    const storedKey = `${workspaceId}:${key}`;
    const requestSha256 = sha256Hex(canonicalJson({ method, path, body: req.body ?? null }));
    if (CLAIM_FIRST_PATTERNS.some(p => p.test(route))) {
      return this.claimFirst(next, res, { key: storedKey, workspaceId, requestSha256, token: v7() });
    }
    const existing = (await this.db.orm.select().from(idempotencyKey)
      .where(and(eq(idempotencyKey.key, storedKey), eq(idempotencyKey.workspaceId, workspaceId))))[0];
    if (existing) {
      if (existing.requestSha256 !== requestSha256) throw mismatch();
      // Only a claim-first route leaves a claim, and its hash names that route; a claim is never replayed as a reply.
      if (existing.status === IN_FLIGHT_STATUS) throw inProgress();
      return replay(res, existing);
    }
    return next.handle().pipe(mergeMap(async body => {
      const status = res.statusCode;
      if (status >= 200 && status < 300) {
        await this.db.orm.insert(idempotencyKey).values({
          key: storedKey, workspaceId, requestSha256, status, response: (body ?? {}) as object,
        }).onConflictDoNothing();
      }
      return body;
    }));
  }

  /**
   * CLAIM_FIRST_PATTERNS: the handler runs only for the request that holds the key's claim. A 2xx reply replaces the
   * claim, so the next request with the key answers it; anything else (an error, another status) deletes the claim.
   */
  private async claimFirst(next: CallHandler, res: PoiiResponse, claim: Claim): Promise<Observable<unknown>> {
    const stored = await this.claimOrWait(claim);
    if (stored) return replay(res, stored);
    const mine = and(eq(idempotencyKey.key, claim.key), eq(idempotencyKey.status, IN_FLIGHT_STATUS),
      sql`${idempotencyKey.response}->>'claim' = ${claim.token}`);
    // A claim that cannot be let go now stays until it is stale (IN_FLIGHT_STALE_SECONDS); the error is the handler's.
    const letGo = () => this.db.orm.delete(idempotencyKey).where(mine).then(() => undefined, () => undefined);
    return next.handle().pipe(
      mergeMap(async body => {
        const status = res.statusCode;
        if (status >= 200 && status < 300) {
          await this.db.orm.update(idempotencyKey).set({ status, response: (body ?? {}) as object }).where(mine);
        } else {
          await letGo();
        }
        return body;
      }),
      catchError(error => from(letGo()).pipe(mergeMap(() => throwError(() => error)))),
    );
  }

  /**
   * The key's claim (null), or the stored first reply. While another request holds the claim, looks again every
   * IN_FLIGHT_POLL_MS for IN_FLIGHT_WAIT_MS, then 409 send_in_progress; nothing is done for this request meanwhile.
   */
  private async claimOrWait(claim: Claim): Promise<StoredReply | null> {
    const until = Date.now() + IN_FLIGHT_WAIT_MS;
    for (;;) {
      const claimed = await this.db.orm.insert(idempotencyKey).values({
        key: claim.key, workspaceId: claim.workspaceId, requestSha256: claim.requestSha256, status: IN_FLIGHT_STATUS,
        response: { claim: claim.token },
      }).onConflictDoNothing().returning({ key: idempotencyKey.key });
      if (claimed.length) return null;
      const row = (await this.db.orm.select().from(idempotencyKey)
        .where(and(eq(idempotencyKey.key, claim.key), eq(idempotencyKey.workspaceId, claim.workspaceId))))[0];
      if (row) {
        if (row.requestSha256 !== claim.requestSha256) throw mismatch();
        if (row.status !== IN_FLIGHT_STATUS) return row;
        const taken = await this.db.orm.update(idempotencyKey)
          .set({ response: { claim: claim.token }, createdAt: sql`now()` })
          .where(and(eq(idempotencyKey.key, claim.key), eq(idempotencyKey.status, IN_FLIGHT_STATUS),
            sql`${idempotencyKey.createdAt} < now() - make_interval(secs => ${IN_FLIGHT_STALE_SECONDS})`))
          .returning({ key: idempotencyKey.key });
        if (taken.length) return null;
      }
      if (Date.now() >= until) throw inProgress();
      await sleep(IN_FLIGHT_POLL_MS);
    }
  }
}

const mismatch = () => conflict('idempotency_mismatch', 'This Idempotency-Key was used with a different request');
const inProgress = () => conflict('send_in_progress',
  'A request with this Idempotency-Key is still on its way; nothing was done twice. Reload in a moment to see its result');

/** The stored first reply, again, marked as a replay. */
function replay(res: PoiiResponse, stored: StoredReply): Observable<unknown> {
  res.status(stored.status);
  res.setHeader('idempotent-replay', 'true');
  return of(stored.status === 204 ? undefined : stored.response);
}
