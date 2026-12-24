// ADR-0015 §13 connector, POII's side of the authorisation server: who may connect, the connections (grants) and their
// assistant actors, the registered clients, and the check of an access token on every MCP request.
//
// A connection is a connector_grant row. A person with `manage_connectors` (the owner, for now) allows a client on the
// consent page; POII then completes Better Auth's consent server-side and records the grant, with an ai_assistant actor
// named "<client name>, through the connector" (model "not stated", #100). An access token works only while all of these
// hold, checked on every request: the token is known, unrevoked, unexpired and meant for the MCP endpoint; its client is
// enabled; an active grant exists for its client and user, created no later than the token; the grant's assistant actor
// is not revoked; and the person who allowed it is still an active member holding `manage_connectors`. What it may do is
// what both the token and the grant carry, of `read` and `propose` (authorization.ts decides).
import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  CONNECTOR_ASSISTANT_SUFFIX, type ConnectorAuthorizationView, type ConnectorClientView, type ConnectorDecisionRequest,
  type ConnectorDecisionResponse, type ConnectorGrantView, type CreateConnectorClientRequest, type CreatedConnectorClientResponse,
} from '@poii/contracts';
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import type { ToolCallEvent } from '@poii/mcp-tools';
import { isAPIError } from 'better-auth/api';
import { and, desc, eq, isNull, lt, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { z } from 'zod';
import { BetterAuthIdentity } from '../../adapters/better-auth.identity.js';
import { OwnerTokenIdentity } from '../../adapters/owner-token.identity.js';
import { can, requireCapability, type ConnectorScope } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, notFound } from '../../common/errors.js';
import { withMembership } from '../../common/membership.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, IDENTITY_PORT, SETTINGS } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { ConnectorSettings, Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import type { Exec } from '../../db/types.js';
import {
  actor, authOauthAccessToken, authOauthClient, authOauthConsent, authOauthRefreshToken, authSession, authUser, connectorGrant, workspace,
  type AuthOauthClientRow, type ConnectorGrantRow,
} from '../../db/schema/index.js';
import type { IdentityPort } from '../../ports/identity.js';
import { FixedWindowLimiter } from '../sharing/share-rate-limit.js';
import { CONNECTOR_ACCESS_TOKEN_PATTERN, CONNECTOR_ACCESS_TOKEN_PREFIX, OFFLINE_ACCESS } from './connector-oauth.js';

type CreateClient = z.output<typeof CreateConnectorClientRequest>;

const LAST_USED_EVERY_MS = 60_000;
const POII_SCOPES: readonly ConnectorScope[] = ['read', 'propose'];

/**
 * A refused access token, answered 401 with `WWW-Authenticate: Bearer` and the resource-metadata pointer. `error` is the
 * RFC 6750 code: null when no token was sent (the client should start sign-in), `invalid_token` otherwise.
 */
export class ConnectorUnauthorized extends Error {
  constructor(readonly error: 'invalid_token' | null, readonly description: string) {
    super(description);
  }
}

/** The request context of an MCP call: the connection's assistant actor, with the scopes it may use. */
export interface ConnectorCall {
  ctx: RequestContext;
  grantId: string;
}

/** The Better Auth adapter behind the identity port (the connector requires local-signin; auth/settings.ts refuses otherwise). */
function signInOf(identity: IdentityPort): BetterAuthIdentity {
  const inner = identity instanceof OwnerTokenIdentity ? identity.inner : identity;
  if (!(inner instanceof BetterAuthIdentity)) throw new Error('The connector needs the local-signin identity adapter');
  return inner;
}

/** SHA-256, base64url without padding: how Better Auth stores an opaque token (without its prefix). */
const storedDigest = (token: string) => createHash('sha256').update(token).digest('base64url');

const isPoiiScope = (s: string): s is ConnectorScope => s === 'read' || s === 'propose';

