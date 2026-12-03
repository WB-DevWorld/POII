import { TIER_DEFAULTS } from './ai/pricing.js';
import { errorTrackingSettings, type ErrorTrackingSettings } from './error-tracking/event.js';
import { refuseAgePrivateKeys } from './modules/backup/age-stage.js';

export interface Settings {
  databaseUrl: string;
  port: number;
  version: string;
  identityAdapter: 'local-owner' | 'local-signin'; // #14 auth and tokens: local-signin added
  /** ADR-0004: local-owner is refused for a non-loopback WEB_BASE_URL unless this is set deliberately. */
  allowLocalOwnerRemote: boolean;
  ownerDisplayName: string;
  // #14 auth and tokens
  auth: AuthSettings;
  storageAdapter: 'local';
  storageLocalDir: string;
  /** `GET /health/disk` answers 503 once the filesystem holding storageLocalDir is at least this full (percent, counted as `df` does). */
  diskAlertPercent: number;
  /**
   * ADR-0015 §8: the bearer secret the monitoring agent sends to `GET /metrics` (POII_METRICS_TOKEN). Null when unset,
   * and then the route answers 404.
   */
  metricsToken: string | null;
  /**
   * ADR-0015 §8: where error reports go (POII_ERROR_TRACKING_DSN, a GlitchTip DSN) and the environment they name
   * (POII_ERROR_TRACKING_ENVIRONMENT). Null when the DSN is unset: nothing is sent. See error-tracking/event.ts.
   */
  errorTracking: ErrorTrackingSettings | null;
  aiEnabled: boolean;
  webBaseUrl: string;
  ai: AiSettings; // #13 AI
  accesslobby: AccessLobbySettings | null; // #17 AccessLobby OIDC: null unless POII_ACCESSLOBBY_ISSUER is set
  /** ADR-0015 §13: the connector (OAuth authorisation server and MCP endpoint). Null unless POII_CONNECTOR_ENABLED=true. */
  connector: ConnectorSettings | null;
  /** ADR-0017: how often the job runner looks for work. */
  jobs: { pollMs: number };
  /** ADR-0017: resumable uploads. */
  uploads: { maxBytes: number; chunkSize: number; expireHours: number };
}

/** ADR-0017 defaults. A part of 8 MiB stays far below Cloudflare's 100 MB request limit. */
export const DEFAULT_UPLOAD_CHUNK_SIZE = 8 * 1024 * 1024;
export const DEFAULT_UPLOAD_MAX_BYTES = 4 * 1024 * 1024 * 1024;

/** ADR-0015 targets: alert at 75% disk. */
export const DEFAULT_DISK_ALERT_PERCENT = 75;

export function config(env: NodeJS.ProcessEnv = process.env): Settings {
  // ADR-0015 §8: the server holds only the age key that locks backups. A private key in a backup setting stops the start.
  refuseAgePrivateKeys(env);
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('Missing DATABASE_URL');
  const identityAdapter = env.POII_IDENTITY_ADAPTER ?? 'local-owner';
  if (identityAdapter !== 'local-owner' && identityAdapter !== 'local-signin') throw new Error(`Unsupported POII_IDENTITY_ADAPTER: ${identityAdapter}`);
  const storageAdapter = env.POII_STORAGE_ADAPTER ?? 'local';
  if (storageAdapter !== 'local') throw new Error(`Unsupported POII_STORAGE_ADAPTER: ${storageAdapter}`);
  const auth = authSettings(env, identityAdapter); // #14 auth and tokens
  return {
    databaseUrl,
    port: Number(env.PORT ?? 3001),
    version: env.GIT_SHA ?? 'dev',
    identityAdapter,
    allowLocalOwnerRemote: env.POII_ALLOW_LOCAL_OWNER_REMOTE === 'true',
    ownerDisplayName: env.POII_OWNER_DISPLAY_NAME ?? 'Owner',
    auth, // #14 auth and tokens
    storageAdapter,
    storageLocalDir: env.POII_STORAGE_LOCAL_DIR ?? '.poii-storage',
    diskAlertPercent: numberEnv(env, 'POII_DISK_ALERT_PERCENT', DEFAULT_DISK_ALERT_PERCENT, 1, 100, false),
    metricsToken: metricsToken(env),
    errorTracking: errorTrackingSettings(env),
    jobs: { pollMs: numberEnv(env, 'POII_JOBS_POLL_MS', 1000, 50, 60_000) },
    uploads: {
      maxBytes: numberEnv(env, 'POII_UPLOAD_MAX_BYTES', DEFAULT_UPLOAD_MAX_BYTES, 1, 64 * 1024 ** 3),
      chunkSize: numberEnv(env, 'POII_UPLOAD_CHUNK_BYTES', DEFAULT_UPLOAD_CHUNK_SIZE, 64 * 1024, 32 * 1024 * 1024),
      expireHours: numberEnv(env, 'POII_UPLOAD_EXPIRE_HOURS', 24, 1, 24 * 30),
    },
    aiEnabled: env.POII_AI_ENABLED === 'true',
    webBaseUrl: env.WEB_BASE_URL ?? 'http://localhost:3000',
    ai: aiConfig(env), // #13 AI
    accesslobby: accessLobbySettings(env, identityAdapter), // #17 AccessLobby OIDC
    connector: connectorSettings(env, identityAdapter, auth.apiBaseUrl), // ADR-0015 §13 connector
  };
}

