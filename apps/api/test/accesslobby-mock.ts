// MOCKED: a local stand-in for AccessLobby, used only by the AccessLobby OIDC tests. It is not AccessLobby and
// proves nothing about the real service; it implements just enough of the consumer contract v0.1 to exercise
// POII's relying party: OIDC discovery, a JWKS with a freshly generated RSA key, the authorization endpoint
// (code + PKCE S256, state, nonce, exact redirect URI), the token endpoint (verifies the PKCE verifier), an
// end-session endpoint, and `GET /v1/me` (verifies the access token, answers person.id). It also signs logout
// tokens for the back-channel logout tests. Everything lives in memory and listens on 127.0.0.1 only.
// ADR-0012 Amendment 1 adds AccessLobby's December peer contract: a peer-session receipt on `/v1/me` when asked
// (`x-accesslobby-session-receipt: 1`), `POST /v1/peer-sessions/status`, and `GET /v1/application-entry`.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, jwtVerify, SignJWT, type JWTPayload, type CryptoKey } from 'jose';

export const MOCK_API_AUDIENCE = 'accesslobby-api';
export const BACKCHANNEL_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

export interface MockLogin {
  sub: string;
  personId: string;
  /** Present in the ID token; POII must never use it. */
  email?: string;
  sid?: string;
  /** `/v1/me` answers 403 (suspended) for this person. */
  suspended?: boolean;
  /** `/v1/application-entry` answers 403 application_entry_denied for this person. */
  entryDenied?: boolean;
  /** The ID token's `email_verified` (default true); `null` leaves the claim out. */
  emailVerified?: boolean | null;
  /** The ID token's `auth_time` offset from now, in seconds (default 0: signed in just now); `null` leaves it out. */
  authTimeOffset?: number | null;
}

export interface MockReceipt {
  receipt: string;
  sub: string;
  /** Seconds since the epoch. */
  expiresAt: number;
  active: boolean;
}

interface PendingCode {
  login: MockLogin;
  clientId: string;
  redirectUri: string;
  challenge: string;
  nonce: string;
}

export interface MockAccessLobby {
  base: string;
  issuer: string;
  clientId: string;
  redirectUri: string;
  /** Whom the next authorization request signs in. */
  nextLogin: MockLogin | undefined;
  /** When true every connection is dropped (AccessLobby unreachable). */
  down: boolean;
  /** When true only `/v1/me` answers 503. */
  identityDown: boolean;
  /** Tamper with the next ID token's claims (e.g. a wrong nonce). */
  idTokenOverrides: Partial<JWTPayload> | undefined;
  /** Query parameters of the last authorization request. */
  lastAuthorize: URLSearchParams | undefined;
  /** ID tokens issued, newest last. */
  issuedIdTokens: string[];
  /** Receipts issued by `/v1/me`, newest last. Set `active: false` to end one (signed out elsewhere, disconnected). */
  receipts: MockReceipt[];
  /**
   * Subjects whose POII connection was ended at AccessLobby (Disconnect at /apps/connected, "Sign out other devices";
   * peer guide §15, rule 8): their receipts answer `401 invalid_peer_session` and `/v1/me` answers `401 session_ended`,
   * while the refresh grant still issues tokens.
   */
  disconnected: Set<string>;
  /** Replaces fields of the next issued `peerSession` (`null` issues none). */
  peerSessionOverrides: Record<string, unknown> | null | undefined;
  /** How `POST /v1/peer-sessions/status` answers: normally, 503, or never (the connection hangs). */
  statusMode: 'normal' | 'error' | 'hang';
  /** Number of status calls received. */
  statusCalls: number;
  /**
   * The access token's `aud`: the plain string `accesslobby-api` (default, AccessLobby's upcoming release) or a list
   * containing it (Keycloak's form until then). Anything else is a wrong audience.
   */
  accessTokenAudience: string | string[];
  /** Lifetime of issued access tokens, in seconds (default 300). */
  accessTokenSeconds: number;
  /** How the refresh grant answers: normally, 503, or never. */
  refreshMode: 'normal' | 'error' | 'hang' | 'invalid_grant';
  /** Refresh grants received, and the refresh tokens presented a second time (refused with invalid_grant). */
  refreshCalls: number;
  reusedRefreshTokens: number;
  /** Calls to `POST /v1/session/end` and `POST /v1/peer-sessions/end` that ended a sign-in. */
  sessionEnds: Array<{ via: 'access_token' | 'receipt'; sub: string }>;
  /** Follows a POII authorization URL like a browser that signs in at once; returns the callback parameters. */
  authorize(url: string): Promise<{ code: string; state: string; iss: string }>;
  /** A logout token signed with the mock's key (or another key), with claim overrides; `undefined` removes a claim. */
  logoutToken(claims: Record<string, unknown>, options?: { foreignKey?: boolean }): Promise<string>;
  close(): Promise<void>;
}