/** Every redirect URI https (a web client), or every one http on a loopback address (a client on this computer). */
function applicationType(uris: string[]): 'web' | 'native' {
  const parsed = uris.map(u => new URL(u));
  if (parsed.some(u => u.hash || u.username || u.password)) {
    throw badRequest('invalid_redirect_uri', 'A redirect URI must not contain a fragment or credentials');
  }
  if (parsed.every(u => u.protocol === 'https:')) return 'web';
  if (parsed.every(u => u.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname.toLowerCase()))) return 'native';
  throw badRequest('invalid_redirect_uri', 'Redirect URIs must all use https, or all use http on a loopback address (127.0.0.1, [::1] or localhost)');
}

export function toClientView(row: AuthOauthClientRow): ConnectorClientView {
  const metadata = (row.metadata ?? {}) as Record<string, unknown>;
  return {
    clientId: row.clientId,
    name: row.name ?? row.clientId,
    redirectUris: row.redirectUris ?? [],
    confidential: row.tokenEndpointAuthMethod !== 'none',
    registeredBy: metadata.poiiRegisteredBy === 'owner' ? 'owner' : 'open_registration',
    disabled: row.disabled === true,
    createdAt: iso(row.createdAt),
  };
}

function toGrantView(row: ConnectorGrantRow, assistantDisplayName: string): ConnectorGrantView {
  return {
    id: row.id,
    clientId: row.clientId,
    clientName: row.clientName,
    scopes: row.scopes.filter(isPoiiScope),
    assistantActorId: row.assistantActorId,
    assistantDisplayName,
    createdByActorId: row.createdByActorId,
    state: row.revokedAt ? 'revoked' : 'active',
    createdAt: iso(row.createdAt),
    lastUsedAt: iso(row.lastUsedAt),
    revokedAt: iso(row.revokedAt),
    revokedByActorId: row.revokedByActorId,
  };
}

