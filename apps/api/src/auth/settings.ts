// Identity settings, moved here from config.ts so that a change to them is gated as identity-auth-permissions-tokens
// (apps/api/src/auth/**): the identity adapter, the owner's sign-in, session lifetime and secret, the client address,
// the web app's address, AccessLobby, the connector and the metrics bearer secret decide who gets in. config.ts composes
// them into Settings and re-exports these names; apps/api/test/settings-gated.test.ts fails when one of them is read
// anywhere the release policy does not gate as identity-auth-permissions-tokens. ADR-0026: so are the settings of saving
// chats from connected tools, whose capture tokens and limits decide what a connected tool may write.
import { CAPTURE_DEFAULT_MAX_CHAT_CHARS, CAPTURE_DEFAULT_MAX_MESSAGE_CHARS, CAPTURE_DEFAULT_RATE_LIMIT_PER_MINUTE } from '@poii/contracts';

// The identity adapter and the owner (ADR-0004, #14 auth and tokens) -------------------------------------------------
/** `Settings.identityAdapter`, `Settings.allowLocalOwnerRemote` and `Settings.ownerDisplayName` (see Settings). */
export interface IdentitySettings {
  identityAdapter: 'local-owner' | 'local-signin';
  allowLocalOwnerRemote: boolean;
  ownerDisplayName: string;
}

export function identitySettings(env: NodeJS.ProcessEnv): IdentitySettings {
  const identityAdapter = env.POII_IDENTITY_ADAPTER ?? 'local-owner';
  if (identityAdapter !== 'local-owner' && identityAdapter !== 'local-signin') throw new Error(`Unsupported POII_IDENTITY_ADAPTER: ${identityAdapter}`);
  return {
    identityAdapter,
    allowLocalOwnerRemote: env.POII_ALLOW_LOCAL_OWNER_REMOTE === 'true',
    ownerDisplayName: env.POII_OWNER_DISPLAY_NAME ?? 'Owner',
  };
}

/**
 * `Settings.webBaseUrl` (WEB_BASE_URL), the web app's address. It decides Better Auth's trusted origin and whether the
 * session cookie is `__Secure-`, refuses local-owner on a non-loopback address (ADR-0004), and starts the AccessLobby
 * redirects and the connector's consent page.
 */
export function webBaseUrlSetting(env: NodeJS.ProcessEnv): string {
  return env.WEB_BASE_URL ?? 'http://localhost:3000';
}

/** The same as config.ts's numberEnv, kept here so that a change to config.ts cannot change how these settings are read. */
function numberEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number, integer = true): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`Invalid ${name}: expected ${integer ? 'an integer' : 'a number'} from ${min} to ${max}`);
  }
  return value;
}

// #14 auth and tokens (ADR-0009) ------------------------------------------------------------------
export interface AuthSettings {
  /** Username of the single Better Auth user created at first-run bootstrap (local-signin). Fixed once created. */
  ownerLogin: string;
  /** Used only while no sign-in user exists, then ignored with a warning (local-signin). */
  bootstrapPassword: string | undefined;
  /** Absolute lifetime of a sign-in session (Better Auth `session.expiresIn`; refresh is off). */
  sessionTtlHours: number;
  /** Take the client address for Better Auth's rate limiter from X-Forwarded-For (only when the API is reachable solely through a trusted proxy such as the web app). */
  trustProxy: boolean;
  /**
   * ADR-0015 §8, Cloudflare proxy (POII_CLIENT_IP_HEADER): take the client address from this header, but only for a
   * request whose peer (the trusted proxy's X-Forwarded-For entry, or the socket) is one of Cloudflare's published
   * addresses. Null (unset): the peer is the client address, as before.
   */
  clientIpHeader: 'cf-connecting-ip' | null;
  /** Better Auth `secret`: signs the session cookie. Required (at least 32 characters) under local-signin. */
  sessionSecret: string | undefined;
  /** The API's own base URL (Better Auth `baseURL`); Better Auth's endpoints live under `${apiBaseUrl}/v1/auth`. */
  apiBaseUrl: string;
}

