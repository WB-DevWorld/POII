import { aiConfig, aiEnabledSetting, type AiSettings } from './ai/settings.js';
import {
  accessLobbySettings, authSettings, captureSettings, connectorSettings, identitySettings, metricsTokenSetting, webBaseUrlSetting, type AccessLobbySettings,
  type AuthSettings, type CaptureSettings, type ConnectorSettings,
} from './auth/settings.js';
import { errorTrackingSettings, type ErrorTrackingSettings } from './error-tracking/event.js';
import { refuseAgePrivateKeys } from './modules/backup/age-stage.js';

// The AI settings (#13) and the identity settings (#14, #17, the connector, the web app's address, the metrics bearer
// secret) live in files the release policy gates, so that a change to a cap, a limit, a session, a sign-in rule or a
// secret's rules waits for the owner; this file only composes them. Read them there, not here:
// apps/api/test/settings-gated.test.ts fails otherwise. Their names stay importable from here.
export {
  AI_DEFAULT_DAILY_CAP_USD, AI_DEFAULT_MODELS, aiConfig, aiModelSettingName,
  type AiProviderSetting, type AiProviderSettings, type AiSettings, type AiTierSetting,
} from './ai/settings.js';
export {
  ACCESSLOBBY_WEB_PATHS, accessLobbySettings, captureSettings, CONNECTOR_MCP_PATH, connectorSettings, MAX_PASSWORD_LENGTH, MIN_METRICS_TOKEN_LENGTH,
  MIN_PASSWORD_LENGTH, MIN_SESSION_SECRET_LENGTH, type AccessLobbySettings, type AuthSettings, type CaptureSettings, type ConnectorSettings,
} from './auth/settings.js';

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
  /**
   * Why AccessLobby sign-in is off although POII_ACCESSLOBBY_* is set, or null. Only the API server sets it
   * (`config(env, { accessLobby: 'off-when-refused' })` in main.ts): a refused AccessLobby setting then leaves
   * password sign-in working instead of keeping the whole API from starting. The words name the setting, never its value.
   */
  accesslobbyRefused: string | null;
  /** ADR-0015 §13: the connector (OAuth authorisation server and MCP endpoint). Null unless POII_CONNECTOR_ENABLED=true. */
  connector: ConnectorSettings | null;
  /** ADR-0026: saving chats from connected tools. Null unless POII_CAPTURE_ENABLED=true (every /v1/captures route is 404). */
  capture: CaptureSettings | null;
  /**
   * ADR-0027, "was this already ruled out, and why?": GET /v1/ruled-out and the tool poii_ruled_out. Off unless
   * POII_RULED_OUT_ENABLED=true; while off, the route does not exist (404) and the tool is not offered.
   */
  ruledOutEnabled: boolean;
  /** ADR-0027, KI-12: the list of what a deletion could not reach. */
  deletionReachEnabled: boolean;
  /** ADR-0027: whether a pack already given out is still current. */
  packCheckEnabled: boolean;
  /** ADR-0027: a context pack can carry a hand-over outline. */
  handOverEnabled: boolean;
  /** ADR-0027: a rejection may say what would reopen it. */
  reopenWhenEnabled: boolean;
  /** ADR-0027: a time may say how exact it is. */
  datePrecisionEnabled: boolean;
  /** ADR-0027: a record may say when it ended, and until when it is meant to hold. */
  recordEndEnabled: boolean;
  /**
   * POII_DELETIONS_LIST_ENABLED: deletions and never-send marks are also listed, by id, at the backup target, so that they
   * can be done again after a restore (docs/runbooks/deletions-list.md). Off unless true.
   */
  deletionsListEnabled: boolean;
  /** ADR-0017: how often the job runner looks for work. */
  jobs: { pollMs: number };
  /** ADR-0017: resumable uploads. */
  uploads: { maxBytes: number; chunkSize: number; expireHours: number };
  /**
   * ADR-0015 §8, search at size: the most passages holding the words of a search (and, separately, records) that one
   * search looks at and ranks (POII_SEARCH_RANK_LIMIT). When more hold them, the answer says `truncated: true`.
   * docs/runbooks/search-speed.md.
   */
  search: { rankLimit: number };
}

/** ADR-0017 defaults. A part of 8 MiB stays far below Cloudflare's 100 MB request limit. */
export const DEFAULT_UPLOAD_CHUNK_SIZE = 8 * 1024 * 1024;
export const DEFAULT_UPLOAD_MAX_BYTES = 4 * 1024 * 1024 * 1024;

/**
 * ADR-0015 §8 target (search p95 ≤ 500 ms with 2,000 sources and 1 GB of text): measured in
 * docs/release-one-status.md, row "Search". Ranking every match of a very common word took seconds there; 20,000
 * still missed the target, 10,000 just met it and 5,000 met it with room on a development machine.
 */
export const DEFAULT_SEARCH_RANK_LIMIT = 5_000;