@Injectable()
export class ConnectorService {
  readonly connector: ConnectorSettings;
  private readonly signin: BetterAuthIdentity;
  private readonly limiter: FixedWindowLimiter;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(IDENTITY_PORT) identity: IdentityPort,
  ) {
    if (!settings.connector) throw new Error('ConnectorService is registered only while POII_CONNECTOR_ENABLED=true');
    this.connector = settings.connector;
    this.signin = signInOf(identity);
    this.limiter = new FixedWindowLimiter(settings.connector.ratePerMinute, 60_000);
  }

  // ----- consent ----------------------------------------------------------------------------------

  /** The signed authorisation request the web page received, checked and read. */
  private async request(oauthQuery: string) {
    const secret = this.settings.auth.sessionSecret;
    if (!secret || !(await verifyOAuthQueryParams(oauthQuery, secret))) {
      throw badRequest('connector_request_invalid', 'This connection request is not valid or has expired; start connecting again from the assistant');
    }
    const params = new URLSearchParams(oauthQuery);
    const clientId = params.get('client_id');
    const redirectUri = params.get('redirect_uri');
    if (!clientId || !redirectUri) throw badRequest('connector_request_invalid', 'This connection request names no client or redirect URI');
    const client = (await this.db.orm.select().from(authOauthClient).where(eq(authOauthClient.clientId, clientId)).limit(1))[0];
    if (!client || client.disabled) throw badRequest('connector_client_unknown', 'This assistant is not registered with POII, or it was disabled');
    const requested = (params.get('scope') ?? client.scopes?.join(' ') ?? '').split(' ').filter(Boolean);
    let redirectHost: string;
    try {
      redirectHost = new URL(redirectUri).host;
    } catch {
      throw badRequest('connector_request_invalid', 'This connection request has an invalid redirect URI');
    }
    return {
      client, redirectHost,
      scopes: POII_SCOPES.filter(s => requested.includes(s)),
      staysConnected: requested.includes(OFFLINE_ACCESS),
    };
  }

  /** The person's Better Auth user (one per person, ADR-0016). */
  private async authUserOf(actorId: string): Promise<string> {
    const row = (await this.db.orm.select({ id: authUser.id }).from(authUser).where(eq(authUser.actorId, actorId)).limit(1))[0];
    if (!row) throw new AppError(403, 'forbidden', 'Only a person who signs in to POII can connect an assistant');
    return row.id;
  }

  private async activeGrant(workspaceId: string, clientId: string, authUserId: string): Promise<ConnectorGrantRow | undefined> {
    return (await this.db.orm.select().from(connectorGrant).where(and(
      eq(connectorGrant.workspaceId, workspaceId), eq(connectorGrant.clientId, clientId), eq(connectorGrant.authUserId, authUserId),
      isNull(connectorGrant.revokedAt),
    )).limit(1))[0];
  }

  async authorizationView(ctx: RequestContext, oauthQuery: string): Promise<ConnectorAuthorizationView> {
    const { client, redirectHost, scopes, staysConnected } = await this.request(oauthQuery);
    const authUserId = ctx.actor.kind === 'person' ? await this.authUserOf(ctx.actor.id).catch(() => null) : null;
    const existing = authUserId ? await this.activeGrant(ctx.workspace.id, client.clientId, authUserId) : undefined;
    return {
      client: { clientId: client.clientId, name: client.name ?? client.clientId, redirectHost },
      scopes, staysConnected,
      canConnect: can(ctx.actor, 'manage_connectors'),
      alreadyConnected: existing !== undefined,
    };
  }

  /**
   * Allow or deny. Allowing needs `manage_connectors`; Better Auth then records its consent and issues the code, and POII
   * records the connection (or keeps an active one, with its new scopes). `cookie` is the person's session cookie, which
   * Better Auth's consent reads to know who consents.
   */
  async decide(ctx: RequestContext, input: ConnectorDecisionRequest, cookie: string | undefined): Promise<ConnectorDecisionResponse> {
    const { client, scopes } = await this.request(input.oauthQuery);
    if (!cookie) throw new AppError(401, 'unauthenticated', 'Sign in first');
    const clientName = client.name ?? client.clientId;
    if (input.decision === 'deny') {
      const url = await this.consent(false, input.oauthQuery, cookie);
      await audit(this.db.orm, ctx, 'connector.denied', 'connector_client', null, { clientId: client.clientId, clientName });
      return { redirectTo: url };
    }
    requireCapability(ctx.actor, 'manage_connectors');
    if (scopes.length === 0) throw badRequest('connector_scope_required', 'The assistant asked for no POII scope (read or propose)');
    const authUserId = await this.authUserOf(ctx.actor.id);
    const url = await this.consent(true, input.oauthQuery, cookie);
    // Better Auth answers an error redirect (for example a request that no longer validates) instead of a code: pass it on.
    if (!new URL(url).searchParams.has('code')) return { redirectTo: url };
    await this.db.orm.transaction(async tx => {
      const existing = (await tx.select().from(connectorGrant).where(and(
        eq(connectorGrant.workspaceId, ctx.workspace.id), eq(connectorGrant.clientId, client.clientId),
        eq(connectorGrant.authUserId, authUserId), isNull(connectorGrant.revokedAt),
      )).for('update').limit(1))[0];
      if (existing) {
        await tx.update(connectorGrant).set({ scopes: [...scopes] }).where(eq(connectorGrant.id, existing.id));
        await audit(tx, ctx, 'connector.reconnected', 'connector_grant', existing.id, { clientId: client.clientId, clientName, scopes });
        return;
      }
      const id = newId();
      const assistant = (await tx.insert(actor).values({
        id: newId(), workspaceId: ctx.workspace.id, kind: 'ai_assistant', displayName: `${clientName}${CONNECTOR_ASSISTANT_SUFFIX}`,
        authority: null,
        // #100: an MCP client names its app, not reliably its model. Unknown stays explicit.
        details: { via: 'connector', connectorGrantId: id, clientId: client.clientId, clientName, model: null, modelStatus: 'not_stated' },
      }).returning())[0]!;
      await tx.insert(connectorGrant).values({
        id, workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, assistantActorId: assistant.id, clientId: client.clientId,
        authUserId, clientName, scopes: [...scopes],
      });
      await audit(tx, ctx, 'connector.connected', 'connector_grant', id, {
        clientId: client.clientId, clientName, scopes, assistantActorId: assistant.id,
      });
    });
    return { redirectTo: url };
  }

  /** Better Auth's consent, called server-side with the person's session cookie. Returns where the browser goes next. */
  private async consent(accept: boolean, oauthQuery: string, cookie: string): Promise<string> {
    try {
      const result = await this.signin.auth.api.oauth2Consent({ body: { accept, oauth_query: oauthQuery }, headers: new Headers({ cookie }) });
      const url = (result as { url?: unknown }).url;
      if (typeof url !== 'string') throw new Error('Better Auth answered the consent without a redirect');
      return url;
    } catch (error) {
      if (isAPIError(error)) {
        if (error.statusCode === 401) throw new AppError(401, 'unauthenticated', 'Sign in first');
        throw badRequest('connector_request_invalid', 'This connection request is not valid or has expired; start connecting again from the assistant');
      }
      throw error;
    }
  }

  // ----- clients ----------------------------------------------------------------------------------

  async listClients(ctx: RequestContext): Promise<ConnectorClientView[]> {
    requireCapability(ctx.actor, 'manage_connectors');
    const rows = await this.db.orm.select().from(authOauthClient).orderBy(desc(authOauthClient.createdAt));
    return rows.map(toClientView);
  }

  /** Registers a client through Better Auth's admin endpoint (the person's session cookie names who registered it). */
  async createClient(ctx: RequestContext, input: CreateClient, cookie: string | undefined): Promise<CreatedConnectorClientResponse> {
    requireCapability(ctx.actor, 'manage_connectors');
    if (!cookie) throw new AppError(401, 'unauthenticated', 'Sign in first');
    const type = applicationType(input.redirectUris);
    let created: { client_id?: unknown; client_secret?: unknown };
    try {
      created = await this.signin.auth.api.adminCreateOAuthClient({
        headers: new Headers({ cookie }),
        body: {
          client_name: input.name,
          redirect_uris: input.redirectUris,
          application_type: type,
          token_endpoint_auth_method: input.confidential ? 'client_secret_basic' : 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          scope: `read propose ${OFFLINE_ACCESS}`,
          require_pkce: true,
          skip_consent: false,
          metadata: { poiiRegisteredBy: 'owner', poiiWorkspaceId: ctx.workspace.id, poiiActorId: ctx.actor.id },
        },
      }) as typeof created;
    } catch (error) {
      if (isAPIError(error) && error.statusCode < 500) {
        const body = error.body as { error_description?: string; message?: string } | undefined;
        throw badRequest('invalid_client_metadata', body?.error_description ?? body?.message ?? 'The client could not be registered');
      }
      throw error;
    }
    const clientId = String(created.client_id);
    const row = (await this.db.orm.select().from(authOauthClient).where(eq(authOauthClient.clientId, clientId)).limit(1))[0];
    if (!row) throw new Error('Better Auth did not store the client');
    // Audit target ids are uuids and a client id is not: the client id goes in the details.
    await audit(this.db.orm, ctx, 'connector.client_registered', 'connector_client', null, {
      clientId, name: input.name, redirectUris: input.redirectUris, confidential: input.confidential,
    });
    return { client: toClientView(row), clientSecret: typeof created.client_secret === 'string' ? created.client_secret : null };
  }

  /** Disables a client (it can no longer authorise or use a token) and revokes every connection it has. */
  async disableClient(ctx: RequestContext, clientId: string): Promise<void> {
    requireCapability(ctx.actor, 'manage_connectors');
    const client = (await this.db.orm.select().from(authOauthClient).where(eq(authOauthClient.clientId, clientId)).limit(1))[0];
    if (!client) throw notFound('Connector client');
    await this.db.orm.transaction(async tx => {
      await tx.update(authOauthClient).set({ disabled: true, updatedAt: new Date() }).where(eq(authOauthClient.clientId, clientId));
      const grants = await tx.select().from(connectorGrant).where(and(eq(connectorGrant.clientId, clientId), isNull(connectorGrant.revokedAt)));
      for (const grant of grants) await this.revokeIn(tx, ctx, grant);
      await tx.delete(authOauthAccessToken).where(eq(authOauthAccessToken.clientId, clientId));
      await tx.delete(authOauthRefreshToken).where(eq(authOauthRefreshToken.clientId, clientId));
      await tx.delete(authOauthConsent).where(eq(authOauthConsent.clientId, clientId));
      await audit(tx, ctx, 'connector.client_disabled', 'connector_client', null, { clientId, revokedConnections: grants.length });
    });
  }

  // ----- grants -----------------------------------------------------------------------------------

  async listGrants(ctx: RequestContext): Promise<ConnectorGrantView[]> {
    requireCapability(ctx.actor, 'manage_connectors');
    const assistant = alias(actor, 'assistant');
    const rows = await this.db.orm.select({ grant: connectorGrant, name: assistant.displayName }).from(connectorGrant)
      .innerJoin(assistant, eq(assistant.id, connectorGrant.assistantActorId))
      .where(eq(connectorGrant.workspaceId, ctx.workspace.id)).orderBy(desc(connectorGrant.createdAt));
    return rows.map(r => toGrantView(r.grant, r.name));
  }

  /** Revokes one connection: the grant, its assistant actor, and every token and consent of its client for that user. */
  async revokeGrant(ctx: RequestContext, id: string): Promise<void> {
    requireCapability(ctx.actor, 'manage_connectors');
    await this.db.orm.transaction(async tx => {
      const grant = (await tx.select().from(connectorGrant)
        .where(and(eq(connectorGrant.id, id), eq(connectorGrant.workspaceId, ctx.workspace.id))).for('update').limit(1))[0];
      if (!grant) throw notFound('Connection');
      if (grant.revokedAt) return;
      await this.revokeIn(tx, ctx, grant);
    });
  }

  private async revokeIn(tx: Exec, ctx: RequestContext, grant: ConnectorGrantRow): Promise<void> {
    const now = new Date();
    await tx.update(connectorGrant).set({ revokedAt: now, revokedByActorId: ctx.actor.id }).where(eq(connectorGrant.id, grant.id));
    await tx.update(actor).set({ revokedAt: now }).where(and(eq(actor.id, grant.assistantActorId), isNull(actor.revokedAt)));
    const pair = (t: typeof authOauthAccessToken | typeof authOauthRefreshToken | typeof authOauthConsent) =>
      and(eq(t.clientId, grant.clientId), eq(t.userId, grant.authUserId));
    await tx.delete(authOauthAccessToken).where(pair(authOauthAccessToken));
    await tx.delete(authOauthRefreshToken).where(pair(authOauthRefreshToken));
    await tx.delete(authOauthConsent).where(pair(authOauthConsent));
    await audit(tx, ctx, 'connector.revoked', 'connector_grant', grant.id, { clientId: grant.clientId, clientName: grant.clientName });
  }

  // ----- the token check (every MCP request) ------------------------------------------------------

  /** Resolves `Authorization: Bearer <access token>` to the connection's assistant actor, or throws ConnectorUnauthorized. */
  async resolve(authorization: string | undefined, requestId: string): Promise<ConnectorCall> {
    if (authorization === undefined || authorization.trim() === '') throw new ConnectorUnauthorized(null, 'Sign in to POII to connect');
    const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization);
    const token = match?.[1];
    if (!token || !CONNECTOR_ACCESS_TOKEN_PATTERN.test(token)) throw new ConnectorUnauthorized('invalid_token', 'The access token is not valid');
    const now = new Date();
    const row = (await this.db.orm.select({ token: authOauthAccessToken, clientDisabled: authOauthClient.disabled, sessionExpiresAt: authSession.expiresAt })
      .from(authOauthAccessToken)
      .innerJoin(authOauthClient, eq(authOauthClient.clientId, authOauthAccessToken.clientId))
      .leftJoin(authSession, eq(authSession.id, authOauthAccessToken.sessionId))
      .where(eq(authOauthAccessToken.token, storedDigest(token.slice(CONNECTOR_ACCESS_TOKEN_PREFIX.length)))).limit(1))[0];
    const t = row?.token;
    if (!row || !t || t.revoked || t.expiresAt.getTime() <= now.getTime() || row.clientDisabled || !t.userId) {
      throw new ConnectorUnauthorized('invalid_token', 'The access token is not valid, has been revoked or has run out');
    }
    // Audience (RFC 8707): a token meant for another resource is never accepted. Sender-constrained (DPoP) tokens are
    // not offered by this endpoint. A token tied to a session that has run out ends with it, as in Better Auth.
    if ((t.resources?.length && !t.resources.includes(this.connector.resource)) || t.confirmation != null
      || (t.sessionId && row.sessionExpiresAt && row.sessionExpiresAt.getTime() < now.getTime())) {
      throw new ConnectorUnauthorized('invalid_token', 'The access token is not valid for this resource');
    }
    const assistant = alias(actor, 'assistant');
    const person = alias(actor, 'person');
    const found = (await this.db.orm.select({ grant: connectorGrant, assistant, person, workspace }).from(connectorGrant)
      .innerJoin(assistant, eq(assistant.id, connectorGrant.assistantActorId))
      .innerJoin(person, eq(person.id, connectorGrant.createdByActorId))
      .innerJoin(workspace, eq(workspace.id, connectorGrant.workspaceId))
      .where(and(eq(connectorGrant.clientId, t.clientId), eq(connectorGrant.authUserId, t.userId), isNull(connectorGrant.revokedAt)))
      .orderBy(desc(connectorGrant.createdAt)).limit(1))[0];
    // A token issued before this connection began (for example from a code consented under a connection since revoked)
    // never counts for it. Better Auth records a token's creation as its `iat`, in whole seconds: compare in seconds.
    if (!found || found.assistant.revokedAt || t.createdAt.getTime() < Math.floor(found.grant.createdAt.getTime() / 1000) * 1000) {
      throw new ConnectorUnauthorized('invalid_token', 'This connection has been revoked');
    }
    // The person who allowed the connection must still be an active member who may allow connections.
    let personActor;
    try {
      personActor = await withMembership(this.db.orm, found.person, found.grant.workspaceId, this.settings.teamAdmin);
    } catch {
      throw new ConnectorUnauthorized('invalid_token', 'The person who connected this assistant is no longer a member');
    }
    if (!can(personActor, 'manage_connectors')) {
      throw new ConnectorUnauthorized('invalid_token', 'The person who connected this assistant may no longer allow connections');
    }
    const scopes = POII_SCOPES.filter(s => t.scopes.includes(s) && found.grant.scopes.includes(s));
    await this.db.orm.update(connectorGrant).set({ lastUsedAt: now }).where(and(
      eq(connectorGrant.id, found.grant.id),
      or(isNull(connectorGrant.lastUsedAt), lt(connectorGrant.lastUsedAt, new Date(now.getTime() - LAST_USED_EVERY_MS))),
    ));
    return {
      grantId: found.grant.id,
      ctx: {
        actor: { ...found.assistant, connector: { scopes } },
        workspace: { id: found.workspace.id, name: found.workspace.name },
        requestId,
      },
    };
  }

  /** Counts one MCP request of a connection. Null when allowed; otherwise the seconds to wait. */
  rateLimit(grantId: string): number | null {
    return this.limiter.hit(grantId);
  }

  /**
   * The audit row of one tool call: the tool and its outcome, attributed to the assistant actor; for a propose tool, what
   * it did (created, deduplicated or replayed) and the id of the source or candidate. Never its arguments or any text.
   */
  async recordToolCall(call: ConnectorCall, event: ToolCallEvent): Promise<void> {
    await audit(this.db.orm, call.ctx, 'connector.tool_called', 'connector_grant', call.grantId, {
      tool: event.tool, ok: event.ok, ...(event.error ? { error: event.error } : {}),
      ...(event.outcome ? { outcome: event.outcome } : {}),
      ...(event.sourceId ? { sourceId: event.sourceId } : {}),
      ...(event.recordId ? { recordId: event.recordId } : {}),
    });
  }
}