export const MIN_PASSWORD_LENGTH = 12;
/** Better Auth's default maximum password length. */
export const MAX_PASSWORD_LENGTH = 128;
export const MIN_SESSION_SECRET_LENGTH = 32;

export function authSettings(env: NodeJS.ProcessEnv, identityAdapter: string): AuthSettings {
  const signin = identityAdapter === 'local-signin';
  const ownerLogin = (env.POII_OWNER_LOGIN ?? 'owner').trim();
  // Better Auth's username plugin rules (3 to 30 of letters, digits, `_` and `.`); it stores the login in lower case.
  if (!/^[A-Za-z0-9_.]{3,30}$/.test(ownerLogin)) throw new Error('POII_OWNER_LOGIN must be 3 to 30 letters, digits, _ or .');
  const bootstrapPassword = env.POII_OWNER_BOOTSTRAP_PASSWORD || undefined;
  if (signin && bootstrapPassword !== undefined && (bootstrapPassword.length < MIN_PASSWORD_LENGTH || bootstrapPassword.length > MAX_PASSWORD_LENGTH)) {
    throw new Error(`POII_OWNER_BOOTSTRAP_PASSWORD must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters`);
  }
  // Better Auth also reads this variable and would turn its telemetry on regardless of the configuration.
  if (signin && env.BETTER_AUTH_TELEMETRY && !['0', 'false'].includes(env.BETTER_AUTH_TELEMETRY.toLowerCase())) {
    throw new Error('BETTER_AUTH_TELEMETRY must not be enabled: POII sends no telemetry (ADR-0009)');
  }
  const sessionTtlHours = Number(env.POII_SESSION_TTL_HOURS ?? 336);
  if (!Number.isFinite(sessionTtlHours) || sessionTtlHours <= 0 || sessionTtlHours > 24 * 90) {
    throw new Error('POII_SESSION_TTL_HOURS must be between 0 and 2160');
  }
  const sessionSecret = env.POII_SESSION_SECRET || undefined;
  if (signin && (sessionSecret === undefined || sessionSecret.length < MIN_SESSION_SECRET_LENGTH)) {
    throw new Error(`POII_SESSION_SECRET is required for local-signin and must be at least ${MIN_SESSION_SECRET_LENGTH} characters`);
  }
  const apiBaseUrl = env.POII_API_BASE_URL ?? `http://localhost:${env.PORT && env.PORT !== '0' ? env.PORT : 3001}`;
  let parsed: URL;
  try {
    parsed = new URL(apiBaseUrl);
  } catch {
    throw new Error('POII_API_BASE_URL must be an absolute http(s) URL');
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('POII_API_BASE_URL must be an http(s) origin without a path, for example http://localhost:3001');
  }
  const clientIpHeader = (env.POII_CLIENT_IP_HEADER ?? '').trim().toLowerCase();
  if (clientIpHeader !== '' && clientIpHeader !== 'cf-connecting-ip') {
    throw new Error('POII_CLIENT_IP_HEADER must be cf-connecting-ip or unset (docs/runbooks/cloudflare.md)');
  }
  // The Cloudflare edge is recognised in the web container's X-Forwarded-For entry; without trust proxy the API sees
  // only the web container and the setting would do nothing, silently.
  if (clientIpHeader !== '' && env.POII_TRUST_PROXY !== 'true') {
    throw new Error('POII_CLIENT_IP_HEADER needs POII_TRUST_PROXY=true (docs/runbooks/cloudflare.md)');
  }
  return {
    ownerLogin, bootstrapPassword, sessionTtlHours, trustProxy: env.POII_TRUST_PROXY === 'true',
    clientIpHeader: clientIpHeader === 'cf-connecting-ip' ? clientIpHeader : null, sessionSecret, apiBaseUrl: parsed.origin,
  };
}

