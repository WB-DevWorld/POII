// #13 AI price table (ADR-0007, ADR-0018 §4): the only price table, and the only code that turns tokens into money.
// The preview's estimate, the cap reservation, the settlement, the cost on every reply and GET /v1/ai/status all use it.
// A model that is not listed here cannot be used: the cap cannot be enforced without a price.
//
// USD per million tokens, standard processing, global (no data residency), no batch. Mirrored for people in
// docs/ai-models.md, which changes in the same PR; test/ai-models-doc.test.ts fails when the two disagree.
//
// Sources, read 2026-12-03 (PRICE_VERSION):
//   Anthropic: https://platform.claude.com/docs/en/about-claude/pricing
//   OpenAI:    https://developers.openai.com/api/docs/pricing
//
// "Cache write" is the price of writing a prefix to the provider's cache for its shortest lifetime (Anthropic 5 minutes,
// OpenAI 30 minutes), the only lifetime POII may use; "cache read" the price of reading it back. Batch and the longer
// cache lifetimes are left out until used (ADR-0018 §4).
//
// Money is counted exactly: a price in USD per million tokens is micro-USD per token, and every listed price is a whole
// number of thousandths of that (nano-USD per token), so costs are summed as integers and rounded up to micro-USD once.
import type { AiProviderName, AiTier, ReportedUsage } from '../ports/ai-execution.js';

/**
 * ADR-0018 §4: the price table's version, the date its prices were read from the providers' pages. Each preview and
 * each ledger row records it; a preview priced with another version is refused at execute (`preview_stale`), and a
 * ledger row keeps the cost it was settled at.
 */
export const PRICE_VERSION = '2026-12-03';

/** One set of rates, USD per million tokens. */
export interface Rates {
  inputUsdPerMTok: number;
  outputUsdPerMTok: number;
  /** Writing a prefix to the provider's cache, shortest lifetime (Anthropic 5 minutes, OpenAI 30 minutes). */
  cacheWriteUsdPerMTok: number;
  /** Reading a cached prefix back. */
  cacheReadUsdPerMTok: number;
}

export interface ModelPrice extends Rates {
  provider: AiProviderName;
  model: string;
  /**
   * Higher rates for the whole request once its whole input (cache reads and writes included) is above
   * `overInputTokens`: Haiku 5.5 above 100,000 tokens, OpenAI above 272,000.
   */
  longContext?: Rates & { overInputTokens: number };
  /**
   * The date the provider retires the model, where it gives one (YYYY-MM-DD). From that day the model cannot be used
   * and its tier is unavailable until the owner picks another model (ADR-0018 §4, step 4). None is set today: Anthropic
   * gives "not before" commitments only (docs/ai-models.md), and OpenAI lists none of these models as deprecated.
   */
  retiresOn?: string;
  /** The date this row was read (YYYY-MM-DD), and the page it was read from. */
  readOn: string;
  page: string;
}

const ANTHROPIC_PAGE = 'https://platform.claude.com/docs/en/about-claude/pricing';
const OPENAI_PAGE = 'https://developers.openai.com/api/docs/pricing';

/** Exact multiple of a price, in whole thousandths (so 1.2 × 1.5 is 1.8, never 1.7999999999999998). */
const times = (usdPerMTok: number, factor: number): number => Math.round(usdPerMTok * factor * 1000) / 1000;

const anthropic = (model: string, input: number, output: number, cacheWrite: number, cacheRead: number, extra: Partial<ModelPrice> = {}): ModelPrice => ({
  provider: 'anthropic', model, inputUsdPerMTok: input, outputUsdPerMTok: output, cacheWriteUsdPerMTok: cacheWrite, cacheReadUsdPerMTok: cacheRead,
  readOn: PRICE_VERSION, page: ANTHROPIC_PAGE, ...extra,
});

