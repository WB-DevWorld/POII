// AccessLobby OIDC relying party (ADR-0004, ADR-0012), built to the AccessLobby consumer contract v0.1:
// discovery, the authorization URL (code + PKCE S256, state, nonce), the code exchange, ID-token, access-token
// and logout-token validation against the discovery JWKS, the end-session URL, and `GET /v1/me` for person.id.
// Better Auth builds the authorization URL and the token request (better-auth/oauth2); jose verifies the JWTs.
// The flow, linking and sessions live in the Better Auth plugin (accesslobby-oidc.auth-plugin.ts).
// ADR-0012 Amendment 1 adds the peer-session receipt (`accesslobby.peer-session.v0.1`: requested on `/v1/me`,
// checked with `POST /v1/peer-sessions/status`) and the application-entry check (`accesslobby.app-entry.v0.1`).
// Nothing here logs or returns a token.
import { authorizationCodeRequest, createAuthorizationURL, refreshAccessTokenRequest } from 'better-auth/oauth2';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { AccessLobbySettings } from '../auth/settings.js';

/** AccessLobby (discovery, token endpoint, JWKS or the identity API) cannot be reached or answered unusably. */
export class AccessLobbyUnavailable extends Error {
  constructor(readonly reason: string) {
    super(`AccessLobby is unavailable: ${reason}`);
  }
}

/** AccessLobby answered, but what it answered must not be accepted. `code` is safe to show; `reason` is for the log. */
export class AccessLobbyRejected extends Error {
  constructor(readonly code: string, readonly reason: string, readonly status: 400 | 403 = 400) {
    super(`AccessLobby response rejected (${code}): ${reason}`);
  }
}

export interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
}

export interface VerifiedIdToken {
  sub: string;
  sid: string | undefined;
  /** The signed `email_verified` claim is exactly true (ADR-0012 Amendment 1, item 4). The address is never read. */
  emailVerified: boolean;
  /** `auth_time`, seconds since the epoch, when present. */
  authTime: number | undefined;
}

export interface VerifiedAccessToken {
  /** `exp`, seconds since the epoch. */
  exp: number;
  sid: string | undefined;
}

/** A validated `peerSession` from `GET /v1/me` (peer guide §4). The receipt is a secret capability. */
export interface PeerSession {
  receipt: string;
  /** Seconds since the epoch. */
  expiresAt: number;
  checkAfterSeconds: number;
  offlineGraceSeconds: number;
}

/** What `POST /v1/peer-sessions/status` said. `active: false` covers `401 invalid_peer_session` too. */
export type PeerSessionStatus = { active: true; expiresAt: number | undefined } | { active: false };

export interface VerifiedLogoutToken {
  sub: string | undefined;
  sid: string | undefined;
  jti: string;
  /** Seconds since the epoch: when AccessLobby issued the event. */
  iat: number;
}

/** OpenID Connect Back-Channel Logout 1.0 event name. */
export const BACKCHANNEL_LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
/** The contract's identity response marker for `GET /v1/me`. */
export const IDENTITY_CONTRACT = 'accesslobby.identity.v0.1';
export const PEER_SESSION_CONTRACT = 'accesslobby.peer-session.v0.1';
export const APP_ENTRY_CONTRACT = 'accesslobby.app-entry.v0.1';
export const RECEIPT_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Peer guide §6: one status check is bounded to 3 s and a 4 KiB reply. */
const STATUS_TIMEOUT_MS = 3_000;
const STATUS_MAX_BYTES = 4_096;
/** Peer guide §4: a receipt lives at most an hour, is checked at least every 30 s, and has at most 90 s of grace. */
const RECEIPT_MAX_LIFETIME_S = 3_600;
const MAX_CHECK_AFTER_S = 30;
const MAX_OFFLINE_GRACE_S = 90;