// #17 AccessLobby OIDC (ADR-0012) -------------------------------------------------------------------
// AccessLobby sign-in and explicit account linking on top of local-signin, built to the AccessLobby consumer
// contract v0.1. Off unless POII_ACCESSLOBBY_ISSUER is set; then the client ID and the AccessLobby API URL are
// required too. The redirect and post-logout URIs live on the web origin (the browser never talks to the API).
export interface AccessLobbySettings {
  /** Exact issuer; discovery is `${issuer}/.well-known/openid-configuration` and must name the same issuer. */
  issuer: string;
  clientId: string;
  /**
   * Confidential client (client_secret_basic). With it, AccessLobby sessions are renewed on the server with single-use refresh
   * tokens up to 30 days (ADR-0012 Amendment 1, item 3); unset = public client with PKCE and no renewal.
   */
  clientSecret: string | undefined;
  /** AccessLobby API base URL; POII calls `${apiUrl}/v1/me` with the access token to obtain person.id. */
  apiUrl: string;
  /** Audience the access token must carry (contract: `accesslobby-api`). */
  apiAudience: string;
  /** Registered callback on the web origin. */
  redirectUri: string;
  /** Registered post-logout redirect on the web origin ("all connected apps" sign-out). */
  postLogoutRedirectUri: string;
  /**
   * Requested scopes: `openid email` (ADR-0012 Amendment 1, item 4). POII reads only `email_verified` from the email
   * scope; the address itself is never read, stored, matched or linked.
   */
  scopes: string[];
  /** AccessLobby's web origin (POII_ACCESSLOBBY_WEB_URL), for its `/verify-email` page; null when unset. */
  webUrl: string | null;
  /** Timeout for every server-side call to AccessLobby (discovery, token, JWKS, /v1/me). */
  httpTimeoutMs: number;
  /**
   * ADR-0012 Amendment 1, item 7: 32 bytes (POII_ACCESSLOBBY_ENCRYPTION_KEY, canonical base64) that encrypt the
   * session receipts and tokens POII keeps on the server (AES-256-GCM). Changing it ends every AccessLobby session.
   */
  encryptionKey: Buffer;
}

/** A 32-byte key written as canonical base64 (44 characters, `=` padded), or an error naming the setting. */
function encryptionKeySetting(name: string, value: string | undefined): Buffer {
  const text = value?.trim() ?? '';
  const key = Buffer.from(text, 'base64');
  if (!text || key.length !== 32 || key.toString('base64') !== text) {
    throw new Error(`${name} is required with AccessLobby sign-in: 32 random bytes in base64, for example the output of \`openssl rand -base64 32\``);
  }
  return key;
}

/** Callback, post-logout and backchannel paths on the web origin (registered with AccessLobby). */
export const ACCESSLOBBY_WEB_PATHS = {
  callback: '/signin/accesslobby/callback',
  signedOut: '/signin/accesslobby/signed-out',
  backchannelLogout: '/signin/accesslobby/backchannel-logout',
} as const;

