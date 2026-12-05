import { Inject, Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { mergeMap, of, type Observable } from 'rxjs';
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
]);
/** ADR-0022: turning an approver's AI allowance on carries the owner's password, so it is never stored either. */
const AI_ALLOWANCE_ROUTE = /^\/v1\/people\/[^/]+\/ai-allowance$/;
/** Routes with an id in their path whose reply must never be stored for replay (see NOT_IDEMPOTENT_BY_KEY). */
const NOT_IDEMPOTENT_PATTERNS = [/^\/v1\/chats\/[^/]+\/turns\/[^/]+\/preview$/];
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
 * For every /v1 request except /v1/auth/*, /v1/invitations/*, /v1/shared/* and /v1/mcp: resolves the actor and workspace through the identity
 * port (which also checks a person's membership in that workspace, ADR-0016), then applies
 * Idempotency-Key semantics to mutating calls (same key + same body → the stored first response;
 * same key + different body → 409 idempotency_mismatch).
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
    if (route.startsWith(AUTH_PREFIX) || route.startsWith(PUBLIC_INVITATION_PREFIX) || route.startsWith(PUBLIC_SHARED_PREFIX)) return next.handle();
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
    const existing = (await this.db.orm.select().from(idempotencyKey)
      .where(and(eq(idempotencyKey.key, storedKey), eq(idempotencyKey.workspaceId, workspaceId))))[0];
    if (existing) {
      if (existing.requestSha256 !== requestSha256) {
        throw conflict('idempotency_mismatch', 'This Idempotency-Key was used with a different request');
      }
      res.status(existing.status);
      res.setHeader('idempotent-replay', 'true');
      return of(existing.status === 204 ? undefined : existing.response);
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
}