/** AccessLobby's error codes that mean "this person may not enter POII now" (peer guide §9). */
const NO_ACCESS_ERRORS = new Set(['application_entry_denied', 'application_unavailable', 'invalid_peer_session', 'unauthorized']);
/** Contract v0.1: AccessLobby signs with RS256. Anything else (including `none` and HMAC) is refused. */
const ALGORITHMS = ['RS256'];
const CLOCK_TOLERANCE_S = 5;
/** Logout tokens older than this are refused (with jti replay protection on top). */
export const LOGOUT_TOKEN_MAX_AGE_S = 300;
/** Re-read discovery after this long; JWKS rotation is handled by jose (unknown `kid` triggers a refetch). */
const DISCOVERY_TTL_MS = 10 * 60_000;
const MAX_TOKEN_LENGTH = 16_384;

const isNonEmptyString = (value: unknown, max = 1024): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;

export class AccessLobbyClient {
  private discovered: { doc: Discovery; at: number } | undefined;
  private jwks: { uri: string; keys: ReturnType<typeof createRemoteJWKSet> } | undefined;

  constructor(readonly settings: AccessLobbySettings) {}

  get discoveryUrl(): string {
    return `${this.settings.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
  }

  /**
   * The discovery document, validated: the issuer must be exactly the configured one and every endpoint must
   * be on the issuer's origin (contract: "reject mismatched issuer or unexpected endpoint origins").
   * `fresh` always asks AccessLobby (used when a flow starts, so an outage is reported before the redirect).
   */
  async discover(fresh = false): Promise<Discovery> {
    if (!fresh && this.discovered && Date.now() - this.discovered.at < DISCOVERY_TTL_MS) return this.discovered.doc;
    const response = await this.fetch(this.discoveryUrl, { headers: { accept: 'application/json' } }, 'discovery');
    if (!response.ok) throw new AccessLobbyUnavailable(`discovery answered ${response.status}`);
    const doc = (await response.json().catch(() => null)) as Partial<Discovery> | null;
    if (!doc || doc.issuer !== this.settings.issuer) throw new AccessLobbyUnavailable('discovery names a different issuer');
    const origin = new URL(this.settings.issuer).origin;
    const endpoints = ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const;
    for (const key of [...endpoints, 'end_session_endpoint'] as const) {
      const value = doc[key];
      if (value === undefined && key === 'end_session_endpoint') continue;
      let url: URL;
      try {
        url = new URL(String(value));
      } catch {
        throw new AccessLobbyUnavailable(`discovery has no usable ${key}`);
      }
      if (url.origin !== origin) throw new AccessLobbyUnavailable(`discovery ${key} is not on the issuer's origin`);
    }
    const valid = doc as Discovery;
    this.discovered = { doc: valid, at: Date.now() };
    if (this.jwks?.uri !== valid.jwks_uri) {
      this.jwks = {
        uri: valid.jwks_uri,
        keys: createRemoteJWKSet(new URL(valid.jwks_uri), { timeoutDuration: this.settings.httpTimeoutMs, cooldownDuration: 30_000 }),
      };
    }
    return valid;
  }

  /** Authorization Code + PKCE S256 with state and nonce, to the registered redirect URI. */
  async authorizationUrl(input: { state: string; codeVerifier: string; nonce: string; prompt?: 'login'; maxAge?: 0 }): Promise<string> {
    const doc = await this.discover(true);
    const url = await createAuthorizationURL({
      id: 'accesslobby',
      options: { clientId: this.settings.clientId, redirectURI: this.settings.redirectUri },
      authorizationEndpoint: doc.authorization_endpoint,
      redirectURI: this.settings.redirectUri,
      state: input.state,
      codeVerifier: input.codeVerifier,
      nonce: input.nonce,
      scopes: this.settings.scopes,
      ...(input.prompt ? { prompt: input.prompt } : {}),
    });
    // Connect (Amendment 1, item 5): `max_age=0` makes AccessLobby authenticate again and report `auth_time`.
    if (input.maxAge !== undefined) url.searchParams.set('max_age', String(input.maxAge));
    return url.toString();
  }

  /** Exchanges the code (with the PKCE verifier) for the ID token, the access token and, when issued, a refresh token. */
  async exchangeCode(code: string, codeVerifier: string): Promise<{ idToken: string; accessToken: string; refreshToken: string | undefined }> {
    const doc = await this.discover();
    const { body, headers } = await authorizationCodeRequest({
      code,
      codeVerifier,
      redirectURI: this.settings.redirectUri,
      options: { clientId: this.settings.clientId, clientSecret: this.settings.clientSecret, redirectURI: this.settings.redirectUri },
      tokenEndpoint: doc.token_endpoint,
      // Public client: client_id only (token_endpoint_auth_method none). Confidential: HTTP Basic.
      ...(this.settings.clientSecret ? { authentication: 'basic' as const } : {}),
    });
    const response = await this.fetch(doc.token_endpoint, { method: 'POST', headers, body }, 'token endpoint');
    if (response.status >= 500) throw new AccessLobbyUnavailable(`token endpoint answered ${response.status}`);
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok) throw new AccessLobbyRejected('CODE_REJECTED', `token endpoint answered ${response.status} ${String(data?.error ?? '')}`.trim());
    if (!data || !isNonEmptyString(data.id_token, MAX_TOKEN_LENGTH) || !isNonEmptyString(data.access_token, MAX_TOKEN_LENGTH)) {
      throw new AccessLobbyRejected('CODE_REJECTED', 'token response lacks an id_token or access_token');
    }
    if (typeof data.token_type === 'string' && data.token_type.toLowerCase() !== 'bearer') {
      throw new AccessLobbyRejected('CODE_REJECTED', 'token_type is not Bearer');
    }
    const refreshToken = isNonEmptyString(data.refresh_token, MAX_TOKEN_LENGTH) ? data.refresh_token : undefined;
    return { idToken: data.id_token, accessToken: data.access_token, refreshToken };
  }

  /**
   * ADR-0012 Amendment 1, item 3: one renewal with a single-use refresh token (confidential client, client_secret_basic).
   * Called once per token: the caller has already committed its one-use claim, and never sends the token again,
   * whatever this answers. `400 invalid_grant` (a used or ended token) is AccessLobbyRejected('RENEWAL_REFUSED').
   */
  async refresh(refreshToken: string): Promise<{ accessToken: string; idToken: string | undefined; refreshToken: string }> {
    if (!this.settings.clientSecret) throw new AccessLobbyRejected('RENEWAL_REFUSED', 'renewal needs the client secret');
    const doc = await this.discover();
    const { body, headers } = await refreshAccessTokenRequest({
      refreshToken,
      options: { clientId: this.settings.clientId, clientSecret: this.settings.clientSecret },
      tokenEndpoint: doc.token_endpoint,
      authentication: 'basic',
    });
    const response = await this.fetch(doc.token_endpoint, { method: 'POST', headers, body }, 'token endpoint (renewal)');
    if (response.status >= 500 || response.status === 429) throw new AccessLobbyUnavailable(`renewal answered ${response.status}`);
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok) throw new AccessLobbyRejected('RENEWAL_REFUSED', `renewal answered ${response.status} ${String(data?.error ?? '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64)}`.trim());
    if (!data || !isNonEmptyString(data.access_token, MAX_TOKEN_LENGTH) || !isNonEmptyString(data.refresh_token, MAX_TOKEN_LENGTH)) {
      throw new AccessLobbyRejected('RENEWAL_REFUSED', 'renewal lacks an access_token or a new refresh_token');
    }
    if (typeof data.token_type === 'string' && data.token_type.toLowerCase() !== 'bearer') throw new AccessLobbyRejected('RENEWAL_REFUSED', 'token_type is not Bearer');
    const idToken = isNonEmptyString(data.id_token, MAX_TOKEN_LENGTH) ? data.id_token : undefined;
    return { accessToken: data.access_token, idToken, refreshToken: data.refresh_token };
  }

  /** ID token: signature (JWKS), issuer, audience = client, azp, exp/iat, nonce. */
  async verifyIdToken(idToken: string, nonce: string | null): Promise<VerifiedIdToken> {
    const payload = await this.verifyJwt(idToken, this.settings.clientId, 'INVALID_ID_TOKEN', { requiredClaims: ['sub', 'iat', 'exp'] });
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (payload.azp !== undefined && payload.azp !== this.settings.clientId) throw new AccessLobbyRejected('INVALID_ID_TOKEN', 'azp is another client');
    if (audiences.length > 1 && payload.azp !== this.settings.clientId) throw new AccessLobbyRejected('INVALID_ID_TOKEN', 'several audiences without azp');
    // A renewal's ID token (nonce null) belongs to no flow; the caller compares its sub and sid with the session's.
    if (nonce !== null && payload.nonce !== nonce) throw new AccessLobbyRejected('INVALID_ID_TOKEN', 'nonce does not match the flow');
    if (!isNonEmptyString(payload.sub, 255)) throw new AccessLobbyRejected('INVALID_ID_TOKEN', 'sub missing');
    const sid = payload.sid === undefined ? undefined : isNonEmptyString(payload.sid, 255) ? payload.sid : null;
    if (sid === null) throw new AccessLobbyRejected('INVALID_ID_TOKEN', 'sid is not a string');
    const authTime = Number.isInteger(payload.auth_time) ? payload.auth_time as number : undefined;
    return { sub: payload.sub, sid, emailVerified: payload.email_verified === true, authTime };
  }

  /**
   * Access token: signature, issuer, `aud` = the AccessLobby API, `azp` = this client, same `sub` as the ID token.
   * `aud` may be the plain string `accesslobby-api` (AccessLobby's upcoming release) or a list containing it (today):
   * jose's audience check accepts exactly those two forms. There is no hand-written `aud` comparison here.
   */
  async verifyAccessToken(accessToken: string, sub: string): Promise<VerifiedAccessToken> {
    const payload = await this.verifyJwt(accessToken, this.settings.apiAudience, 'INVALID_ACCESS_TOKEN', { requiredClaims: ['sub', 'exp'] });
    if (payload.azp !== this.settings.clientId) throw new AccessLobbyRejected('INVALID_ACCESS_TOKEN', 'azp is not this client');
    if (payload.sub !== sub) throw new AccessLobbyRejected('INVALID_ACCESS_TOKEN', 'sub differs from the ID token');
    if (!Number.isInteger(payload.exp)) throw new AccessLobbyRejected('INVALID_ACCESS_TOKEN', 'exp is not an integer');
    const sid = payload.sid === undefined ? undefined : isNonEmptyString(payload.sid, 255) ? payload.sid : null;
    if (sid === null) throw new AccessLobbyRejected('INVALID_ACCESS_TOKEN', 'sid is not a string');
    return { exp: payload.exp!, sid };
  }

  /**
   * `GET /v1/me` with the access token: the durable AccessLobby person ID. With `receipt` (sign-in), it asks for a
   * peer-session receipt and requires a valid one (ADR-0012 Amendment 1, item 1): there is no fallback for an API
   * that does not issue receipts. `accessTokenExp` bounds the receipt's expiry.
   */
  async resolvePerson(accessToken: string): Promise<{ id: string }>;
  async resolvePerson(accessToken: string, receipt: { accessTokenExp: number }): Promise<{ id: string; peerSession: PeerSession }>;
  async resolvePerson(accessToken: string, receipt?: { accessTokenExp: number }): Promise<{ id: string; peerSession?: PeerSession }> {
    const response = await this.fetch(`${this.settings.apiUrl}/v1/me`, {
      headers: {
        accept: 'application/json', authorization: `Bearer ${accessToken}`,
        ...(receipt ? { 'x-accesslobby-session-receipt': '1' } : {}),
      },
    }, 'identity API');
    if (!response.ok) await this.refuse(response, '/v1/me');
    const body = (await response.json().catch(() => null)) as { contract?: unknown; person?: { id?: unknown; status?: unknown }; peerSession?: unknown } | null;
    if (body?.contract !== IDENTITY_CONTRACT || !isNonEmptyString(body.person?.id, 200)) {
      throw new AccessLobbyUnavailable('/v1/me answered outside contract v0.1');
    }
    if (body.person.status !== 'active') throw new AccessLobbyRejected('PERSON_SUSPENDED', 'person is not active', 403);
    if (!receipt) return { id: body.person.id };
    return { id: body.person.id, peerSession: this.peerSession(body.peerSession, receipt.accessTokenExp) };
  }

  /** Peer guide §4: a malformed or missing `peerSession` fails the sign-in. */
  private peerSession(value: unknown, accessTokenExp: number): PeerSession {
    const fail = (reason: string) => new AccessLobbyRejected('ACCESSLOBBY_SETUP', `peerSession ${reason}`);
    if (!value || typeof value !== 'object') throw fail('missing (no receipt was issued)');
    const p = value as Record<string, unknown>;
    const now = Math.floor(Date.now() / 1000);
    if (p.contract !== PEER_SESSION_CONTRACT) throw fail('names another contract');
    if (typeof p.receipt !== 'string' || !RECEIPT_PATTERN.test(p.receipt)) throw fail('receipt is malformed');
    const { expiresAt, checkAfterSeconds, offlineGraceSeconds } = p;
    if (!Number.isInteger(expiresAt) || (expiresAt as number) <= now || (expiresAt as number) > accessTokenExp
      || (expiresAt as number) > now + RECEIPT_MAX_LIFETIME_S + CLOCK_TOLERANCE_S) throw fail('expiresAt is out of range');
    if (!Number.isInteger(checkAfterSeconds) || (checkAfterSeconds as number) < 1 || (checkAfterSeconds as number) > MAX_CHECK_AFTER_S) {
      throw fail('checkAfterSeconds is out of range');
    }
    if (!Number.isInteger(offlineGraceSeconds) || (offlineGraceSeconds as number) < (checkAfterSeconds as number)
      || (offlineGraceSeconds as number) > MAX_OFFLINE_GRACE_S) throw fail('offlineGraceSeconds is out of range');
    return {
      receipt: p.receipt, expiresAt: expiresAt as number,
      checkAfterSeconds: checkAfterSeconds as number, offlineGraceSeconds: offlineGraceSeconds as number,
    };
  }

  /** `GET /v1/application-entry`: this person may enter POII now (broad entry only; POII's own checks still apply). */
  async applicationEntry(accessToken: string): Promise<void> {
    const response = await this.fetch(`${this.settings.apiUrl}/v1/application-entry`, {
      headers: { accept: 'application/json', authorization: `Bearer ${accessToken}` },
    }, 'application entry');
    if (!response.ok) await this.refuse(response, '/v1/application-entry');
    const body = (await response.json().catch(() => null)) as { contract?: unknown; clientId?: unknown; admitted?: unknown } | null;
    if (body?.contract !== APP_ENTRY_CONTRACT) throw new AccessLobbyUnavailable('/v1/application-entry answered outside contract v0.1');
    if (body.clientId !== this.settings.clientId) throw new AccessLobbyRejected('ACCESSLOBBY_SETUP', 'application entry names another client');
    if (body.admitted !== true) throw new AccessLobbyRejected('NO_ACCESS', 'not admitted', 403);
  }

  /**
   * `POST /v1/peer-sessions/status` with the receipt (peer guide §6): 3 s, a 4 KiB reply, no redirects. `active: false`
   * or `401 invalid_peer_session` end the session; a timeout, 5xx, 429 or any reply outside the contract is
   * AccessLobbyUnavailable, and the caller applies the outage rules.
   */
  async peerSessionStatus(receipt: string): Promise<PeerSessionStatus> {
    const response = await this.fetch(`${this.settings.apiUrl}/v1/peer-sessions/status`, {
      method: 'POST',
      headers: { accept: 'application/json', authorization: `PeerSession ${receipt}`, 'x-accesslobby-client-id': this.settings.clientId },
    }, 'peer-session status', STATUS_TIMEOUT_MS);
    const text = await response.text().catch(() => null);
    if (text === null || Buffer.byteLength(text, 'utf8') > STATUS_MAX_BYTES) throw new AccessLobbyUnavailable('peer-session status reply unreadable or too long');
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = null;
    }
    if (response.status === 401 && body?.error === 'invalid_peer_session') return { active: false };
    if (!response.ok) throw new AccessLobbyUnavailable(`peer-session status answered ${response.status}`);
    if (body?.contract !== PEER_SESSION_CONTRACT || typeof body.active !== 'boolean') {
      throw new AccessLobbyUnavailable('peer-session status answered outside contract v0.1');
    }
    if (!body.active) return { active: false };
    if (body.expiresAt !== undefined && !Number.isInteger(body.expiresAt)) throw new AccessLobbyUnavailable('peer-session status expiresAt is not an integer');
    return { active: true, expiresAt: body.expiresAt as number | undefined };
  }

  /**
   * "All connected apps" (Amendment 1, item 6): records the ending of this browser's AccessLobby sign-in before the
   * redirect to the end-session endpoint, with the access token (`POST /v1/session/end`) or, without a usable one, the
   * receipt (`POST /v1/peer-sessions/end`). True when AccessLobby confirmed it; false otherwise (never throws).
   */
  async endBrowserSession(credential: { accessToken: string } | { receipt: string }): Promise<boolean> {
    try {
      const response = 'accessToken' in credential
        ? await this.fetch(`${this.settings.apiUrl}/v1/session/end`, {
          method: 'POST', headers: { accept: 'application/json', authorization: `Bearer ${credential.accessToken}` },
        }, 'session end')
        : await this.fetch(`${this.settings.apiUrl}/v1/peer-sessions/end`, {
          method: 'POST',
          headers: { accept: 'application/json', authorization: `PeerSession ${credential.receipt}`, 'x-accesslobby-client-id': this.settings.clientId },
        }, 'peer-session end', STATUS_TIMEOUT_MS);
      const body = (await response.json().catch(() => null)) as { ended?: unknown } | null;
      return response.ok && body?.ended === true;
    } catch {
      return false;
    }
  }

  /** Maps a non-2xx answer from the AccessLobby API to the peer guide §9 classes. Never returns. */
  private async refuse(response: Response, what: string): Promise<never> {
    const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const error = typeof body?.error === 'string' ? body.error.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64) : '';
    const reason = `${what} answered ${response.status} ${error}`.trim();
    if (response.status >= 500 || response.status === 429) throw new AccessLobbyUnavailable(reason);
    if (error === 'identity_suspended') throw new AccessLobbyRejected('PERSON_SUSPENDED', reason, 403);
    if (NO_ACCESS_ERRORS.has(error)) throw new AccessLobbyRejected('NO_ACCESS', reason, 403);
    if (error === 'session_receipt_unavailable') throw new AccessLobbyRejected('ACCESSLOBBY_SETUP', reason);
    if (error === 'session_ended' || error === 'missing_session') throw new AccessLobbyRejected('SESSION_ENDED', reason);
    if (response.status === 401) throw new AccessLobbyRejected('ACCESSLOBBY_TOKEN_REJECTED', reason);
    if (response.status === 403) throw new AccessLobbyRejected('PERSON_SUSPENDED', reason, 403);
    throw new AccessLobbyRejected('ACCESSLOBBY_SETUP', reason);
  }

  /**
   * Logout token (OpenID Connect Back-Channel Logout 1.0, contract v0.1): signature, issuer, audience = client,
   * at most five minutes old, exactly the back-channel logout event, a jti, `sub` and/or `sid`, and no nonce.
   */
  async verifyLogoutToken(token: string): Promise<VerifiedLogoutToken> {
    const payload = await this.verifyJwt(token, this.settings.clientId, 'INVALID_LOGOUT_TOKEN', {
      requiredClaims: ['iat', 'jti'], maxTokenAge: LOGOUT_TOKEN_MAX_AGE_S,
    });
    const events = payload.events as Record<string, unknown> | undefined;
    const event = events && typeof events === 'object' && !Array.isArray(events) ? events[BACKCHANNEL_LOGOUT_EVENT] : undefined;
    const fail = (reason: string) => new AccessLobbyRejected('INVALID_LOGOUT_TOKEN', reason);
    if (!events || Object.keys(events).length !== 1 || !event || typeof event !== 'object') throw fail('events claim is not the back-channel logout event');
    if ('nonce' in payload) throw fail('a logout token must not carry a nonce');
    if (!isNonEmptyString(payload.jti, 255) || typeof payload.iat !== 'number') throw fail('jti or iat missing');
    const sub = payload.sub === undefined ? undefined : isNonEmptyString(payload.sub, 255) ? payload.sub : null;
    const sid = payload.sid === undefined ? undefined : isNonEmptyString(payload.sid, 255) ? payload.sid : null;
    if (sub === null || sid === null || (!sub && !sid)) throw fail('sub and sid missing or malformed');
    return { sub, sid, jti: payload.jti, iat: payload.iat };
  }

  /** RP-initiated logout at AccessLobby: id_token_hint (when POII has one), client_id and the registered post-logout URI. */
  async endSessionUrl(idTokenHint: string | undefined): Promise<string | null> {
    // Fresh: when AccessLobby is down the browser is not sent there; the caller reports it instead.
    const doc = await this.discover(true);
    if (!doc.end_session_endpoint) return null;
    const url = new URL(doc.end_session_endpoint);
    if (idTokenHint) url.searchParams.set('id_token_hint', idTokenHint);
    url.searchParams.set('client_id', this.settings.clientId);
    url.searchParams.set('post_logout_redirect_uri', this.settings.postLogoutRedirectUri);
    return url.toString();
  }

  private async verifyJwt(
    token: string, audience: string, code: string, options: { requiredClaims: string[]; maxTokenAge?: number },
  ): Promise<JWTPayload> {
    if (!isNonEmptyString(token, MAX_TOKEN_LENGTH)) throw new AccessLobbyRejected(code, 'token missing or too long');
    await this.discover();
    try {
      const { payload } = await jwtVerify(token, this.jwks!.keys, {
        issuer: this.settings.issuer,
        audience,
        algorithms: ALGORITHMS,
        clockTolerance: CLOCK_TOLERANCE_S,
        requiredClaims: options.requiredClaims,
        ...(options.maxTokenAge !== undefined ? { maxTokenAge: options.maxTokenAge } : {}),
      });
      return payload;
    } catch (error) {
      const name = (error as { code?: string }).code ?? '';
      // The key set could not be fetched: an outage, not a bad token.
      if (name === 'ERR_JWKS_TIMEOUT' || (error instanceof Error && /fetch failed|ECONNREFUSED|socket|Expected 200 OK/i.test(error.message))) {
        throw new AccessLobbyUnavailable('JWKS could not be fetched');
      }
      throw new AccessLobbyRejected(code, name || (error instanceof Error ? error.message : 'invalid JWT'));
    }
  }

  /** Server-side fetch with a timeout that never follows redirects (SSRF, endpoint pinning). */
  private async fetch(url: string, init: RequestInit, what: string, timeoutMs = this.settings.httpTimeoutMs): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(Math.min(timeoutMs, this.settings.httpTimeoutMs)) });
    } catch {
      throw new AccessLobbyUnavailable(`${what} could not be reached`);
    }
    if (response.status >= 300 && response.status < 400) throw new AccessLobbyUnavailable(`${what} answered with a redirect`);
    return response;
  }
}