function exactUrl(name: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute URL`);
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase());
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error(`${name} must use https (plain http only on localhost)`);
  }
  if (url.username || url.password || url.search || url.hash) throw new Error(`${name} must not contain credentials, a query or a fragment`);
  return value;
}

export function accessLobbySettings(env: NodeJS.ProcessEnv, identityAdapter: string): AccessLobbySettings | null {
  const issuer = env.POII_ACCESSLOBBY_ISSUER?.trim() || undefined;
  const clientId = env.POII_ACCESSLOBBY_CLIENT_ID?.trim() || undefined;
  const apiUrl = env.POII_ACCESSLOBBY_API_URL?.trim() || undefined;
  if (!issuer) {
    if (clientId || apiUrl || env.POII_ACCESSLOBBY_CLIENT_SECRET || env.POII_ACCESSLOBBY_ENCRYPTION_KEY) throw new Error('POII_ACCESSLOBBY_* is set but POII_ACCESSLOBBY_ISSUER is not');
    return null;
  }
  if (identityAdapter !== 'local-signin') {
    throw new Error('AccessLobby sign-in needs POII_IDENTITY_ADAPTER=local-signin: an AccessLobby identity is linked to the owner from a password session');
  }
  if (!clientId || !/^[A-Za-z0-9._-]{1,128}$/.test(clientId)) throw new Error('POII_ACCESSLOBBY_CLIENT_ID is required (letters, digits, ., _ or -)');
  if (!apiUrl) throw new Error('POII_ACCESSLOBBY_API_URL is required (the AccessLobby API that answers GET /v1/me)');
  const web = webBaseUrlSetting(env).replace(/\/+$/, '');
  return {
    issuer: exactUrl('POII_ACCESSLOBBY_ISSUER', issuer),
    clientId,
    clientSecret: env.POII_ACCESSLOBBY_CLIENT_SECRET || undefined,
    apiUrl: exactUrl('POII_ACCESSLOBBY_API_URL', apiUrl).replace(/\/+$/, ''),
    apiAudience: env.POII_ACCESSLOBBY_API_AUDIENCE?.trim() || 'accesslobby-api',
    redirectUri: exactUrl('POII_ACCESSLOBBY_REDIRECT_URI', env.POII_ACCESSLOBBY_REDIRECT_URI?.trim() || `${web}${ACCESSLOBBY_WEB_PATHS.callback}`),
    postLogoutRedirectUri: exactUrl(
      'POII_ACCESSLOBBY_POST_LOGOUT_REDIRECT_URI',
      env.POII_ACCESSLOBBY_POST_LOGOUT_REDIRECT_URI?.trim() || `${web}${ACCESSLOBBY_WEB_PATHS.signedOut}`,
    ),
    scopes: ['openid', 'email'],
    webUrl: env.POII_ACCESSLOBBY_WEB_URL?.trim() ? new URL(exactUrl('POII_ACCESSLOBBY_WEB_URL', env.POII_ACCESSLOBBY_WEB_URL.trim())).origin : null,
    httpTimeoutMs: numberEnv(env, 'POII_ACCESSLOBBY_TIMEOUT_MS', 5_000, 500, 60_000),
    encryptionKey: encryptionKeySetting('POII_ACCESSLOBBY_ENCRYPTION_KEY', env.POII_ACCESSLOBBY_ENCRYPTION_KEY),
  };
}
// end #17 AccessLobby OIDC --------------------------------------------------------------------------

// ADR-0015 §13 connector ---------------------------------------------------------------------------
// POII as an OAuth 2.1 authorisation server (Better Auth's oauth-provider plugin) for one protected resource, its MCP
// endpoint. Off unless POII_CONNECTOR_ENABLED=true; while off, every connector route answers 404 and no other setting
// below is read. Issuer and resource derive from POII_API_BASE_URL, which must then be the origin the connector's
// clients reach (https, or http on a loopback address for local tests).
export interface ConnectorSettings {
  /** The authorisation server's issuer: `${POII_API_BASE_URL}/v1/auth` (Better Auth's base URL and base path). */
  issuer: string;
  /** The protected resource (RFC 8707, RFC 9728): `${POII_API_BASE_URL}/v1/mcp`. */
  resource: string;
  /** Lifetime of an access token (POII_CONNECTOR_ACCESS_TOKEN_MINUTES, 1 to 60, default 15). */
  accessTokenSeconds: number;
  /** Lifetime of a refresh token (POII_CONNECTOR_REFRESH_TOKEN_DAYS, 1 to 90, default 30). */
  refreshTokenSeconds: number;
  /**
   * Open dynamic client registration (RFC 7591) at /v1/auth/oauth2/register (POII_CONNECTOR_OPEN_REGISTRATION=true).
   * Default off: the owner registers each client in POII and gives its client ID to the assistant.
   */
  openRegistration: boolean;
  /** MCP requests per connection per minute (POII_CONNECTOR_RATE_LIMIT_PER_MINUTE, 1 to 1000, default 60). */
  ratePerMinute: number;
}

/** The connector's paths, relative to POII_API_BASE_URL. */
export const CONNECTOR_MCP_PATH = '/v1/mcp';

export function connectorSettings(env: NodeJS.ProcessEnv, identityAdapter: string, apiBaseUrl: string): ConnectorSettings | null {
  if (env.POII_CONNECTOR_ENABLED !== 'true') return null;
  if (identityAdapter !== 'local-signin') {
    throw new Error('POII_CONNECTOR_ENABLED needs POII_IDENTITY_ADAPTER=local-signin: a person consents to a connector from a signed-in session');
  }
  const base = apiBaseUrl;
  const url = new URL(base);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase());
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('POII_CONNECTOR_ENABLED needs POII_API_BASE_URL set to the https origin the connector is reached at (plain http only on localhost)');
  }
  return {
    issuer: `${base}/v1/auth`,
    resource: `${base}${CONNECTOR_MCP_PATH}`,
    accessTokenSeconds: numberEnv(env, 'POII_CONNECTOR_ACCESS_TOKEN_MINUTES', 15, 1, 60) * 60,
    refreshTokenSeconds: numberEnv(env, 'POII_CONNECTOR_REFRESH_TOKEN_DAYS', 30, 1, 90) * 86_400,
    openRegistration: env.POII_CONNECTOR_OPEN_REGISTRATION === 'true',
    ratePerMinute: numberEnv(env, 'POII_CONNECTOR_RATE_LIMIT_PER_MINUTE', 60, 1, 1000),
  };
}
// end ADR-0015 §13 connector -----------------------------------------------------------------------

// ADR-0026 saving chats from connected tools ---------------------------------------------------------
// Off unless POII_CAPTURE_ENABLED=true; while off, every /v1/captures route answers 404 and no other setting below is
// read. Read here because the capture route takes capture tokens and its limits bound what a token may write (identity).
export interface CaptureSettings {
  /** Characters per message (POII_CAPTURE_MAX_MESSAGE_CHARS, 1,000 to 1,000,000, default 200,000). A longer one is a note. */
  maxMessageChars: number;
  /** Characters per saved chat (POII_CAPTURE_MAX_CHAT_CHARS, 10,000 to 19,000,000, default 5,000,000). */
  maxChatChars: number;
  /** Capture requests per connection per minute (POII_CAPTURE_RATE_LIMIT_PER_MINUTE, 1 to 10,000, default 120). */
  ratePerMinute: number;
}

export function captureSettings(env: NodeJS.ProcessEnv): CaptureSettings | null {
  if (env.POII_CAPTURE_ENABLED !== 'true') return null;
  // A revision holds at most 20,000,000 characters (the source content limit); a chat stays under it with its headers.
  const maxChatChars = numberEnv(env, 'POII_CAPTURE_MAX_CHAT_CHARS', CAPTURE_DEFAULT_MAX_CHAT_CHARS, 10_000, 19_000_000);
  const maxMessageChars = numberEnv(env, 'POII_CAPTURE_MAX_MESSAGE_CHARS', CAPTURE_DEFAULT_MAX_MESSAGE_CHARS, 1_000, 1_000_000);
  if (maxMessageChars > maxChatChars) throw new Error('POII_CAPTURE_MAX_MESSAGE_CHARS must not be larger than POII_CAPTURE_MAX_CHAT_CHARS');
  return {
    maxMessageChars,
    maxChatChars,
    ratePerMinute: numberEnv(env, 'POII_CAPTURE_RATE_LIMIT_PER_MINUTE', CAPTURE_DEFAULT_RATE_LIMIT_PER_MINUTE, 1, 10_000),
  };
}
// end ADR-0026 saving chats from connected tools -----------------------------------------------------
// ADR-0027 work apps -------------------------------------------------------------------------------
/** Work apps (GitHub, Slack, Jira, Google Drive, email). Off unless POII_WORK_APPS_ENABLED=true. */
export interface ConnectorAppsSettings {
  /** 32 bytes that encrypt each connection's key at rest (AES-256-GCM). Changing it means connecting each app again. */
  encryptionKey: Buffer;
}

/** ADR-0027 §2: unset or false is off, true is on, and anything else stops the start. */
export function workAppsEnabled(env: NodeJS.ProcessEnv): boolean {
  const value = env.POII_WORK_APPS_ENABLED?.trim() ?? '';
  if (value === '' || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error('POII_WORK_APPS_ENABLED must be true or false');
}

/** Null while work apps are off. Throws when they are on and the key that encrypts connections is missing or wrong. */
export function connectorAppsSettings(env: NodeJS.ProcessEnv): ConnectorAppsSettings | null {
  if (!workAppsEnabled(env)) return null;
  const name = 'POII_WORK_APPS_ENCRYPTION_KEY';
  const text = env[name]?.trim() ?? '';
  const key = Buffer.from(text, 'base64');
  if (key.length !== 32 || key.toString('base64') !== text) {
    throw new Error(`${name} must be 32 random bytes in base64, for example the output of \`openssl rand -base64 32\``);
  }
  return { encryptionKey: key };
}
// end ADR-0027 work apps ---------------------------------------------------------------------------

