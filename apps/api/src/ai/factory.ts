// #13 AI: chooses the AI-execution adapter from configuration. A provider is available only when
// POII_AI_ENABLED=true and its API key is set; each of its tiers (ADR-0018) only when the tier's model has a price
// (the cap needs one). With no available tier anywhere the `off` adapter answers every AI endpoint with 503 ai_disabled.
// One registration per provider and tier: the task picks the tier, the preview names it, and nothing ever moves a
// task to another tier or model by itself.
import { ANTHROPIC_ONE_SHOT_WRITES_CACHE, AnthropicAiExecution } from '../adapters/anthropic.ai-execution.js';
import { OffAiExecution } from '../adapters/off.ai-execution.js';
import { OPENAI_ONE_SHOT_WRITES_CACHE, OpenAiAiExecution } from '../adapters/openai.ai-execution.js';
import type { Settings } from '../config.js';
import type { Db } from '../db/client.js';
import type {
  AiExecutionPort, AiModelPricing, AiProviderClient, AiProviderName, AiProviderStatus, AiTask, AiTier, AiTierStatus, FetchLike,
} from '../ports/ai-execution.js';
import { aiProviderNames, aiTasks, aiTiers, TASK_DEFAULT_TIER, type AiLedgerTask } from '../ports/ai-execution.js';
import { perRequestMaxMicro } from './consent.js';
import { ASK_MAY_WRITE_CACHE, GatedAiExecution, type ProviderRegistration, type ProviderRegistrations } from './execution.js';
import { microToUsd, priceOf, type ModelPrice } from './pricing.js';
import { aiModelSettingName } from './settings.js';

const KEY_SETTING: Record<AiProviderName, string> = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY' };
/** Whether a one-shot request may write to the provider's cache (ADR-0018 §5: neither does). */
export const ONE_SHOT_WRITES_CACHE: Record<AiProviderName, boolean> = { anthropic: ANTHROPIC_ONE_SHOT_WRITES_CACHE, openai: OPENAI_ONE_SHOT_WRITES_CACHE };

/** A model's prices as GET /v1/ai/status lists them. */
export function pricingView(price: ModelPrice): AiModelPricing {
  const long = price.longContext;
  return {
    inputUsdPerMTok: price.inputUsdPerMTok,
    outputUsdPerMTok: price.outputUsdPerMTok,
    cacheWriteUsdPerMTok: price.cacheWriteUsdPerMTok,
    cacheReadUsdPerMTok: price.cacheReadUsdPerMTok,
    longContext: long
      ? {
        overInputTokens: long.overInputTokens, inputUsdPerMTok: long.inputUsdPerMTok, outputUsdPerMTok: long.outputUsdPerMTok,
        cacheWriteUsdPerMTok: long.cacheWriteUsdPerMTok, cacheReadUsdPerMTok: long.cacheReadUsdPerMTok,
      }
      : null,
  };
}

export function providerStatuses(settings: Settings, now: Date = new Date()): AiProviderStatus[] {
  return aiProviderNames.map(provider => {
    const s = settings.ai[provider];
    const off = !settings.aiEnabled ? 'POII_AI_ENABLED is not true' : !s.apiKey ? `${KEY_SETTING[provider]} is not set` : null;
    const tiers: AiTierStatus[] = aiTiers.map(tier => {
      const model = s.models[tier];
      const price = priceOf(provider, model, now);
      const reason = off ?? (price ? null
        : `model ${model} (${aiModelSettingName(provider, tier)}) is not in the price table, so the cap cannot be enforced`);
      // ADR-0019 §5: the most one request can cost at this model within POII's limits on input and output, per task
      // (ADR-0021: organising's requests carry a vocabulary too; ADR-0020 §7: an Ask POII request may write to the cache);
      // `perRequestMaxUsd` is finding decisions', as before.
      const writes = (task: AiTask) => (task === 'ask' ? ASK_MAY_WRITE_CACHE : ONE_SHOT_WRITES_CACHE[provider]);
      const perTask = (task: AiTask) => (price ? microToUsd(perRequestMaxMicro(price, settings.ai, writes(task), task)) : null);
      // "Work with a model" (ADR-0024 §4) is bounded per round and by the chat's turn limit, not per request: no figure here.
      const perRequestMaxUsdByTask = { ...Object.fromEntries(aiTasks.map(task => [task, perTask(task)])), work: null } as Record<AiLedgerTask, number | null>;
      return {
        tier, model, available: reason === null, reason, pricing: price ? pricingView(price) : null,
        perRequestMaxUsd: perRequestMaxUsdByTask.find_decisions, perRequestMaxUsdByTask,
      };
    });
    // `model` and `pricing` describe finding decisions' own tier, as they did before tiers existed.
    const own = tiers.find(t => t.tier === TASK_DEFAULT_TIER.find_decisions)!;
    const configured = tiers.some(t => t.available);
    return {
      provider,
      configured,
      model: own.model,
      reason: configured ? null : off ?? tiers.map(t => t.reason).join('; '),
      monthlyCapUsd: s.monthlyCapUsd,
      dailyCapUsd: s.dailyCapUsd,
      pricing: own.pricing ? { inputUsdPerMTok: own.pricing.inputUsdPerMTok, outputUsdPerMTok: own.pricing.outputUsdPerMTok } : null,
      tiers,
    };
  });
}

/** Builds a provider client for one model; tests pass their own (with a stub fetch). Called only inside execute. */
export type ClientFactory = (provider: AiProviderName, model: string, apiKey: string) => AiProviderClient;

export const providerClient = (fetchImpl: FetchLike): ClientFactory => (provider, model, apiKey) => provider === 'anthropic'
  ? new AnthropicAiExecution({ apiKey, model, fetch: fetchImpl })
  : new OpenAiAiExecution({ apiKey, model, fetch: fetchImpl });

/** One registration per provider and available tier (ADR-0018 §2). */
export function buildRegistrations(
  settings: Settings, statuses: AiProviderStatus[], makeClient: ClientFactory, now: Date = new Date(),
): ProviderRegistrations {
  const registrations: ProviderRegistrations = new Map();
  for (const status of statuses) {
    const apiKey = settings.ai[status.provider].apiKey;
    if (!status.configured || !apiKey) continue;
    const byTier = new Map<AiTier, ProviderRegistration>();
    for (const t of status.tiers) {
      const price = t.available ? priceOf(status.provider, t.model, now) : null;
      if (!price) continue;
      byTier.set(t.tier, {
        provider: status.provider,
        tier: t.tier,
        model: t.model,
        price,
        mayWriteCache: ONE_SHOT_WRITES_CACHE[status.provider],
        create: () => makeClient(status.provider, t.model, apiKey),
      });
    }
    if (byTier.size) registrations.set(status.provider, byTier);
  }
  return registrations;
}

export function createAiExecution(settings: Settings, db: Db, fetchImpl: FetchLike = (input, init) => fetch(input, init)): AiExecutionPort {
  if (!settings.aiEnabled) return new OffAiExecution();
  const statuses = providerStatuses(settings);
  const registrations = buildRegistrations(settings, statuses, providerClient(fetchImpl));
  if (!registrations.size) return new OffAiExecution();
  return new GatedAiExecution(db, settings, registrations, statuses);
}
