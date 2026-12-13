// ADR-0015 §13 connector: POII's own routes around the authorisation server (consent, clients, connections), the MCP
// endpoint, and the discovery documents. Registered only while POII_CONNECTOR_ENABLED=true (app.module.ts); otherwise
// each of these paths answers 404. docs/api.md, "Connector (ADR-0015 §13)".
import { All, Body, Controller, Delete, Get, Headers, HttpCode, Inject, Optional, Param, Post, Query, Req, Res } from '@nestjs/common';
import {
  ConnectorAuthorizationQuery, ConnectorDecisionRequest, CreateConnectorClientRequest, type ConnectorAuthorizationView,
  type ConnectorClientView, type ConnectorDecisionResponse, type ConnectorGrantView, type CreatedConnectorClientResponse,
} from '@poii/contracts';
import { createPoiiServer } from '@poii/mcp-tools';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { v7 } from 'uuid';
import { BetterAuthIdentity } from '../../adapters/better-auth.identity.js';
import { OwnerTokenIdentity } from '../../adapters/owner-token.identity.js';
import { parseId } from '../../common/params.js';
import { Ctx, headerValue, type PoiiRequest, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { DB, IDENTITY_PORT } from '../../common/tokens.js';
import { parse } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import type { IdentityPort } from '../../ports/identity.js';
import { ExportsService } from '../exports/exports.service.js';
import { RecordsService } from '../records/records.service.js';
import { SearchService } from '../search/search.service.js';
import { SourcesService } from '../sources/sources.service.js';
import { ViewsService } from '../views/views.service.js';
import { CaptureService } from './capture.service.js';
import { connectorReads, type ReadServices } from './connector-reads.js';
import { connectorWrites, type WriteServices } from './connector-writes.js';
import { ConnectorService, ConnectorUnauthorized } from './connector.service.js';

@Controller('v1/connector')
export class ConnectorController {
  constructor(@Inject(ConnectorService) private readonly connector: ConnectorService) {}

  /** What the consent page shows for a signed authorisation request. Any signed-in person. */
  @Get('authorization')
  authorization(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<ConnectorAuthorizationView> {
    return this.connector.authorizationView(ctx, parse(ConnectorAuthorizationQuery, query).oauthQuery);
  }

  /** Allow (manage_connectors) or deny. Answers where the browser goes next. */
  @Post('authorization')
  @HttpCode(200)
  decide(@Ctx() ctx: RequestContext, @Body() body: unknown, @Headers('cookie') cookie?: string): Promise<ConnectorDecisionResponse> {
    return this.connector.decide(ctx, parse(ConnectorDecisionRequest, body), cookie);
  }

  @Get('clients')
  clients(@Ctx() ctx: RequestContext): Promise<ConnectorClientView[]> {
    return this.connector.listClients(ctx);
  }

  @Post('clients')
  createClient(@Ctx() ctx: RequestContext, @Body() body: unknown, @Headers('cookie') cookie?: string): Promise<CreatedConnectorClientResponse> {
    return this.connector.createClient(ctx, parse(CreateConnectorClientRequest, body), cookie);
  }

  /** Disables the client and revokes every connection it has. */
  @Delete('clients/:clientId')
  @HttpCode(204)
  async disableClient(@Ctx() ctx: RequestContext, @Param('clientId') clientId: string): Promise<void> {
    await this.connector.disableClient(ctx, clientId);
  }

  @Get('grants')
  grants(@Ctx() ctx: RequestContext): Promise<ConnectorGrantView[]> {
    return this.connector.listGrants(ctx);
  }

  /** Revokes one connection; its tokens stop working on their next request. */
  @Delete('grants/:id')
  @HttpCode(204)
  async revokeGrant(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    await this.connector.revokeGrant(ctx, parseId(id));
  }
}

/** The POII scopes of the MCP endpoint, as a client asks for them when its 401 says so (RFC 6750 §3, MCP authorisation). */
export const CONNECTOR_SCOPES = ['read', 'propose'] as const;

/** The protected resource metadata (RFC 9728) of the MCP endpoint. */
export function protectedResourceMetadata(resource: string, issuer: string) {
  return {
    resource,
    authorization_servers: [issuer],
    // What the tools need: `read` for the six read tools, `propose` for poii_save_source and poii_propose_candidate.
    // offline_access is the client's to add (the MCP authorisation spec: not listed here).
    scopes_supported: [...CONNECTOR_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'POII',
  };
}

/** Where a client finds the resource metadata: the RFC 9728 address with the resource's path inserted. */
export const resourceMetadataUrl = (resource: string) => {
  const url = new URL(resource);
  return `${url.origin}/.well-known/oauth-protected-resource${url.pathname}`;
};

/** The authorisation server metadata POII publishes: what it actually offers, curated from Better Auth's. */
const AS_METADATA_FIELDS = [
  'issuer', 'authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint', 'scopes_supported',
  'response_types_supported', 'response_modes_supported', 'grant_types_supported', 'token_endpoint_auth_methods_supported',
  'code_challenge_methods_supported', 'authorization_response_iss_parameter_supported',
] as const;

@Controller('.well-known')
export class ConnectorWellKnownController {
  constructor(
    @Inject(ConnectorService) private readonly connector: ConnectorService,
    @Inject(IDENTITY_PORT) private readonly identity: IdentityPort,
  ) {}

  @Get('oauth-protected-resource/v1/mcp')
  resource() {
    return protectedResourceMetadata(this.connector.connector.resource, this.connector.connector.issuer);
  }

  /** The root form, for clients that look there first. One resource, so the same document. */
  @Get('oauth-protected-resource')
  resourceAtRoot() {
    return this.resource();
  }

  /** RFC 8414 with the issuer's path (/v1/auth) inserted, as MCP clients look for it. */
  @Get('oauth-authorization-server/v1/auth')
  async authorizationServer(): Promise<Record<string, unknown>> {
    const inner = this.identity instanceof OwnerTokenIdentity ? this.identity.inner : this.identity;
    if (!(inner instanceof BetterAuthIdentity)) throw new Error('The connector needs the local-signin identity adapter');
    const all = await inner.auth.api.getOAuthServerConfig() as unknown as Record<string, unknown>;
    const curated: Record<string, unknown> = {};
    for (const field of AS_METADATA_FIELDS) if (all[field] !== undefined) curated[field] = all[field];
    curated.revocation_endpoint_auth_methods_supported = ['none', 'client_secret_basic', 'client_secret_post'];
    return curated;
  }
}

/**
 * The MCP endpoint (streamable HTTP, stateless: one JSON response per POST, no session, no server-sent stream). Every
 * request needs a connector access token; then the tools of @poii/mcp-tools answer for the connection's assistant actor,
 * always as an AI context: the six read tools (scope read) and the two propose tools (scope propose). While saving chats
 * is on (POII_CAPTURE_ENABLED, ADR-0026 §4) also poii_save_chat (scope propose, and saving switched on for the
 * connection). Each tool call is audited (tool, outcome and the ids it created or found, never its arguments or text).
 */
@Controller('v1/mcp')
export class ConnectorMcpController {
  private readonly reads: ReadServices;
  private readonly writes: WriteServices;

  constructor(
    @Inject(ConnectorService) private readonly connector: ConnectorService,
    @Inject(DB) db: Db,
    @Inject(ViewsService) views: ViewsService,
    @Inject(SearchService) search: SearchService,
    @Inject(RecordsService) records: RecordsService,
    @Inject(SourcesService) sources: SourcesService,
    @Inject(ExportsService) exports: ExportsService,
    // ADR-0026: registered only while saving chats is on (app.module.ts).
    @Optional() @Inject(CaptureService) capture?: CaptureService,
  ) {
    this.reads = { views, search, records, sources, exports };
    this.writes = { db, sources, records, capture: capture ?? null };
  }

  @All()
  async handle(@Req() req: PoiiRequest, @Res() res: PoiiResponse): Promise<void> {
    const requestId = req.requestId ?? v7();
    const { resource } = this.connector.connector;
    let call;
    try {
      call = await this.connector.resolve(headerValue(req, 'authorization'), requestId);
    } catch (error) {
      if (!(error instanceof ConnectorUnauthorized)) throw error;
      // RFC 6750 §3 and RFC 9728 §5.1: where to find the resource metadata, and the scope to ask for.
      const params = [`resource_metadata="${resourceMetadataUrl(resource)}"`, `scope="${CONNECTOR_SCOPES.join(' ')}"`];
      if (error.error) params.push(`error="${error.error}"`, `error_description="${error.description}"`);
      res.setHeader('www-authenticate', `Bearer ${params.join(', ')}`);
      res.status(401).json({ error: error.error ?? 'unauthenticated', message: error.description, requestId });
      return;
    }
    const wait = this.connector.rateLimit(call.grantId);
    if (wait !== null) {
      res.setHeader('retry-after', String(wait));
      res.status(429).json({ error: 'rate_limited', message: 'Too many requests from this connection; try again shortly', requestId, details: { retryAfterSeconds: wait } });
      return;
    }
    if (req.method.toUpperCase() !== 'POST') {
      // Stateless: no server-sent event stream to open (GET) and no session to end (DELETE).
      res.setHeader('allow', 'POST');
      res.status(405).json({ error: 'method_not_allowed', message: 'The POII MCP endpoint takes POST only', requestId });
      return;
    }
    const server = createPoiiServer({ get: connectorReads(this.reads, call.ctx), post: connectorWrites(this.writes, call.ctx, call.grantId) }, {
      observe: event => this.connector.recordToolCall(call, event),
      saveChat: this.writes.capture != null,
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const raw = res as unknown as ServerResponse;
    raw.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req as unknown as IncomingMessage, raw, req.body);
  }
}
