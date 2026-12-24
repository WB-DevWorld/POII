// AI settings, moved here from config.ts so that a change to them is gated as spending-and-caps (apps/api/src/ai/**):
// the caps, the limits, the models and the request-text log decide what POII spends and what it keeps. config.ts
// composes them into Settings and re-exports these names; apps/api/test/settings-gated.test.ts fails when an AI setting
// is read anywhere the release policy does not gate as spending-and-caps.
import { TIER_DEFAULTS } from './pricing.js';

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
  /**
   * ADR-0020 §6: how long an Ask POII turn waits for the provider (a person waits on the page). Finding decisions keeps
   * `timeoutMs`. Default 120 seconds (default, owner to confirm).
   */
  askTimeoutMs: number;
  /** ADR-0024 §4: the limits of one turn of "Work with a model" (defaults, owner to confirm). */
  work: AiWorkSettings;
  /**
   * ADR-0029: turning meeting recordings into text. Off (`provider` null) unless POII_AI_TRANSCRIPTION_PROVIDER names a
   * provider; it then uses that provider's key and stays under that provider's caps.
   */
  transcription: { provider: 'openai' | null; model: string; maxMinutes: number; timeoutMs: number };
}

/**
 * ADR-0024 §2 and §4, "Work with a model": the limits of one turn (defaults, owner to confirm). Output per call stays
 * `maxOutputTokens` and the time per call `askTimeoutMs`; `POII_AI_MAX_INPUT_CHARS` stays the first mode's limit.
 */
export interface AiWorkSettings {
  /** Provider calls per turn: up to `maxRounds - 1` replies that ask to read, then the answer (`POII_AI_WORK_MAX_ROUNDS`, 5). */
  maxRounds: number;
  /** Read requests per turn, served or refused, all kinds (`POII_AI_WORK_MAX_REQUESTS`, 12). */
  maxRequests: number;
  /** Characters one read sends at most (`POII_AI_WORK_MAX_READ_CHARS`, 250,000). */
  maxReadChars: number;
  /** Characters one request holds at most, history included (`POII_AI_WORK_MAX_INPUT_CHARS`, 500,000). */
  maxInputChars: number;
  /** A new chat's turn limit in USD when the person names none (`POII_AI_WORK_TURN_LIMIT_USD`, 1.00, at every tier). */
  turnLimitUsd: number;
}

/** ADR-0018 §2: each provider's model per tier unless a setting names another (default, owner to confirm). */
export const AI_DEFAULT_MODELS: Record<AiProviderSetting, Record<AiTierSetting, string>> = TIER_DEFAULTS;

/** The settings naming each tier's model: `POII_AI_ANTHROPIC_MODEL_SMALL`, `POII_AI_ANTHROPIC_MODEL` (mid), `POII_AI_ANTHROPIC_MODEL_TOP`. */
export function aiModelSettingName(provider: AiProviderSetting, tier: AiTierSetting): string {
  return `POII_AI_${provider.toUpperCase()}_MODEL${tier === 'mid' ? '' : `_${tier.toUpperCase()}`}`;
}
/** ADR-0015 §11: the starting daily cap per provider, in USD (default, owner to confirm). */
export const AI_DEFAULT_DAILY_CAP_USD = 2;

/**
 * ADR-0018 §6: a stored result (`ai_result`) is offered for 90 days after the provider answered, and the daily sweep
 * removes it then (default, owner to confirm). Constants, not settings: changing them is a gated change here.
 */
export const AI_RESULT_KEEP_DAYS = 90;
/** How often the API removes expired stored results: once a day, and once when it starts. */
export const AI_RESULT_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** `Settings.aiEnabled`: AI execution is off unless POII_AI_ENABLED is exactly `true`. */
export function aiEnabledSetting(env: NodeJS.ProcessEnv): boolean {
  return env.POII_AI_ENABLED === 'true';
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
  const transcriptionProvider = env.POII_AI_TRANSCRIPTION_PROVIDER?.trim() || 'off';
  if (transcriptionProvider !== 'off' && transcriptionProvider !== 'openai') {
    throw new Error('Unsupported POII_AI_TRANSCRIPTION_PROVIDER: expected off or openai');
  }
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
    askTimeoutMs: numberEnv(env, 'POII_AI_ASK_TIMEOUT_MS', 120_000, 1_000, 900_000),
    work: {
      // The rounds' upper bound leaves room in `chat_round.round_no` (1 to 20) for the turn's attempts (ADR-0024 §4).
      maxRounds: numberEnv(env, 'POII_AI_WORK_MAX_ROUNDS', 5, 2, 10),
      maxRequests: numberEnv(env, 'POII_AI_WORK_MAX_REQUESTS', 12, 1, 100),
      maxReadChars: numberEnv(env, 'POII_AI_WORK_MAX_READ_CHARS', 250_000, 1_000, 2_000_000),
      maxInputChars: numberEnv(env, 'POII_AI_WORK_MAX_INPUT_CHARS', 500_000, 10_000, 4_000_000),
      // Whole cents, at most the highest daily cap a person may set (CHAT_WORK_TURN_LIMIT_MAX_USD).
      turnLimitUsd: Math.round(numberEnv(env, 'POII_AI_WORK_TURN_LIMIT_USD', 1, 0.01, 100, false) * 100) / 100,
    },
    transcription: {
      provider: transcriptionProvider === 'openai' ? 'openai' : null,
      model: env.POII_AI_TRANSCRIPTION_MODEL?.trim() || 'gpt-transcribe',
      maxMinutes: numberEnv(env, 'POII_AI_TRANSCRIPTION_MAX_MINUTES', 120, 1, 600),
      // Below the web app's own limit for a call it forwards, so a slow provider is reported by POII.
      timeoutMs: 60_000,
    },
  };
}
// end #13 AI ------------------------------------------------------------------------------------------
