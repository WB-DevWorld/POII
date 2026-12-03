// Integration tests of the connector (ADR-0015 §13, step 8 first slice) through real HTTP: off by default (every new
// route 404), the discovery documents, the authorisation code flow with PKCE through the consent page's two calls, the
// MCP endpoint driven by the MCP SDK's own client over streamable HTTP, never-send withheld, the audit rows, revocation
// on the next request, who may connect, the rate limit, and the 401 that points at the resource metadata. Each suite
// uses its own freshly created and migrated database, dropped afterwards. Nothing is mocked; no real assistant (claude.ai,
// ChatGPT) is involved: the test plays the client itself.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { NestFactory } from '@nestjs/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  AcceptInvitationResponse, ConnectorAuthorizationView, ConnectorClientView, ConnectorDecisionResponse, ConnectorGrantView,
  CreatedConnectorClientResponse, CreatedInvitationResponse, MeResponse,
} from '@poii/contracts';
import { TOOL_NAMES } from '@poii/mcp-tools';
import { and, eq, sql } from 'drizzle-orm';
import { configureHttpApp, createApp } from '../src/app.module.js';
import { requireCapability } from '../src/authorization/authorization.js';
import { AppError } from '../src/common/errors.js';
import { config } from '../src/config.js';
import { createDb } from '../src/db/client.js';
import { actor, auditEvent, authOauthAccessToken, authOauthRefreshToken, connectorGrant } from '../src/db/schema/index.js';
import { connectorReads } from '../src/modules/connector/connector-reads.js';
import { ConnectorService } from '../src/modules/connector/connector.service.js';
import { OWNER_PASSWORD, TEST_SESSION_SECRET, WEB_ORIGIN, session, startSigninApi, testAddress, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, skipIntegration, type TestApi } from './helpers.js';

/** Appears only in the never-send source. */
const SECRET = 'Thistledownquarry';
const MEMBER_PASSWORD = 'a long member password';
const REDIRECT_URI = 'http://127.0.0.1:9/callback';
const RATE_LIMIT = 25;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

/**
 * An API under local-signin with the connector on. The issuer and resource derive from POII_API_BASE_URL, so the port is
 * chosen first and the API listens exactly there.
 */
async function startConnectorApi(databaseUrl: string, env: Record<string, string> = {}): Promise<TestApi> {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const storageDir = mkdtempSync(join(tmpdir(), 'poii-test-storage-'));
  const settings = config({
    DATABASE_URL: databaseUrl, GIT_SHA: 'test', PORT: String(port), POII_STORAGE_LOCAL_DIR: storageDir, WEB_BASE_URL: WEB_ORIGIN,
    POII_IDENTITY_ADAPTER: 'local-signin', POII_OWNER_BOOTSTRAP_PASSWORD: OWNER_PASSWORD, POII_SESSION_SECRET: TEST_SESSION_SECRET,
    POII_TRUST_PROXY: 'true', POII_API_BASE_URL: base, POII_CONNECTOR_ENABLED: 'true', ...env,
  });
  const db = createDb(databaseUrl, 4);
  const { module, ports } = createApp(settings, db);
  const app = await NestFactory.create(module, { logger: false, bodyParser: false });
  configureHttpApp(app, ports);
  await app.listen(port, '127.0.0.1');
  return {
    base, app, db, settings, ports, storageDir,
    close: async () => {
      await app.close();
      await db.close();
      rmSync(storageDir, { recursive: true, force: true });
    },
  };
}