// ADR-0015 §8 metrics ------------------------------------------------------------------------------
/** POII_METRICS_TOKEN: unset or empty turns `GET /metrics` off; when set it must be long enough not to be guessed. */
export const MIN_METRICS_TOKEN_LENGTH = 32;

/** `Settings.metricsToken`: the bearer secret the monitoring agent sends to `GET /metrics`, or null (the route answers 404). */
export function metricsTokenSetting(env: NodeJS.ProcessEnv): string | null {
  const value = env.POII_METRICS_TOKEN;
  if (value === undefined || value === '') return null;
  // Sent in an HTTP header, so printable ASCII without spaces. The message never repeats the value.
  if (!/^[!-~]+$/.test(value) || value.length < MIN_METRICS_TOKEN_LENGTH || value.length > 512) {
    throw new Error(`POII_METRICS_TOKEN must be ${MIN_METRICS_TOKEN_LENGTH} to 512 printable characters without spaces`);
  }
  return value;
}
// end ADR-0015 §8 metrics --------------------------------------------------------------------------

// ADR-0027 §2: a feature beyond release one ---------------------------------------------------------
/** Off while the setting is unset, empty or `false`; on for `true`; anything else stops the start. */
function featureSetting(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name] ?? '';
  if (value === '' || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error(`${name} must be true or false`);
}