/** ADR-0015 targets: alert at 75% disk. */
export const DEFAULT_DISK_ALERT_PERCENT = 75;

/**
 * `accessLobby: 'refuse'` (the default) stops the start on a wrong AccessLobby setting, as every other wrong setting
 * does. `'off-when-refused'` is for the API server alone: AccessLobby is an extra way in on top of password sign-in, so
 * a wrong value of it turns AccessLobby off, says so in the log and in /health/version, and the rest of POII starts.
 */
export type ConfigOptions = { accessLobby?: 'refuse' | 'off-when-refused' };

function accessLobbyOrRefusal(env: NodeJS.ProcessEnv, identityAdapter: string, options: ConfigOptions) {
  try {
    return { accesslobby: accessLobbySettings(env, identityAdapter), accesslobbyRefused: null };
  } catch (error) {
    if (options.accessLobby !== 'off-when-refused') throw error;
    const reason = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ event: 'config.accesslobby_refused', reason, effect: 'AccessLobby sign-in is off; password sign-in still works' }));
    return { accesslobby: null, accesslobbyRefused: reason };
  }
}

export function config(env: NodeJS.ProcessEnv = process.env, options: ConfigOptions = {}): Settings {
  // ADR-0015 §8: the server holds only the age key that locks backups. A private key in a backup setting stops the start.
  refuseAgePrivateKeys(env);
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('Missing DATABASE_URL');
  const { identityAdapter, allowLocalOwnerRemote, ownerDisplayName } = identitySettings(env); // ADR-0004, #14 auth and tokens
  const storageAdapter = env.POII_STORAGE_ADAPTER ?? 'local';
  if (storageAdapter !== 'local') throw new Error(`Unsupported POII_STORAGE_ADAPTER: ${storageAdapter}`);
  const auth = authSettings(env, identityAdapter); // #14 auth and tokens
  return {
    databaseUrl,
    port: Number(env.PORT ?? 3001),
    version: env.GIT_SHA ?? 'dev',
    identityAdapter,
    allowLocalOwnerRemote,
    ownerDisplayName,
    auth, // #14 auth and tokens
    storageAdapter,
    storageLocalDir: env.POII_STORAGE_LOCAL_DIR ?? '.poii-storage',
    diskAlertPercent: numberEnv(env, 'POII_DISK_ALERT_PERCENT', DEFAULT_DISK_ALERT_PERCENT, 1, 100, false),
    metricsToken: metricsTokenSetting(env), // ADR-0015 §8, read in auth/settings.ts
    errorTracking: errorTrackingSettings(env),
    jobs: { pollMs: numberEnv(env, 'POII_JOBS_POLL_MS', 1000, 50, 60_000) },
    uploads: {
      maxBytes: numberEnv(env, 'POII_UPLOAD_MAX_BYTES', DEFAULT_UPLOAD_MAX_BYTES, 1, 64 * 1024 ** 3),
      chunkSize: numberEnv(env, 'POII_UPLOAD_CHUNK_BYTES', DEFAULT_UPLOAD_CHUNK_SIZE, 64 * 1024, 32 * 1024 * 1024),
      expireHours: numberEnv(env, 'POII_UPLOAD_EXPIRE_HOURS', 24, 1, 24 * 30),
    },
    search: { rankLimit: numberEnv(env, 'POII_SEARCH_RANK_LIMIT', DEFAULT_SEARCH_RANK_LIMIT, 1, 10_000_000) },
    aiEnabled: aiEnabledSetting(env),
    webBaseUrl: webBaseUrlSetting(env), // ADR-0004, read in auth/settings.ts
    ai: aiConfig(env), // #13 AI
    ...accessLobbyOrRefusal(env, identityAdapter, options), // #17 AccessLobby OIDC
    connector: connectorSettings(env, identityAdapter, auth.apiBaseUrl), // ADR-0015 §13 connector
    capture: captureSettings(env), // ADR-0026, read in auth/settings.ts
    ruledOutEnabled: flagSetting(env, 'POII_RULED_OUT_ENABLED'),
    deletionReachEnabled: flagSetting(env, 'POII_DELETION_REACH_ENABLED'),
    packCheckEnabled: flagSetting(env, 'POII_PACK_CHECK_ENABLED'),
    handOverEnabled: flagSetting(env, 'POII_HAND_OVER_ENABLED'),
    reopenWhenEnabled: flagSetting(env, 'POII_REOPEN_WHEN_ENABLED'),
    datePrecisionEnabled: flagSetting(env, 'POII_DATE_PRECISION_ENABLED'),
    recordEndEnabled: flagSetting(env, 'POII_RECORD_END_ENABLED'),
    deletionsListEnabled: flagSetting(env, 'POII_DELETIONS_LIST_ENABLED'),
  };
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

/** A feature switch of ADR-0027: `true` turns it on; unset or `false` leaves it off; anything else stops the start. */
function flagSetting(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name];
  if (value === undefined || value === '' || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error(`${name} must be true or false`);
}