/** `email_verified` and `auth_time` of an ID token for this login. */
const claimsOf = (login: MockLogin, now: number) => ({
  ...(login.emailVerified === null ? {} : { email_verified: login.emailVerified ?? true }),
  ...(login.authTimeOffset === null ? {} : { auth_time: now + (login.authTimeOffset ?? 0) }),
});

const s256 = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export async function startMockAccessLobby(options: { clientId: string; redirectUri: string; clientSecret?: string }): Promise<MockAccessLobby> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const foreign = await generateKeyPair('RS256', { extractable: true });
  const kid = randomUUID();
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
  const codes = new Map<string, PendingCode>();
  /** The latest login per subject, for `/v1/me`. */
  const logins = new Map<string, MockLogin>();
  /** Refresh tokens: each works once (AccessLobby's "Revoke Refresh Token", reuse 0); a reuse ends the whole chain. */
  const refreshTokens = new Map<string, { login: MockLogin; used: boolean; chain: string }>();
  const deadChains = new Set<string>();
  let server: Server;

  const sign = (claims: JWTPayload, key: CryptoKey = privateKey, keyId = kid) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: keyId, typ: 'JWT' }).sign(key);

  const mock: MockAccessLobby = {
    base: '', issuer: '', clientId: options.clientId, redirectUri: options.redirectUri,
    nextLogin: undefined, down: false, identityDown: false, idTokenOverrides: undefined, lastAuthorize: undefined, issuedIdTokens: [],
    receipts: [], disconnected: new Set(), peerSessionOverrides: undefined, statusMode: 'normal', statusCalls: 0, accessTokenAudience: MOCK_API_AUDIENCE, accessTokenSeconds: 300,
    refreshMode: 'normal', refreshCalls: 0, reusedRefreshTokens: 0, sessionEnds: [],
    async authorize(url) {
      const response = await fetch(url, { redirect: 'manual' });
      if (response.status !== 302) throw new Error(`mock authorize answered ${response.status}: ${await response.text()}`);
      const location = new URL(response.headers.get('location')!);
      return { code: location.searchParams.get('code')!, state: location.searchParams.get('state')!, iss: location.searchParams.get('iss')! };
    },
    async logoutToken(claims, opts = {}) {
      const now = Math.floor(Date.now() / 1000);
      const payload: Record<string, unknown> = {
        iss: mock.issuer, aud: mock.clientId, iat: now, exp: now + 120, jti: randomUUID(),
        events: { [BACKCHANNEL_EVENT]: {} }, ...claims,
      };
      for (const [key, value] of Object.entries(payload)) if (value === undefined) delete payload[key];
      return opts.foreignKey ? sign(payload as JWTPayload, foreign.privateKey) : sign(payload as JWTPayload);
    },
    close: () => new Promise(resolve => server.close(() => resolve())),
  };

  server = createServer(async (req, res) => {
    if (mock.down) {
      req.socket.destroy();
      return;
    }
    try {
      const url = new URL(req.url ?? '/', mock.base);
      const realm = '/realms/mock';
      if (req.method === 'GET' && url.pathname === `${realm}/.well-known/openid-configuration`) {
        return json(res, 200, {
          issuer: mock.issuer,
          authorization_endpoint: `${mock.issuer}/protocol/openid-connect/auth`,
          token_endpoint: `${mock.issuer}/protocol/openid-connect/token`,
          jwks_uri: `${mock.issuer}/protocol/openid-connect/certs`,
          end_session_endpoint: `${mock.issuer}/protocol/openid-connect/logout`,
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          backchannel_logout_supported: true,
          backchannel_logout_session_supported: true,
        });
      }
      if (req.method === 'GET' && url.pathname === `${realm}/protocol/openid-connect/certs`) {
        return json(res, 200, { keys: [jwk] });
      }
      if (req.method === 'GET' && url.pathname === `${realm}/protocol/openid-connect/auth`) {
        const q = url.searchParams;
        mock.lastAuthorize = q;
        if (q.get('client_id') !== mock.clientId || q.get('redirect_uri') !== mock.redirectUri) return json(res, 400, { error: 'invalid_request' });
        if (q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge')) return json(res, 400, { error: 'invalid_request' });
        if (!q.get('state') || !q.get('nonce') || !(q.get('scope') ?? '').split(' ').includes('openid')) return json(res, 400, { error: 'invalid_request' });
        if (!mock.nextLogin) return json(res, 400, { error: 'no test login set' });
        const code = randomBytes(24).toString('base64url');
        logins.set(mock.nextLogin.sub, mock.nextLogin);
        codes.set(code, { login: mock.nextLogin, clientId: mock.clientId, redirectUri: q.get('redirect_uri')!, challenge: q.get('code_challenge')!, nonce: q.get('nonce')! });
        const target = new URL(mock.redirectUri);
        target.searchParams.set('code', code);
        target.searchParams.set('state', q.get('state')!);
        target.searchParams.set('iss', mock.issuer);
        res.writeHead(302, { location: target.toString() });
        return res.end();
      }
      if (req.method === 'POST' && url.pathname === `${realm}/protocol/openid-connect/token`) {
        const form = new URLSearchParams(await readBody(req));
        // Client authentication: client_secret_basic when the mock has a secret, else a public client (client_id only).
        const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '')?.[1];
        const [basicId, basicSecret] = basic ? Buffer.from(basic, 'base64').toString('utf8').split(':').map(decodeURIComponent) : [];
        const clientId = basicId ?? form.get('client_id');
        if (options.clientSecret && (basicId !== mock.clientId || basicSecret !== options.clientSecret)) return json(res, 401, { error: 'invalid_client' });
        if (clientId !== mock.clientId) return json(res, 401, { error: 'invalid_client' });
        const now = Math.floor(Date.now() / 1000);
        const issue = async (login: MockLogin, chain: string, nonce: string | undefined) => {
          const idToken = await sign({
            iss: mock.issuer, aud: mock.clientId, azp: mock.clientId, sub: login.sub, iat: now, exp: now + 300,
            ...(nonce ? { nonce } : {}), ...(login.sid ? { sid: login.sid } : {}), ...(login.email ? { email: login.email } : {}),
            ...claimsOf(login, now), ...(mock.idTokenOverrides ?? {}),
          });
          mock.idTokenOverrides = undefined;
          mock.issuedIdTokens.push(idToken);
          const accessToken = await sign({
            iss: mock.issuer, aud: mock.accessTokenAudience, azp: mock.clientId, sub: login.sub, iat: now, exp: now + mock.accessTokenSeconds,
            ...(login.sid ? { sid: login.sid } : {}),
          });
          const refreshToken = randomBytes(32).toString('base64url');
          refreshTokens.set(refreshToken, { login, used: false, chain });
          return { token_type: 'Bearer', id_token: idToken, access_token: accessToken, refresh_token: refreshToken, expires_in: mock.accessTokenSeconds, scope: 'openid' };
        };
        if (form.get('grant_type') === 'refresh_token') {
          mock.refreshCalls++;
          if (mock.refreshMode === 'hang') return;
          if (mock.refreshMode === 'error') return json(res, 503, { error: 'temporarily_unavailable' });
          if (mock.refreshMode === 'invalid_grant') return json(res, 400, { error: 'invalid_grant' });
          const found = refreshTokens.get(form.get('refresh_token') ?? '');
          if (!found || deadChains.has(found.chain)) return json(res, 400, { error: 'invalid_grant' });
          if (found.used) {
            mock.reusedRefreshTokens++;
            deadChains.add(found.chain);
            return json(res, 400, { error: 'invalid_grant', error_description: 'Maximum allowed refresh token reuse exceeded' });
          }
          found.used = true;
          return json(res, 200, await issue(found.login, found.chain, undefined));
        }
        const pending = codes.get(form.get('code') ?? '');
        codes.delete(form.get('code') ?? '');
        if (!pending || form.get('grant_type') !== 'authorization_code'
          || form.get('redirect_uri') !== pending.redirectUri || s256(form.get('code_verifier') ?? '') !== pending.challenge) {
          return json(res, 400, { error: 'invalid_grant' });
        }
        const { login } = pending;
        if (options.clientSecret) return json(res, 200, await issue(login, randomUUID(), pending.nonce));
        const idToken = await sign({
          iss: mock.issuer, aud: mock.clientId, azp: mock.clientId, sub: login.sub, nonce: pending.nonce, iat: now, exp: now + 300,
          ...(login.sid ? { sid: login.sid } : {}), ...(login.email ? { email: login.email } : {}),
          ...claimsOf(login, now), ...(mock.idTokenOverrides ?? {}),
        });
        mock.idTokenOverrides = undefined;
        mock.issuedIdTokens.push(idToken);
        const accessToken = await sign({
          iss: mock.issuer, aud: mock.accessTokenAudience, azp: mock.clientId, sub: login.sub, iat: now, exp: now + mock.accessTokenSeconds,
          ...(login.sid ? { sid: login.sid } : {}),
        });
        return json(res, 200, { token_type: 'Bearer', id_token: idToken, access_token: accessToken, expires_in: 300, scope: 'openid' });
      }
      if (req.method === 'POST' && url.pathname === '/v1/session/end') {
        const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
        try {
          const { payload } = await jwtVerify(token ?? '', publicKey, { issuer: mock.issuer, audience: MOCK_API_AUDIENCE });
          mock.sessionEnds.push({ via: 'access_token', sub: String(payload.sub) });
          for (const r of mock.receipts) if (r.sub === payload.sub) r.active = false;
          return json(res, 200, { contract: 'accesslobby.browser-session.v0.1', ended: true, requestId: randomUUID() });
        } catch {
          return json(res, 401, { error: 'unauthorized' });
        }
      }
      if (req.method === 'POST' && url.pathname === '/v1/peer-sessions/end') {
        const receipt = /^PeerSession (.+)$/.exec(req.headers.authorization ?? '')?.[1];
        const found = mock.receipts.find(r => r.receipt === receipt);
        if (!found || req.headers['x-accesslobby-client-id'] !== mock.clientId) return json(res, 401, { error: 'invalid_peer_session' });
        mock.sessionEnds.push({ via: 'receipt', sub: found.sub });
        for (const r of mock.receipts) if (r.sub === found.sub) r.active = false;
        return json(res, 200, { contract: 'accesslobby.peer-session.v0.1', active: false, ended: true, requestId: randomUUID() });
      }
      if (req.method === 'POST' && url.pathname === '/v1/peer-sessions/status') {
        mock.statusCalls++;
        if (mock.statusMode === 'hang') return; // never answers: the caller's timeout decides
        if (mock.statusMode === 'error') return json(res, 503, { error: 'unavailable' });
        const receipt = /^PeerSession (.+)$/.exec(req.headers.authorization ?? '')?.[1];
        const found = mock.receipts.find(r => r.receipt === receipt);
        if (!found || req.headers['x-accesslobby-client-id'] !== mock.clientId) return json(res, 401, { error: 'invalid_peer_session' });
        if (mock.disconnected.has(found.sub)) return json(res, 401, { error: 'invalid_peer_session' });
        const now = Math.floor(Date.now() / 1000);
        if (!found.active || found.expiresAt <= now) return json(res, 200, { contract: 'accesslobby.peer-session.v0.1', active: false, requestId: randomUUID() });
        return json(res, 200, {
          contract: 'accesslobby.peer-session.v0.1', active: true, expiresAt: found.expiresAt, checkAfterSeconds: 30, requestId: randomUUID(),
        });
      }
      if (req.method === 'GET' && (url.pathname === '/v1/me' || url.pathname === '/v1/application-entry')) {
        if (mock.identityDown) return json(res, 503, { error: 'unavailable' });
        const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
        if (!token) return json(res, 401, { error: 'unauthenticated' });
        let payload: JWTPayload;
        try {
          ({ payload } = await jwtVerify(token, publicKey, { issuer: mock.issuer, audience: MOCK_API_AUDIENCE }));
        } catch {
          return json(res, 401, { error: 'unauthenticated' });
        }
        const sub = String(payload.sub);
        const login = logins.get(sub);
        if (!login) return json(res, 401, { error: 'unauthenticated' });
        if (login.suspended) return json(res, 403, { error: 'identity_suspended' });
        if (url.pathname === '/v1/application-entry') {
          if (login.entryDenied) return json(res, 403, { error: 'application_entry_denied', requestId: randomUUID() });
          return json(res, 200, { contract: 'accesslobby.app-entry.v0.1', applicationId: randomUUID(), clientId: payload.azp, admitted: true, requestId: randomUUID() });
        }
        if (mock.disconnected.has(sub)) return json(res, 401, { error: 'session_ended', requestId: randomUUID() });
        const body: Record<string, unknown> = { contract: 'accesslobby.identity.v0.1', person: { id: login.personId, status: 'active' }, requestId: randomUUID() };
        if (req.headers['x-accesslobby-session-receipt'] === '1' && mock.peerSessionOverrides !== null) {
          // The real API admits the person first; without entry it answers 401 invalid_peer_session.
          if (login.entryDenied) return json(res, 401, { error: 'invalid_peer_session', requestId: randomUUID() });
          const now = Math.floor(Date.now() / 1000);
          const receipt = { receipt: randomBytes(32).toString('base64url'), sub, expiresAt: Math.min(now + 3600, Number(payload.exp)), active: true };
          mock.receipts.push(receipt);
          body.peerSession = {
            contract: 'accesslobby.peer-session.v0.1', receipt: receipt.receipt, expiresAt: receipt.expiresAt,
            checkAfterSeconds: 30, offlineGraceSeconds: 90, ...(mock.peerSessionOverrides ?? {}),
          };
        }
        mock.peerSessionOverrides = undefined;
        return json(res, 200, body);
      }
      return json(res, 404, { error: 'not_found' });
    } catch (error) {
      // The mock logs the failure for the test run; the response carries no error text or stack.
      console.error('[mock accesslobby]', error instanceof Error ? error.message : String(error));
      return json(res, 500, { error: 'mock_failure' });
    }
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  mock.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mock.issuer = `${mock.base}/realms/mock`;
  return mock;
}