/** OpenAI: above 272,000 input tokens the whole request costs 2× input (and 2× the cache rates) and 1.5× output. */
const openai = (model: string, input: number, output: number, cacheWrite: number, cacheRead: number): ModelPrice => ({
  provider: 'openai', model, inputUsdPerMTok: input, outputUsdPerMTok: output, cacheWriteUsdPerMTok: cacheWrite, cacheReadUsdPerMTok: cacheRead,
  longContext: {
    overInputTokens: 272_000, inputUsdPerMTok: times(input, 2), outputUsdPerMTok: times(output, 1.5),
    cacheWriteUsdPerMTok: times(cacheWrite, 2), cacheReadUsdPerMTok: times(cacheRead, 2),
  },
  readOn: PRICE_VERSION, page: OPENAI_PAGE,
});

const table = (rows: ModelPrice[]): Record<string, ModelPrice> => Object.fromEntries(rows.map(row => [row.model, row]));

export const PRICES: Record<AiProviderName, Record<string, ModelPrice>> = {
  anthropic: table([
    anthropic('claude-fable-5-2', 8, 40, 10, 0.2),
    anthropic('claude-opus-5-5', 4, 20, 5, 0.2),
    anthropic('claude-sonnet-5-5', 2, 10, 2.5, 0.1),
    anthropic('claude-haiku-5-5', 0.1, 0.5, 0.125, 0.01, {
      longContext: { overInputTokens: 100_000, inputUsdPerMTok: 0.5, outputUsdPerMTok: 2.5, cacheWriteUsdPerMTok: 0.625, cacheReadUsdPerMTok: 0.05 },
    }),
    anthropic('claude-fable-5-1', 10, 50, 12.5, 0.25),
    anthropic('claude-opus-5', 5, 25, 6.25, 0.5),
    anthropic('claude-sonnet-5', 2, 10, 2.5, 0.2),
    anthropic('claude-haiku-4-5', 1, 5, 1.25, 0.1),
  ]),
  openai: table([
    openai('gpt-6.2-astra', 8, 40, 10, 0.4),
    openai('gpt-6.2-sol', 2, 10, 2.5, 0.1),
    openai('gpt-6.1-sol', 2, 10, 2.5, 0.1),
    openai('gpt-6.1-terra', 1, 5, 1.25, 0.05),
    openai('gpt-6-astra', 10, 50, 12.5, 1),
    openai('gpt-6-sol', 2, 10, 2.5, 0.2),
    openai('gpt-6-luna', 0.1, 0.5, 0.125, 0.01),
    openai('gpt-5.6-sol', 5, 30, 6.25, 0.5),
    openai('gpt-5.6-terra', 2, 12, 2.5, 0.2),
    openai('gpt-5.6-luna', 0.2, 1.2, 0.25, 0.02),
  ]),
};

/**
 * ADR-0018 §2: the model of each tier, per provider, unless a setting names another (POII_AI_<PROVIDER>_MODEL_SMALL,
 * POII_AI_<PROVIDER>_MODEL for mid, POII_AI_<PROVIDER>_MODEL_TOP). Default, owner to confirm.
 */
export const TIER_DEFAULTS: Record<AiProviderName, Record<AiTier, string>> = {
  anthropic: { small: 'claude-haiku-5-5', mid: 'claude-sonnet-5-5', top: 'claude-opus-5-5' },
  openai: { small: 'gpt-6-luna', mid: 'gpt-6.2-sol', top: 'gpt-6.2-astra' },
};

/** The model's price, or null when it is not in the table or past its retirement date (then it cannot be used). */
export function priceOf(provider: AiProviderName, model: string, now: Date = new Date()): ModelPrice | null {
  const price = PRICES[provider][model];
  if (!price) return null;
  if (price.retiresOn && now.toISOString().slice(0, 10) >= price.retiresOn) return null;
  return price;
}

/**
 * Tokens of one call, as the provider reported them (ports/ai-execution.ts): the whole input with its cached parts.
 * When the provider did not say how much it wrote to its cache, everything not read from it is settled at the write
 * price (ADR-0018 §4).
 */
export type TokenUsage = ReportedUsage;

