import { aiConfig, aiEnabledSetting, type AiSettings } from './ai/settings.js';
import {
  accessLobbySettings, auditLogSetting, authSettings, captureSettings, connectorAppsSettings, connectorSettings, identitySettings, metricsTokenSetting, teamAdminSetting,
  teamSignInSetting, webBaseUrlSetting, workAppsEnabled, type AccessLobbySettings, type AuthSettings, type CaptureSettings, type ConnectorAppsSettings,
  type ConnectorSettings,
} from './auth/settings.js';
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
  /** ADR-0016 §4: the audit log can be read and exported (POII_AUDIT_LOG_ENABLED=true). */
  auditLog: boolean;
  /** ADR-0016 Amendment 1, part B: the admin role and the Team admin page (POII_TEAM_ADMIN_ENABLED=true). */
  teamAdmin: boolean;
  /** ADR-0016 Amendment 1, part C: invited people sign in with AccessLobby too; needs `accesslobby`. */
  teamSignIn: boolean;
  /** ADR-0027: apps POII reads from. Null, and every route of theirs 404, unless POII_WORK_APPS_ENABLED=true and the encryption key is right. */
  connectorApps: ConnectorAppsSettings | null;
  /** Why work apps are off although they are switched on, or null; as accesslobbyRefused, the setting's name, never its value. */
  connectorAppsRefused: string | null;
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
  /**
   * Checking records again (owner request 2026-12-23): review outcomes, review dates and the list of records due for
   * a check. Off unless POII_REVIEWS_ENABLED=true; while off, none of its routes exists (404).
   */
  reviewsEnabled: boolean;
  /**
   * Group proposals and votes (owner request 2026-12-23). Off unless POII_VOTES_ENABLED=true; while off, none of its
   * routes exists (404).
   */
  votesEnabled: boolean;
  /**
   * The view of how records relate (owner request 2026-12-23): replacements, shared sources and shared labels around
   * one record. Off unless POII_RELATED_RECORDS_ENABLED=true; while off, its route does not exist (404).
   */
  relatedRecordsEnabled: boolean;
  /**
   * ADR-0028 search by meaning, switched on by POII_MEANING_SEARCH_ENABLED (ADR-0027: off by default). Off: nothing is
   * fetched, read or kept, and no search differs. On: a small model on this server, fetched once into the storage directory.
   */
  meaningSearch: boolean;
  /** ADR-0029: meetings (transcripts, and recordings once a transcription provider is set). Off unless POII_MEETINGS_ENABLED=true. */
  meetingsEnabled: boolean;
  /** ADR-0029: past chats sent by scripts/poii-past-chats.mjs. Off unless POII_PAST_CHATS_ENABLED=true. */
  pastChatsEnabled: boolean;
}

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

/** ADR-0027 §2: a feature beyond release one is off when unset or `false`, on when `true`; anything else stops the start. */
function featureSetting(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name]?.trim() || 'false';
  if (value !== 'true' && value !== 'false') throw new Error(`Invalid ${name}: expected true or false`);
  return value === 'true';
}

/** ADR-0027: a missing or wrong work-apps key turns work apps off and says so; it never keeps POII from starting. */
function connectorAppsOrRefusal(env: NodeJS.ProcessEnv) {
  workAppsEnabled(env); // Outside the try: a value that is neither true nor false stops the start, as ADR-0027 §2 says.
  try {
    return { connectorApps: connectorAppsSettings(env), connectorAppsRefused: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ event: 'config.connector_apps_refused', reason, effect: 'Work apps are off; everything else works' }));
    return { connectorApps: null, connectorAppsRefused: reason };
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
    files: {
      maxOriginalBytes: numberEnv(env, 'POII_FILE_MAX_BYTES', DEFAULT_FILE_MAX_BYTES, 1, 2 * 1024 ** 3 - 1),
      reading: readingLimitsFromEnv(env),
    },
    search: { rankLimit: numberEnv(env, 'POII_SEARCH_RANK_LIMIT', DEFAULT_SEARCH_RANK_LIMIT, 1, 10_000_000) },
    meaningSearch: meaningSearchSetting(env),
    meetingsEnabled: featureSetting(env, 'POII_MEETINGS_ENABLED'),
    pastChatsEnabled: featureSetting(env, 'POII_PAST_CHATS_ENABLED'),
    aiEnabled: aiEnabledSetting(env),
    reviewsEnabled: reviewsEnabledSetting(env),
    votesEnabled: flagSetting(env, 'POII_VOTES_ENABLED'),
    relatedRecordsEnabled: flagSetting(env, 'POII_RELATED_RECORDS_ENABLED'),
    webBaseUrl: webBaseUrlSetting(env), // ADR-0004, read in auth/settings.ts
    ai: aiConfig(env), // #13 AI
    ...accessLobbyOrRefusal(env, identityAdapter, options), // #17 AccessLobby OIDC
    connector: connectorSettings(env, identityAdapter, auth.apiBaseUrl), // ADR-0015 §13 connector
    capture: captureSettings(env), // ADR-0026, read in auth/settings.ts
    auditLog: auditLogSetting(env), // ADR-0016 §4, read in auth/settings.ts
    teamSignIn: teamSignInSetting(env), // ADR-0016 Amendment 1, part C, read in auth/settings.ts
    teamAdmin: teamAdminSetting(env), // ADR-0016 Amendment 1, part B, read in auth/settings.ts
    ...connectorAppsOrRefusal(env), // ADR-0027 work apps
  };
}

function meaningSearchSetting(env: NodeJS.ProcessEnv): boolean {
  const value = env.POII_MEANING_SEARCH_ENABLED?.trim() || 'false';
  if (value !== 'true' && value !== 'false') throw new Error('Invalid POII_MEANING_SEARCH_ENABLED: expected true or false');
  return value === 'true';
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

/** POII_REVIEWS_ENABLED: `true` turns checking records again on; unset or `false` leaves it off; anything else stops the start. */
function reviewsEnabledSetting(env: NodeJS.ProcessEnv): boolean {
  const value = env.POII_REVIEWS_ENABLED;
  if (value === undefined || value === '' || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error('POII_REVIEWS_ENABLED must be true or false');
}

/** A feature switch of ADR-0027: `true` turns it on; unset or `false` leaves it off; anything else stops the start. */
function flagSetting(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name];
  if (value === undefined || value === '' || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error(`${name} must be true or false`);
}