// ADR-0016 §4 audit log ----------------------------------------------------------------------------
/** `Settings.auditLog`: whether the audit log can be read and exported (POII_AUDIT_LOG_ENABLED=true). Off: 404. */
export function auditLogSetting(env: NodeJS.ProcessEnv): boolean {
  return featureSetting(env, 'POII_AUDIT_LOG_ENABLED');
}
// end ADR-0016 §4 audit log ------------------------------------------------------------------------

// ADR-0016 Amendment 1, part B: team admin ----------------------------------------------------------
/** `Settings.teamAdmin`: the admin role and the Team admin page (POII_TEAM_ADMIN_ENABLED=true). Off: 404, and no admin. */
export function teamAdminSetting(env: NodeJS.ProcessEnv): boolean {
  return featureSetting(env, 'POII_TEAM_ADMIN_ENABLED');
}
// end ADR-0016 Amendment 1, part B ------------------------------------------------------------------

// ADR-0016 Amendment 1, part C: team sign-in --------------------------------------------------------
/**
 * `Settings.teamSignIn`: whether invited people sign in with AccessLobby too (POII_TEAM_SIGNIN_ENABLED=true). It does
 * nothing while AccessLobby sign-in itself is off. Off: AccessLobby is the owner's alone, as in ADR-0012.
 */
export function teamSignInSetting(env: NodeJS.ProcessEnv): boolean {
  return featureSetting(env, 'POII_TEAM_SIGNIN_ENABLED');
}
// end ADR-0016 Amendment 1, part C ------------------------------------------------------------------