/** How one call's input splits into the parts priced separately; `cacheWriteTokens` is what was settled at the write price. */
export interface SettledSplit {
  uncachedInputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

/** The parts of a reported usage, each priced at its own rate. Unknown writes count as writes; nothing is negative. */
export function splitUsage(usage: TokenUsage): SettledSplit {
  const input = Math.max(0, usage.inputTokens);
  const cacheReadTokens = Math.min(input, Math.max(0, usage.cacheReadTokens));
  const cacheWriteTokens = usage.cacheWriteTokens === null
    ? input - cacheReadTokens
    : Math.min(input - cacheReadTokens, Math.max(0, usage.cacheWriteTokens));
  return { uncachedInputTokens: input - cacheReadTokens - cacheWriteTokens, cacheWriteTokens, cacheReadTokens, outputTokens: Math.max(0, usage.outputTokens) };
}

/** USD per million tokens as nano-USD per token, exactly (every listed price is a whole number of thousandths). */
const nano = (usdPerMTok: number): number => Math.round(usdPerMTok * 1000);

/** The rates that apply to a request with this whole input: the long-prompt rates above the model's threshold. */
export function ratesFor(price: ModelPrice, wholeInputTokens: number): Rates {
  return price.longContext && wholeInputTokens > price.longContext.overInputTokens ? price.longContext : price;
}

/**
 * Cost in micro-USD (integer, rounded up) of one call (ADR-0018 §4): uncached input × input price + cache writes × write
 * price + cache reads × read price + output × output price, at the long-prompt rates when the whole input (cached
 * tokens included) is above the threshold.
 */
export function settleMicroUsd(price: ModelPrice, usage: TokenUsage): number {
  const split = splitUsage(usage);
  const whole = split.uncachedInputTokens + split.cacheWriteTokens + split.cacheReadTokens;
  const r = ratesFor(price, whole);
  const nanoUsd = split.uncachedInputTokens * nano(r.inputUsdPerMTok)
    + split.cacheWriteTokens * nano(r.cacheWriteUsdPerMTok)
    + split.cacheReadTokens * nano(r.cacheReadUsdPerMTok)
    + split.outputTokens * nano(r.outputUsdPerMTok);
  return Math.ceil(nanoUsd / 1000);
}

/** Cost in micro-USD of plain input and output tokens (nothing cached), as `settleMicroUsd` prices them. */
export function costMicroUsd(price: ModelPrice, inputTokens: number, outputTokens: number): number {
  return settleMicroUsd(price, { inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 });
}

/**
 * The upper estimate reserved before a call (ADR-0018 §4): the estimated input at the write price when the request may
 * write to a provider's cache (at the input price otherwise), plus the whole output limit. No cache read is assumed.
 */
export function reservationMicroUsd(price: ModelPrice, inputTokensEstimate: number, maxOutputTokens: number, mayWriteCache: boolean): number {
  return settleMicroUsd(price, {
    inputTokens: inputTokensEstimate, outputTokens: maxOutputTokens, cacheReadTokens: 0, cacheWriteTokens: mayWriteCache ? inputTokensEstimate : 0,
  });
}

export const microToUsd = (micro: number): number => Math.round(micro) / 1_000_000;
export const usdToMicro = (usd: number): number => Math.round(usd * 1_000_000);

/**
 * Local input-token estimate. Nothing is sent to a provider before execute, so no provider tokenizer is used.
 *
 * Re-checked for ADR-0018: one token per three UTF-8 bytes overestimated the older tokenizers (about four characters
 * of English per token), but Anthropic says its tokenizer from Claude 4.7 on produces about 30% more tokens for the
 * same text, so English now comes to about three bytes per token or fewer, and a third of the bytes no longer covers
 * it. One token per two UTF-8 bytes stays above that for English and code, and for most other scripts (a Chinese or
 * Japanese character is three bytes); OpenAI's tokenizers produce fewer tokens still. A fixed allowance covers the
 * output schema and the message framing. The estimate only sizes the reservation: the cost settled is the provider's
 * reported usage.
 */
export function estimateInputTokens(promptText: string): number {
  return estimateInputTokensOfBytes(Buffer.byteLength(promptText, 'utf8'));
}

/** estimateInputTokens for a text of this many UTF-8 bytes (ADR-0021: a run sizes its requests without building each text). */
export function estimateInputTokensOfBytes(bytes: number): number {
  return Math.ceil(bytes / 2) + 400;
}

/** The most UTF-8 bytes a text can have for its estimate to stay at or under `tokens` (a part under a long-prompt threshold). */
export function maxBytesUnder(tokens: number): number {
  return 2 * (tokens - 400);
}