// #13 AI ----------------------------------------------------------------------------------------------
// AI execution settings (ADR-0007). A provider is available only when POII_AI_ENABLED=true and its key is
// set; otherwise the `off` adapter answers every AI endpoint with 503 ai_disabled. Caps are USD per
// provider per calendar month and per calendar day (UTC), enforced inside POII. These settings are the starting
// values: a cap the owner stored (PUT /v1/ai/caps, ADR-0015 §11) wins over them.
// ADR-0018 §2: one model per provider and tier. The task decides the tier (finding decisions: mid); these settings decide
// each tier's model. POII_AI_<PROVIDER>_MODEL keeps its name and meaning for finding decisions: it is the mid tier.
export type AiProviderSetting = 'anthropic' | 'openai';
export type AiTierSetting = 'small' | 'mid' | 'top';

export interface AiProviderSettings {
  apiKey: string | null;
  /** The model of each tier (ADR-0018 §2). A tier whose model has no price is unavailable; nothing moves to another. */
  models: Record<AiTierSetting, string>;
  monthlyCapUsd: number;
  /** ADR-0015 §11: the starting daily cap (USD 2 per provider, default, owner to confirm). */
  dailyCapUsd: number;
}

export interface AiSettings {
  defaultProvider: AiProviderSetting | null;
  anthropic: AiProviderSettings;
  openai: AiProviderSettings;
  /** Store the prompt text in the audit log (only ever for AI-allowed material). Default false: hash and ids only. */
  logRequestText: boolean;
  previewTtlSeconds: number;
  maxInputChars: number;
  maxOutputTokens: number;
  timeoutMs: number;
}

/** ADR-0018 §2: each provider's model per tier unless a setting names another (default, owner to confirm). */
export const AI_DEFAULT_MODELS: Record<AiProviderSetting, Record<AiTierSetting, string>> = TIER_DEFAULTS;

/** The settings naming each tier's model: `POII_AI_ANTHROPIC_MODEL_SMALL`, `POII_AI_ANTHROPIC_MODEL` (mid), `POII_AI_ANTHROPIC_MODEL_TOP`. */
export function aiModelSettingName(provider: AiProviderSetting, tier: AiTierSetting): string {
  return `POII_AI_${provider.toUpperCase()}_MODEL${tier === 'mid' ? '' : `_${tier.toUpperCase()}`}`;
}
/** ADR-0015 §11: the starting daily cap per provider, in USD (default, owner to confirm). */
export const AI_DEFAULT_DAILY_CAP_USD = 2;

/** POII_METRICS_TOKEN: unset or empty turns `GET /metrics` off; when set it must be long enough not to be guessed. */
export const MIN_METRICS_TOKEN_LENGTH = 32;

function metricsToken(env: NodeJS.ProcessEnv): string | null {
  const value = env.POII_METRICS_TOKEN;
  if (value === undefined || value === '') return null;
  // Sent in an HTTP header, so printable ASCII without spaces. The message never repeats the value.
  if (!/^[!-~]+$/.test(value) || value.length < MIN_METRICS_TOKEN_LENGTH || value.length > 512) {
    throw new Error(`POII_METRICS_TOKEN must be ${MIN_METRICS_TOKEN_LENGTH} to 512 printable characters without spaces`);
  }
  return value;
}

function numberEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number, integer = true): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`Invalid ${name}: expected ${integer ? 'an integer' : 'a number'} from ${min} to ${max}`);
  }
  return value;
}

