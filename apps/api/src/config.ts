import { aiConfig, aiEnabledSetting, type AiSettings } from './ai/settings.js';
import {
  accessLobbySettings, authSettings, captureSettings, connectorSettings, identitySettings, metricsTokenSetting, webBaseUrlSetting, type AccessLobbySettings,
  type AuthSettings, type CaptureSettings, type ConnectorSettings,
} from './auth/settings.js';
import type { DbLimits } from './db/client.js';
import { errorTrackingSettings, type ErrorTrackingSettings } from './error-tracking/event.js';
import { readingLimitsFromEnv, type ReadingLimits } from './file-reading/limits.js';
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
  /** How long PostgreSQL lets request work run (POII_DB_*_MS; 0 turns one off). Jobs and other long work have no limit: db/long-work.ts. */
  dbLimits: DbLimits;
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
  /** ADR-0017: how often the job runner looks for work. */
  jobs: { pollMs: number };
  /** ADR-0017: resumable uploads. */
  uploads: { maxBytes: number; chunkSize: number; expireHours: number };
  /**
   * ADR-0025 §8, files that are not text (each a setting; defaults, owner to confirm). `maxOriginalBytes`: the largest
   * file kept as a source (POII_FILE_MAX_BYTES, 200 MB; exports for the import library keep the upload limit). `reading`:
   * the limits on reading one file in the reading child (POII_FILE_READ_*, file-reading/limits.ts).
   */
  files: { maxOriginalBytes: number; reading: ReadingLimits };
  /**
   * ADR-0015 §8, search at size: the most passages holding the words of a search (and, separately, records) that one
   * search looks at and ranks (POII_SEARCH_RANK_LIMIT). When more hold them, the answer says `truncated: true`.
   * docs/runbooks/search-speed.md.
   */
  search: { rankLimit: number };
}

/**
 * Request work in the database, measured with the largest text one request may bring (20 MB, on a development machine):
 * its longest single statement took 2.1 s, and its transaction, which other writes to that source wait for, 21 s. So one
 * statement may take 30 s, one wait for a lock 25 s (a statement's time includes its wait, so this one ends first), and
 * a transaction may stay open with nothing running for 60 s. All stay below the 100 seconds after which a proxy gives up
 * on a request. The routes that store such a text, and other long work, have no limit (common/long-database-work.ts).
 */
export const DEFAULT_DB_LIMITS: DbLimits = { statementMs: 30_000, lockMs: 25_000, idleTransactionMs: 60_000 };
const DB_LIMIT_MAX_MS = 60 * 60_000;

/** ADR-0017 defaults. A part of 8 MiB stays far below Cloudflare's 100 MB request limit. */
export const DEFAULT_UPLOAD_CHUNK_SIZE = 8 * 1024 * 1024;
export const DEFAULT_UPLOAD_MAX_BYTES = 4 * 1024 * 1024 * 1024;
/** ADR-0025 §8: the largest file kept as a source (default, owner to confirm). */
export const DEFAULT_FILE_MAX_BYTES = 200 * 1024 * 1024;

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
    dbLimits: {
      statementMs: numberEnv(env, 'POII_DB_STATEMENT_TIMEOUT_MS', DEFAULT_DB_LIMITS.statementMs, 0, DB_LIMIT_MAX_MS),
      lockMs: numberEnv(env, 'POII_DB_LOCK_TIMEOUT_MS', DEFAULT_DB_LIMITS.lockMs, 0, DB_LIMIT_MAX_MS),
      idleTransactionMs: numberEnv(env, 'POII_DB_IDLE_TRANSACTION_TIMEOUT_MS', DEFAULT_DB_LIMITS.idleTransactionMs, 0, DB_LIMIT_MAX_MS),
    },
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
    files: {
      maxOriginalBytes: numberEnv(env, 'POII_FILE_MAX_BYTES', DEFAULT_FILE_MAX_BYTES, 1, 2 * 1024 ** 3 - 1),
      reading: readingLimitsFromEnv(env),
    },
    search: { rankLimit: numberEnv(env, 'POII_SEARCH_RANK_LIMIT', DEFAULT_SEARCH_RANK_LIMIT, 1, 10_000_000) },
    aiEnabled: aiEnabledSetting(env),
    webBaseUrl: webBaseUrlSetting(env), // ADR-0004, read in auth/settings.ts
    ai: aiConfig(env), // #13 AI
    ...accessLobbyOrRefusal(env, identityAdapter, options), // #17 AccessLobby OIDC
    connector: connectorSettings(env, identityAdapter, auth.apiBaseUrl), // ADR-0015 §13 connector
    capture: captureSettings(env), // ADR-0026, read in auth/settings.ts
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