const b64url = (data: Buffer) => data.toString('base64url');
function pkce() {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

/**
 * A second listener for the test API on a local socket (a named pipe on Windows), and a fetch that goes through it. Some
 * workstation network filters rewrite loopback HTTP responses for paths containing "/mcp" (a chunked transfer-encoding
 * header over a body that is not chunked), which no HTTP client can read; a local socket is left alone. Same Express app,
 * same handlers. The fetch never follows a redirect and sends no browser headers (no Sec-Fetch-Mode), as an assistant's
 * server, or a browser navigating, would; each request comes from its own test address (POII_TRUST_PROXY is on).
 */
async function socketTransport(api: TestApi): Promise<{ fetch: typeof fetch; close: () => Promise<void> }> {
  const name = `poii-test-${randomBytes(6).toString('hex')}`;
  const path = process.platform === 'win32' ? join('\\\\?\\pipe', name) : join(tmpdir(), `${name}.sock`);
  const server = createHttpServer(api.app.getHttpAdapter().getInstance());
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve));
  const viaSocket = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init.headers);
    headers.set('host', url.host);
    if (!headers.has('x-forwarded-for')) headers.set('x-forwarded-for', testAddress());
    const body = init.body === undefined || init.body === null ? undefined : String(init.body);
    if (body !== undefined) headers.set('content-length', String(Buffer.byteLength(body)));
    return new Promise<Response>((resolve, reject) => {
      const req = httpRequest({ socketPath: path, agent: false, method: init.method ?? 'GET', path: `${url.pathname}${url.search}`, headers: Object.fromEntries(headers) }, res => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const out = new Headers();
          for (const [key, value] of Object.entries(res.headers)) for (const one of [value ?? []].flat()) out.append(key, one);
          const status = res.statusCode ?? 500;
          resolve(new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), { status, headers: out }));
        });
      });
      req.on('error', reject);
      init.signal?.addEventListener('abort', () => req.destroy(new Error('aborted')));
      req.end(body);
    });
  }) as typeof fetch;
  return {
    fetch: viaSocket,
    close: () => new Promise<void>(resolve => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

/** A raw request without a browser's cookie or the web app's headers, as an assistant's servers send it. */
const rawVia = (fetchImpl: typeof fetch) => async (url: string, init: RequestInit = {}) => {
  const response = await fetchImpl(url, { redirect: 'manual', ...init });
  const text = await response.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, headers: response.headers, body };
};
type Raw = ReturnType<typeof rawVia>;

const form = (fields: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
  body: new URLSearchParams(fields).toString(),
});