export function aiConfig(env: NodeJS.ProcessEnv = process.env): AiSettings {
  const defaultProvider = env.POII_AI_PROVIDER_DEFAULT?.trim() || null;
  if (defaultProvider !== null && defaultProvider !== 'anthropic' && defaultProvider !== 'openai') {
    throw new Error(`Unsupported POII_AI_PROVIDER_DEFAULT: ${defaultProvider}`);
  }
  const key = (name: string) => env[name]?.trim() || null;
  const models = (provider: AiProviderSetting): Record<AiTierSetting, string> => {
    const model = (tier: AiTierSetting) => env[aiModelSettingName(provider, tier)]?.trim() || AI_DEFAULT_MODELS[provider][tier];
    return { small: model('small'), mid: model('mid'), top: model('top') };
  };
  return {
    defaultProvider,
    anthropic: {
      apiKey: key('ANTHROPIC_API_KEY'),
      models: models('anthropic'),
      monthlyCapUsd: numberEnv(env, 'POII_AI_MONTHLY_CAP_USD_ANTHROPIC', 20, 0, 100_000, false),
      dailyCapUsd: numberEnv(env, 'POII_AI_DAILY_CAP_USD_ANTHROPIC', AI_DEFAULT_DAILY_CAP_USD, 0, 100_000, false),
    },
    openai: {
      apiKey: key('OPENAI_API_KEY'),
      models: models('openai'),
      monthlyCapUsd: numberEnv(env, 'POII_AI_MONTHLY_CAP_USD_OPENAI', 30, 0, 100_000, false),
      dailyCapUsd: numberEnv(env, 'POII_AI_DAILY_CAP_USD_OPENAI', AI_DEFAULT_DAILY_CAP_USD, 0, 100_000, false),
    },
    logRequestText: env.POII_AI_LOG_REQUEST_TEXT === 'true',
    previewTtlSeconds: numberEnv(env, 'POII_AI_PREVIEW_TTL_SECONDS', 900, 10, 86_400),
    maxInputChars: numberEnv(env, 'POII_AI_MAX_INPUT_CHARS', 100_000, 100, 2_000_000),
    maxOutputTokens: numberEnv(env, 'POII_AI_MAX_OUTPUT_TOKENS', 8_000, 256, 128_000),
    timeoutMs: numberEnv(env, 'POII_AI_TIMEOUT_MS', 600_000, 1_000, 900_000),
  };
}
// end #13 AI ------------------------------------------------------------------------------------------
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

function authSettings(env: NodeJS.ProcessEnv, identityAdapter: string): AuthSettings {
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
  /** Confidential client only (client_secret_basic); unset = public client with PKCE (the contract's default profile). */
  clientSecret: string | undefined;
  /** AccessLobby API base URL; POII calls `${apiUrl}/v1/me` with the access token to obtain person.id. */
  apiUrl: string;
  /** Audience the access token must carry (contract: `accesslobby-api`). */
  apiAudience: string;
  /** Registered callback on the web origin. */
  redirectUri: string;
  /** Registered post-logout redirect on the web origin ("all connected apps" sign-out). */
  postLogoutRedirectUri: string;
  /** Requested scopes. POII uses only `sub` and the access token; email is never read (no email merge). */
  scopes: string[];
  /** Timeout for every server-side call to AccessLobby (discovery, token, JWKS, /v1/me). */
  httpTimeoutMs: number;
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
    if (clientId || apiUrl || env.POII_ACCESSLOBBY_CLIENT_SECRET) throw new Error('POII_ACCESSLOBBY_* is set but POII_ACCESSLOBBY_ISSUER is not');
    return null;
  }
  if (identityAdapter !== 'local-signin') {
    throw new Error('AccessLobby sign-in needs POII_IDENTITY_ADAPTER=local-signin: an AccessLobby identity is linked to the owner from a password session');
  }
  if (!clientId || !/^[A-Za-z0-9._-]{1,128}$/.test(clientId)) throw new Error('POII_ACCESSLOBBY_CLIENT_ID is required (letters, digits, ., _ or -)');
  if (!apiUrl) throw new Error('POII_ACCESSLOBBY_API_URL is required (the AccessLobby API that answers GET /v1/me)');
  const web = (env.WEB_BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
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
    scopes: ['openid'],
    httpTimeoutMs: numberEnv(env, 'POII_ACCESSLOBBY_TIMEOUT_MS', 5_000, 500, 60_000),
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