describe('connector, switched off (the default)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let socket: Awaited<ReturnType<typeof socketTransport>>;
  let raw: Raw;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
    socket = await socketTransport(api);
    raw = rawVia(socket.fetch);
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
  });

  after(async () => {
    await socket?.close();
    await api?.close();
    await database?.drop();
  });

  test('every new route answers 404, and the owner is not offered manage_connectors', async () => {
    assert.equal(api.settings.connector, null);
    for (const path of [
      '/.well-known/oauth-protected-resource/v1/mcp', '/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server/v1/auth',
      '/v1/auth/.well-known/oauth-authorization-server', '/v1/auth/oauth2/authorize?response_type=code&client_id=x',
    ]) {
      assert.equal((await raw(`${api.base}${path}`)).status, 404, path);
    }
    for (const path of ['/v1/auth/oauth2/token', '/v1/auth/oauth2/register', '/v1/auth/oauth2/revoke', '/v1/auth/oauth2/consent']) {
      assert.equal((await raw(`${api.base}${path}`, form({ grant_type: 'authorization_code' }))).status, 404, path);
    }
    const mcp = await raw(`${api.base}/v1/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(mcp.status, 404);
    assert.equal(mcp.headers.get('www-authenticate'), null);
    for (const path of ['/v1/connector/clients', '/v1/connector/grants', '/v1/connector/authorization?oauthQuery=x']) {
      assert.equal((await owner.get(path)).status, 404, path);
    }
    assert.equal((await owner.post('/v1/connector/clients', { name: 'x', redirectUris: [REDIRECT_URI] })).status, 404);
    const me = MeResponse.parse((await owner.get('/v1/me')).body);
    assert.ok(!me.allowed?.includes('manage_connectors'));
    assert.ok(me.allowed?.includes('share'), 'the rest is unchanged');
  });

  test('the settings refuse the connector without local-signin, or without an https (or loopback) API origin', () => {
    const base = { DATABASE_URL: 'postgres://x@localhost/x', POII_CONNECTOR_ENABLED: 'true' };
    assert.throws(() => config(base), /local-signin/);
    const signin = { ...base, POII_IDENTITY_ADAPTER: 'local-signin', POII_SESSION_SECRET: TEST_SESSION_SECRET };
    assert.throws(() => config({ ...signin, POII_API_BASE_URL: 'http://poii-api-internal:3001' }), /https origin/);
    const on = config({ ...signin, POII_API_BASE_URL: 'https://mcp.example.test' }).connector;
    assert.deepEqual(on && { issuer: on.issuer, resource: on.resource, at: on.accessTokenSeconds, open: on.openRegistration, rate: on.ratePerMinute }, {
      issuer: 'https://mcp.example.test/v1/auth', resource: 'https://mcp.example.test/v1/mcp', at: 900, open: false, rate: 60,
    });
    assert.equal(config(signin).connector === null, false, 'loopback http is fine for local runs');
    assert.equal(config({ ...signin, POII_CONNECTOR_ENABLED: 'false' }).connector, null);
  });
});

describe('connector, switched on (integration)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let socket: Awaited<ReturnType<typeof socketTransport>>;
  let raw: Raw;
  let resource = '';
  let issuer = '';
  let clientId = '';
  const fx = {} as { allowedId: string; allowedRev: string; neverId: string; neverRev: string; allowedRecordId: string; neverRecordId: string; aiPackId: string };

  before(async () => {
    database = await createFreshDatabase();
    api = await startConnectorApi(database.url, { POII_CONNECTOR_RATE_LIMIT_PER_MINUTE: String(RATE_LIMIT) });
    socket = await socketTransport(api);
    raw = rawVia(socket.fetch);
    resource = `${api.base}/v1/mcp`;
    issuer = `${api.base}/v1/auth`;
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);

    // Fixture: one allowed and one never-send source, a confirmed decision on each, a context pack for an AI.
    const tag = randomUUID().slice(0, 8);
    const allowedText = `Connector fixture ${tag}\nThe release train leaves every Tuesday.\n`;
    const neverText = `Private ${tag}\nThe ${SECRET} negotiation stays internal.\n`;
    const a = await owner.post('/v1/sources', { title: `Allowed ${tag}`, kind: 'paste', content: allowedText });
    const n = await owner.post('/v1/sources', { title: `Private ${tag}`, kind: 'paste', content: neverText, aiAllowed: false });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.equal(n.status, 201, JSON.stringify(n.body));
    Object.assign(fx, { allowedId: a.body.id, allowedRev: a.body.currentRevision.id, neverId: n.body.id, neverRev: n.body.currentRevision.id });
    const decide = async (sourceId: string, text: string, needle: string, title: string) => {
      const start = text.indexOf(needle);
      const r = await owner.post('/v1/records', {
        kind: 'decision', title, body: `${title}.`, statementMode: 'quoted', statedRole: 'owner',
        evidence: [{ sourceId, startChar: start, endChar: start + needle.length }],
      });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal((await owner.post(`/v1/records/${r.body.id}/confirm`, {})).status, 200);
      return r.body.id as string;
    };
    fx.allowedRecordId = await decide(fx.allowedId, allowedText, 'The release train leaves every Tuesday.', 'Weekly release train');
    fx.neverRecordId = await decide(fx.neverId, neverText, `The ${SECRET} negotiation stays internal.`, 'Negotiation handling');
    fx.aiPackId = (await owner.post('/v1/exports/context-pack', { destination: 'ai' })).body.exportRunId;
  });

  after(async () => {
    await socket?.close();
    await api?.close();
    await database?.drop();
  });

  /** Starts an authorisation request as an assistant would; answers the web page's query string (the signed request). */
  async function authorize(id: string, params: Record<string, string> = {}): Promise<{ oauthQuery: string; verifier: string; state: string }> {
    const { verifier, challenge } = pkce();
    const state = b64url(randomBytes(12));
    const query = new URLSearchParams({
      response_type: 'code', client_id: id, redirect_uri: REDIRECT_URI, scope: 'read offline_access', state,
      code_challenge: challenge, code_challenge_method: 'S256', resource, ...params,
    });
    const reply = await raw(`${issuer}/oauth2/authorize?${query}`);
    assert.equal(reply.status, 302, JSON.stringify(reply.body));
    const location = new URL(reply.headers.get('location')!);
    assert.equal(`${location.origin}${location.pathname}`, `${WEB_ORIGIN}/connector/authorize`, 'sign-in and consent happen on the web app');
    return { oauthQuery: location.search.slice(1), verifier, state };
  }

  async function exchange(code: string, verifier: string | undefined, id = clientId) {
    return raw(`${issuer}/oauth2/token`, form({
      grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, client_id: id, resource,
      ...(verifier ? { code_verifier: verifier } : {}),
    }));
  }

  /** The whole flow for the signed-in owner: authorize, allow on the consent page, exchange the code. */
  async function connect(id = clientId) {
    const { oauthQuery, verifier, state } = await authorize(id);
    const decision = await owner.post('/v1/connector/authorization', { oauthQuery, decision: 'allow' });
    assert.equal(decision.status, 200, JSON.stringify(decision.body));
    const back = new URL(ConnectorDecisionResponse.parse(decision.body).redirectTo);
    assert.equal(back.searchParams.get('state'), state);
    assert.equal(back.searchParams.get('iss'), issuer, 'RFC 9207: the issuer comes back with the code');
    const tokens = await exchange(back.searchParams.get('code')!, verifier, id);
    assert.equal(tokens.status, 200, JSON.stringify(tokens.body));
    return tokens.body as { access_token: string; refresh_token?: string; token_type: string; expires_in: number; scope: string };
  }

  async function mcpClient(token: string) {
    const client = new Client({ name: 'poii-connector-test', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(resource), { fetch: socket.fetch, requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    return client;
  }

  async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
    const r = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: Array<{ type: string; text: string }> };
    return { isError: r.isError === true, text: r.content[0]!.text, json: JSON.parse(r.content[0]!.text) };
  }

  const mcpPost = (token: string | undefined, method = 'POST') => raw(resource, {
    method,
    headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
      ...(token !== undefined ? { authorization: `Bearer ${token}` } : {}),
    },
    body: method === 'POST' ? JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) : undefined,
  });

  test('discovery: protected resource metadata (RFC 9728) and authorisation server metadata (RFC 8414)', async () => {
    for (const path of ['/.well-known/oauth-protected-resource/v1/mcp', '/.well-known/oauth-protected-resource']) {
      const prm = await raw(`${api.base}${path}`);
      assert.equal(prm.status, 200, path);
      assert.deepEqual(prm.body, {
        resource, authorization_servers: [issuer], scopes_supported: ['read'], bearer_methods_supported: ['header'], resource_name: 'POII',
      });
    }
    const as = await raw(`${api.base}/.well-known/oauth-authorization-server/v1/auth`);
    assert.equal(as.status, 200);
    assert.equal(as.body.issuer, issuer);
    assert.equal(as.body.authorization_endpoint, `${issuer}/oauth2/authorize`);
    assert.equal(as.body.token_endpoint, `${issuer}/oauth2/token`);
    assert.equal(as.body.revocation_endpoint, `${issuer}/oauth2/revoke`);
    assert.deepEqual(as.body.code_challenge_methods_supported, ['S256']);
    assert.deepEqual(as.body.grant_types_supported, ['authorization_code', 'refresh_token']);
    assert.deepEqual(as.body.response_types_supported, ['code']);
    assert.deepEqual(as.body.token_endpoint_auth_methods_supported, ['none', 'client_secret_basic', 'client_secret_post']);
    assert.deepEqual([...as.body.scopes_supported].sort(), ['offline_access', 'propose', 'read']);
    assert.equal(as.body.authorization_response_iss_parameter_supported, true);
    for (const absent of ['registration_endpoint', 'introspection_endpoint', 'jwks_uri', 'userinfo_endpoint', 'dpop_signing_alg_values_supported']) {
      assert.equal(as.body[absent], undefined, `${absent} is not offered`);
    }
    assert.equal((await raw(`${issuer}/.well-known/oauth-authorization-server`)).status, 404, 'one curated copy only');
    const register = await raw(`${issuer}/oauth2/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: 'none' }),
    });
    assert.equal(register.status, 404, 'no open registration unless POII_CONNECTOR_OPEN_REGISTRATION=true');
    assert.equal((await raw(`${api.base}/.well-known/openid-configuration/v1/auth`)).status, 404, 'not an OpenID provider');
  });

  test('the MCP endpoint answers 401 with WWW-Authenticate pointing at the resource metadata', async () => {
    const pointer = `resource_metadata="${api.base}/.well-known/oauth-protected-resource/v1/mcp"`;
    const none = await mcpPost(undefined);
    assert.equal(none.status, 401);
    assert.equal(none.headers.get('www-authenticate'), `Bearer ${pointer}, scope="read"`);
    assert.equal(none.body.error, 'unauthenticated');
    assert.equal((await mcpPost(undefined, 'GET')).status, 401);
    for (const bad of ['nonsense', `poii_mcp_at_${'A'.repeat(43)}`, `poii_${b64url(randomBytes(32))}`]) {
      const reply = await mcpPost(bad);
      assert.equal(reply.status, 401, bad);
      assert.match(reply.headers.get('www-authenticate')!, new RegExp(`^Bearer ${pointer.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}, scope="read", error="invalid_token", error_description="[^"]+"$`));
      assert.equal(reply.body.error, 'invalid_token');
    }
  });

  test('the owner registers a client; a viewer may not; the list never shows a secret', async () => {
    const created = await owner.post('/v1/connector/clients', { name: 'Test Claude', redirectUris: [REDIRECT_URI] });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const parsed = CreatedConnectorClientResponse.parse(created.body);
    assert.equal(parsed.clientSecret, null, 'a public client has no secret');
    assert.equal(parsed.client.confidential, false);
    assert.equal(parsed.client.registeredBy, 'owner');
    clientId = parsed.client.clientId;
    const confidential = CreatedConnectorClientResponse.parse((await owner.post('/v1/connector/clients', {
      name: 'Server client', redirectUris: ['https://assistant.example.test/callback'], confidential: true,
    })).body);
    assert.match(confidential.clientSecret ?? '', /^poii_mcp_cs_/);
    const list = (await owner.get('/v1/connector/clients')).body as unknown[];
    assert.deepEqual(list.map(c => ConnectorClientView.parse(c).name).sort(), ['Server client', 'Test Claude']);
    assert.ok(!JSON.stringify(list).includes(confidential.clientSecret!));
    const mixed = await owner.post('/v1/connector/clients', { name: 'x', redirectUris: ['https://a.example.test/cb', REDIRECT_URI] });
    assert.equal(mixed.status, 400);
    assert.equal(mixed.body.error, 'invalid_redirect_uri');
    const viewer = await join('viewer');
    assert.equal((await viewer.post('/v1/connector/clients', { name: 'x', redirectUris: [REDIRECT_URI] })).body.error, 'role_not_allowed');
    assert.equal((await viewer.get('/v1/connector/clients')).status, 403);
  });

  test('the authorisation code flow needs PKCE: without it, or with a wrong verifier, nothing is issued', async () => {
    const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT_URI, scope: 'read', state: 's1', resource });
    const noPkce = await raw(`${issuer}/oauth2/authorize?${query}`);
    assert.equal(noPkce.status, 302);
    const location = new URL(noPkce.headers.get('location')!);
    assert.equal(`${location.origin}${location.pathname}`, REDIRECT_URI);
    assert.equal(location.searchParams.get('error'), 'invalid_request');
    assert.equal(location.searchParams.get('code'), null);
    const plain = await raw(`${issuer}/oauth2/authorize?${new URLSearchParams({ ...Object.fromEntries(query), code_challenge: 'x'.repeat(43), code_challenge_method: 'plain' })}`);
    assert.equal(new URL(plain.headers.get('location')!).searchParams.get('error'), 'invalid_request', 'only S256');

    const { oauthQuery, verifier } = await authorize(clientId);
    const view = ConnectorAuthorizationView.parse((await owner.get(`/v1/connector/authorization?oauthQuery=${encodeURIComponent(oauthQuery)}`)).body);
    assert.deepEqual(view, {
      client: { clientId, name: 'Test Claude', redirectHost: '127.0.0.1:9' }, scopes: ['read'], staysConnected: true, canConnect: true, alreadyConnected: false,
    });
    const decision = ConnectorDecisionResponse.parse((await owner.post('/v1/connector/authorization', { oauthQuery, decision: 'allow' })).body);
    const code = new URL(decision.redirectTo).searchParams.get('code')!;
    const missing = await exchange(code, undefined);
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error, 'invalid_request');
    const wrong = await exchange(code, pkce().verifier);
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.error, 'invalid_grant');
    const right = await exchange(code, verifier);
    assert.equal(right.status, 200, 'the code survives refused attempts until its verifier comes');
    assert.equal((await exchange(code, verifier)).body.error, 'invalid_grant', 'a code is used once');
    const tampered = oauthQuery.replace('scope=read', 'scope=propose');
    const refused = await owner.post('/v1/connector/authorization', { oauthQuery: tampered, decision: 'allow' });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error, 'connector_request_invalid', 'a changed request no longer carries a valid signature');
  });

  test('a connection: short-lived opaque token with refresh, an assistant actor, only the six read tools, never-send withheld, every call audited', async () => {
    const tokens = await connect();
    assert.equal(tokens.token_type.toLowerCase(), 'bearer');
    assert.match(tokens.access_token, /^poii_mcp_at_[A-Za-z0-9_-]{43}$/);
    assert.match(tokens.refresh_token ?? '', /^poii_mcp_rt_/);
    assert.equal(tokens.expires_in, 900);
    assert.deepEqual(tokens.scope.split(' ').sort(), ['offline_access', 'read']);
    // Only digests are stored.
    const stored = await api.db.orm.select({ token: authOauthAccessToken.token }).from(authOauthAccessToken);
    assert.ok(stored.length > 0 && stored.every(r => !tokens.access_token.includes(r.token) && !r.token.includes('poii_mcp')));

    const grants = ((await owner.get('/v1/connector/grants')).body as unknown[]).map(g => ConnectorGrantView.parse(g));
    const grant = grants.find(g => g.state === 'active' && g.clientId === clientId)!;
    assert.equal(grant.assistantDisplayName, 'Test Claude, through the connector');
    assert.deepEqual(grant.scopes, ['read']);
    const assistant = (await api.db.orm.select().from(actor).where(eq(actor.id, grant.assistantActorId)))[0]!;
    assert.equal(assistant.kind, 'ai_assistant');
    assert.equal(assistant.authority, null);
    assert.equal(assistant.details.modelStatus, 'not_stated');
    assert.equal(assistant.details.model, null);

    const client = await mcpClient(tokens.access_token);
    try {
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map(t => t.name).sort(), [...TOOL_NAMES].sort());
      for (const tool of tools) assert.equal(tool.annotations?.readOnlyHint, true, tool.name);

      const decisions = await call(client, 'poii_current_decisions');
      assert.equal(decisions.isError, false);
      const items = decisions.json.items as Array<{ record: { id: string; contentWithheld?: boolean } }>;
      assert.ok(items.some(i => i.record.id === fx.allowedRecordId && !i.record.contentWithheld));
      assert.ok(items.some(i => i.record.id === fx.neverRecordId && i.record.contentWithheld === true));
      assert.ok(!decisions.text.includes(SECRET), 'never-send text is withheld through the connector');

      const span = await call(client, 'poii_source_span', { sourceId: fx.neverId, revisionId: fx.neverRev, startChar: 0, endChar: 10 });
      assert.equal(span.isError, true);
      assert.equal(span.json.error, 'ai_not_allowed');
      const record = await call(client, 'poii_record', { id: fx.neverRecordId });
      assert.equal(record.json.contentWithheld, true);
      assert.ok(!record.text.includes(SECRET));
      const search = await call(client, 'poii_search', { query: SECRET });
      assert.equal(search.isError, false);
      assert.ok(!search.text.includes(fx.neverId) && !search.text.includes(fx.neverRecordId) && !search.text.includes('stays internal'), 'never-send is not searched');
      const allowedSpan = await call(client, 'poii_source_span', { sourceId: fx.allowedId, revisionId: fx.allowedRev, startChar: 0, endChar: 9 });
      assert.equal(allowedSpan.json.text, 'Connector');
      const packs = await call(client, 'poii_context_packs');
      assert.ok((packs.json.items as Array<{ id: string }>).some(p => p.id === fx.aiPackId));
      const unknown = await client.callTool({ name: 'poii_confirm_record', arguments: { id: fx.allowedRecordId } }) as { isError?: boolean };
      assert.equal(unknown.isError, true, 'there is no tool that changes anything');
    } finally {
      await client.close();
    }

    // Every tool call is audited: the tool and its outcome, attributed to the assistant actor, never its arguments.
    const rows = await api.db.orm.select().from(auditEvent).where(and(eq(auditEvent.action, 'connector.tool_called'), eq(auditEvent.actorId, grant.assistantActorId)));
    assert.deepEqual(rows.map(r => r.details.tool).sort(), [
      'poii_context_packs', 'poii_current_decisions', 'poii_record', 'poii_search', 'poii_source_span', 'poii_source_span',
    ]);
    for (const row of rows) {
      assert.deepEqual(Object.keys(row.details).filter(k => !['tool', 'ok', 'error'].includes(k)), [], 'tool, outcome and error code only');
      assert.equal(row.targetId, grant.id);
    }
    assert.ok(rows.some(r => r.details.tool === 'poii_source_span' && r.details.ok === false && r.details.error === 'ai_not_allowed'));
    const everything = JSON.stringify(await api.db.orm.select({ details: auditEvent.details }).from(auditEvent));
    assert.ok(!everything.includes(SECRET), 'no source text or tool argument reaches the audit log');
    assert.ok(!everything.includes(tokens.access_token) && !everything.includes(tokens.refresh_token!));
    assert.ok((await api.db.orm.select().from(auditEvent).where(and(eq(auditEvent.action, 'connector.connected'), eq(auditEvent.targetId, grant.id)))).length === 1);

    // The refresh token gives a new access token that works.
    const refreshed = await raw(`${issuer}/oauth2/token`, form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token!, client_id: clientId, resource }));
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.equal((await mcpPost(refreshed.body.access_token)).status, 200);
    // Refresh tokens rotate (OAuth 2.1 for public clients): the new one differs and the old one is spent.
    assert.match(refreshed.body.refresh_token ?? '', /^poii_mcp_rt_/);
    assert.notEqual(refreshed.body.refresh_token, tokens.refresh_token);
    const replay = await raw(`${issuer}/oauth2/token`, form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token!, client_id: clientId, resource }));
    assert.equal(replay.status, 400);
    assert.equal(replay.body.error, 'invalid_grant');
  });

  test('a connector token never confirms or deletes: the REST API refuses it, and authorization.ts refuses its actor', async () => {
    const tokens = await connect();
    const asConnector = session(api.base, { bearer: tokens.access_token, csrf: false, origin: null });
    for (const [method, path] of [['POST', `/v1/records/${fx.allowedRecordId}/confirm`], ['DELETE', `/v1/records/${fx.allowedRecordId}`], ['GET', '/v1/me']] as const) {
      const reply = await asConnector.call(method, path, method === 'GET' ? undefined : {});
      assert.equal(reply.status, 401, `${method} ${path}`);
      assert.equal(reply.body.error, 'invalid_token');
    }
    const resolved = await api.app.get(ConnectorService).resolve(`Bearer ${tokens.access_token}`, 'test');
    for (const capability of ['confirm', 'delete', 'propose', 'manage_connectors', 'share', 'ai_execute'] as const) {
      assert.throws(() => requireCapability(resolved.ctx.actor, capability), (e: unknown) => e instanceof AppError && e.status === 403, capability);
    }
    // The in-process reads answer the six read paths only.
    const get = connectorReads({} as never, resolved.ctx);
    for (const path of [`/v1/records/${fx.allowedRecordId}/confirm`, '/v1/tokens', '/v1/people', '/v1/backup', '/v1/connector/grants']) {
      const r = await get(path);
      assert.equal(r.ok, false, path);
      assert.equal(r.ok === false && r.error, 'not_found', path);
    }
  });

  test('revoking a connection stops its tokens on the next request, refresh included; connecting again makes a new one', async () => {
    const tokens = await connect();
    assert.equal((await mcpPost(tokens.access_token)).status, 200);
    const grant = ((await owner.get('/v1/connector/grants')).body as ConnectorGrantView[]).find(g => g.state === 'active' && g.clientId === clientId)!;
    assert.equal((await owner.del(`/v1/connector/grants/${grant.id}`)).status, 204);
    const after = await mcpPost(tokens.access_token);
    assert.equal(after.status, 401);
    assert.equal(after.body.error, 'invalid_token');
    const refresh = await raw(`${issuer}/oauth2/token`, form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token!, client_id: clientId, resource }));
    assert.equal(refresh.status, 400);
    assert.equal(refresh.body.error, 'invalid_grant');
    const revoked = (await api.db.orm.select().from(connectorGrant).where(eq(connectorGrant.id, grant.id)))[0]!;
    assert.ok(revoked.revokedAt);
    assert.ok((await api.db.orm.select().from(actor).where(eq(actor.id, grant.assistantActorId)))[0]!.revokedAt, 'its assistant actor is revoked too');
    assert.equal((await api.db.orm.select().from(authOauthRefreshToken).where(eq(authOauthRefreshToken.clientId, clientId))).length, 0);

    const again = await connect();
    assert.equal((await mcpPost(again.access_token)).status, 200);
    const active = ((await owner.get('/v1/connector/grants')).body as ConnectorGrantView[]).filter(g => g.state === 'active' && g.clientId === clientId);
    assert.equal(active.length, 1);
    assert.notEqual(active[0]!.assistantActorId, grant.assistantActorId);
    assert.equal((await mcpPost(tokens.access_token)).status, 401, 'an old token does not come back with the new connection');
  });

  test('only a person who may connect can allow; anyone signed in can deny', async () => {
    const approver = await join('approver');
    const { oauthQuery } = await authorize(clientId);
    const view = ConnectorAuthorizationView.parse((await approver.get(`/v1/connector/authorization?oauthQuery=${encodeURIComponent(oauthQuery)}`)).body);
    assert.equal(view.canConnect, false);
    const allow = await approver.post('/v1/connector/authorization', { oauthQuery, decision: 'allow' });
    assert.equal(allow.status, 403);
    assert.equal(allow.body.error, 'role_not_allowed');
    const deny = await approver.post('/v1/connector/authorization', { oauthQuery, decision: 'deny' });
    assert.equal(deny.status, 200);
    const back = new URL(ConnectorDecisionResponse.parse(deny.body).redirectTo);
    assert.equal(back.searchParams.get('error'), 'access_denied');
    assert.equal(back.searchParams.get('code'), null);
    const anonymous = await raw(`${api.base}/v1/connector/authorization?oauthQuery=${encodeURIComponent(oauthQuery)}`);
    assert.equal(anonymous.status, 401);
    const stale = await owner.get(`/v1/connector/authorization?oauthQuery=${encodeURIComponent(`${oauthQuery}&x=1`)}`);
    assert.equal(stale.body.error, 'connector_request_invalid');
  });

  test('disabling a client ends its connections and refuses new ones', async () => {
    const other = CreatedConnectorClientResponse.parse((await owner.post('/v1/connector/clients', { name: 'Short lived', redirectUris: [REDIRECT_URI] })).body);
    const tokens = await connect(other.client.clientId);
    assert.equal((await mcpPost(tokens.access_token)).status, 200);
    assert.equal((await owner.del(`/v1/connector/clients/${encodeURIComponent(other.client.clientId)}`)).status, 204);
    assert.equal((await mcpPost(tokens.access_token)).status, 401);
    const query = new URLSearchParams({
      response_type: 'code', client_id: other.client.clientId, redirect_uri: REDIRECT_URI, scope: 'read', state: 's',
      code_challenge: pkce().challenge, code_challenge_method: 'S256', resource,
    });
    const reply = await raw(`${issuer}/oauth2/authorize?${query}`);
    assert.notEqual(reply.status, 200);
    assert.doesNotMatch(reply.headers.get('location') ?? '', /[?&]code=/);
    const grants = (await owner.get('/v1/connector/grants')).body as ConnectorGrantView[];
    assert.ok(grants.filter(g => g.clientId === other.client.clientId).every(g => g.state === 'revoked'));
  });

  test('the person who connected must still hold manage_connectors: a connection of a removed member stops', async () => {
    // Simulated at the database level: the owner's membership cannot be removed through the API (exactly one owner).
    const tokens = await connect();
    assert.equal((await mcpPost(tokens.access_token)).status, 200);
    const me = MeResponse.parse((await owner.get('/v1/me')).body);
    await api.db.orm.execute(sql`UPDATE workspace_member SET removed_at = now() WHERE actor_id = ${me.actor.id}`);
    try {
      assert.equal((await mcpPost(tokens.access_token)).status, 401);
    } finally {
      await api.db.orm.execute(sql`UPDATE workspace_member SET removed_at = NULL WHERE actor_id = ${me.actor.id}`);
    }
    assert.equal((await mcpPost(tokens.access_token)).status, 200);
  });

  test('each connection is rate-limited on its own; GET and DELETE are refused once authenticated', async () => {
    const tokens = await connect();
    for (const method of ['GET', 'DELETE']) {
      const reply = await mcpPost(tokens.access_token, method);
      assert.equal(reply.status, 405, method);
      assert.equal(reply.headers.get('allow'), 'POST');
    }
    let limited: Awaited<ReturnType<typeof mcpPost>> | undefined;
    for (let i = 0; i < RATE_LIMIT + 2 && !limited; i++) {
      const reply = await mcpPost(tokens.access_token);
      if (reply.status === 429) limited = reply;
      else assert.equal(reply.status, 200);
    }
    assert.ok(limited, 'the limit is reached');
    assert.equal(limited.body.error, 'rate_limited');
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    const other = CreatedConnectorClientResponse.parse((await owner.post('/v1/connector/clients', { name: 'Another', redirectUris: [REDIRECT_URI] })).body);
    assert.equal((await mcpPost((await connect(other.client.clientId)).access_token)).status, 200, 'another connection has its own window');
  });

  let joined = 0;
  async function join(role: 'approver' | 'viewer'): Promise<Browserish> {
    const created = CreatedInvitationResponse.parse((await owner.post('/v1/people/invitations', { role })).body);
    const browser = session(api.base);
    const n = ++joined;
    const reply = await browser.post(`/v1/invitations/${created.path.slice('/invitations/'.length)}/accept`, {
      login: `${role}${n}_${Date.now() % 100000}`, password: MEMBER_PASSWORD, displayName: `${role} ${n}`,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    AcceptInvitationResponse.parse(reply.body);
    return browser;
  }
});
