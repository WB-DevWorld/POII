// ADR-0015 §11: the words and figures for AI spending, shared by the AI page (the cost of every reply and the warning
// before sending) and the AI spending page (/settings/ai: the limits, what was spent, and changing a limit). Pure and
// unit-tested (test/ai-spending.test.ts). "Cap" is the API's word; people read "limit" (ADR-0014).
import type { AiCapPeriod, AiCapView, AiConsentCost, AiOrganiseCost, AiProvider, AiReplyCost, AiTier } from '@poii/contracts';
import type { Problem } from './api';
import { formatDay, formatTime } from './format';
import { aiTierTerms, labelOf } from './labels';

export const PROVIDER_LABEL: Record<AiProvider, string> = { anthropic: 'Anthropic', openai: 'OpenAI' };

/** A provider's name for people; anything unknown as it is. */
export const providerLabel = (provider: string): string => PROVIDER_LABEL[provider as AiProvider] ?? provider;

/** USD with enough precision for small AI costs: $0.0156, $1.25, $20.00, $1,000.00. */
export function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value !== 0 && Math.abs(value) < 1) return `$${value.toFixed(4)}`;
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A list price in USD per million tokens, to the thousandth where it has one: $2.50, $0.125, $0.01. */
export function formatRate(usdPerMTok: number): string {
  if (!Number.isFinite(usdPerMTok)) return '—';
  return `$${usdPerMTok.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;
}

/**
 * ADR-0018 §4: cost figures say which price table they used, as the date its prices were read: "prices as of 3 Dec 2026".
 * `priceVersion` is that date (YYYY-MM-DD), from the API.
 */
export const pricesAsOf = (priceVersion: string): string => `prices as of ${formatDay(priceVersion)}`;

/** A tier of AI model for people (ADR-0018 §1, labels.ts): "Quick", "Standard", "Most capable". */
export const tierLabel = (tier: string): string => labelOf(aiTierTerms, tier);

/** The tiers in their order, cheapest first. */
export const AI_TIERS = Object.keys(aiTierTerms) as AiTier[];

/**
 * ADR-0018 §3: the preview names its price against the task's own tier, "about twice the cost of Standard
 * (claude-sonnet-5-5, $0.0123)". Null when the preview uses the task's own tier, or that tier cannot be used.
 */
export function comparedWords(
  estimatedCostUsd: number,
  compared: { tier: AiTier; model: string; estimatedCostUsd: number } | null,
): string | null {
  if (!compared) return null;
  const other = `${tierLabel(compared.tier)} (${compared.model}, ${formatUsd(compared.estimatedCostUsd)})`;
  if (!(compared.estimatedCostUsd > 0)) return `${tierLabel(compared.tier)} would cost ${formatUsd(compared.estimatedCostUsd)} (${compared.model})`;
  const ratio = estimatedCostUsd / compared.estimatedCostUsd;
  if (ratio >= 0.95 && ratio < 1.05) return `about the same as ${other}`;
  if (ratio < 0.95) return `about ${Math.max(1, Math.round(ratio * 100))}% of the cost of ${other}`;
  const times = ratio >= 10 ? Math.round(ratio) : Math.round(ratio * 10) / 10;
  return `about ${times === 2 ? 'twice' : `${times} times`} the cost of ${other}`;
}

/** "$1.98 of $2.00". */
export const leftOf = (remainingUsd: number, capUsd: number): string => `${formatUsd(remainingUsd)} of ${formatUsd(capUsd)}`;

const calls = (n: number) => `${n} AI call${n === 1 ? '' : 's'}`;

/** A reply's tokens as the API reports them: the whole input (cache reads included), the output, the cache reads. */
export type ReplyTokens = { inputTokens: number | null; outputTokens: number | null; cacheReadTokens?: number | null };

/**
 * How a reply's cost was found, after its amount: the ledger counts reported usage, else the upper estimate. With the
 * price table's version, the words say which prices were used (ADR-0018 §4); tokens read from the provider's cache are
 * named, as they cost less than the rest of the input.
 */
export function costBasisWords(
  basis: AiReplyCost['basis'],
  provider: string,
  tokens?: ReplyTokens,
  priceVersion?: string,
): string {
  const atPrices = priceVersion ? `at the list ${pricesAsOf(priceVersion)}` : 'at the list price';
  switch (basis) {
    case 'reported': {
      const cached = tokens?.cacheReadTokens ? `, ${tokens.cacheReadTokens.toLocaleString('en-US')} of them read from the cache` : '';
      const counted = tokens && tokens.inputTokens !== null && tokens.outputTokens !== null
        ? ` (${tokens.inputTokens.toLocaleString('en-US')} tokens in${cached}, ${tokens.outputTokens.toLocaleString('en-US')} out)`
        : '';
      return `from the usage ${provider} reported${counted}, ${atPrices}`;
    }
    case 'estimate':
      return `an estimate: ${provider} reported no usage, so the most this call could cost is counted${priceVersion ? `, ${atPrices}` : ''}`;
    case 'not_billed':
      return `nothing is counted: ${provider} refused the request before working on it`;
  }
}

/** The running total of what the reply belongs to. Today that is always the source the AI read. */
export function totalWords(total: AiReplyCost['total']): string {
  const estimate = total.estimatedUsd > 0 ? `, of which ${formatUsd(total.estimatedUsd)} is an estimate` : '';
  return `${formatUsd(total.totalUsd)} over ${calls(total.calls)}${estimate}`;
}

/**
 * ADR-0019 §7: what one approval has counted so far (this call included) and what is left of its own spending limit:
 * "$0.0156 spent, of which $0.0050 is an estimate; $0.98 left of its limit of $1.00". An approval without a limit of
 * its own still stops at the daily and the monthly limit.
 */
export function consentSpendWords(consent: Pick<AiConsentCost, 'ceilingUsd' | 'spentUsd' | 'estimatedUsd' | 'remainingUsd'>): string {
  const estimate = consent.estimatedUsd > 0 ? `, of which ${formatUsd(consent.estimatedUsd)} is an estimate` : '';
  const left = consent.ceilingUsd === null
    ? 'it has no spending limit of its own; the daily and monthly limits still apply'
    : `${formatUsd(consent.remainingUsd ?? 0)} left of its limit of ${formatUsd(consent.ceilingUsd)}`;
  return `${formatUsd(consent.spentUsd)} spent${estimate}; ${left}`;
}

export type CostLine = { id: 'call' | 'consent' | 'total' | 'day' | 'month'; label: string; value: string };

/**
 * The cost shown under every AI reply (ADR-0015 §11): this reply (its cache reads and the prices' date, ADR-0018 §4),
 * under an approval what the approval has spent and what is left of its limit (ADR-0019 §7), the running total of the
 * source it read, and what is left today and this month with the provider that answered.
 */
export function replyCostLines(
  cost: AiReplyCost,
  provider: string,
  tokens?: ReplyTokens,
): CostLine[] {
  const name = providerLabel(provider);
  const counted = tokens ? { ...tokens, cacheReadTokens: cost.cacheReadTokens } : undefined;
  return [
    { id: 'call', label: 'This reply', value: `${formatUsd(cost.callUsd)}, ${costBasisWords(cost.basis, name, counted, cost.priceVersion)}` },
    ...(cost.consent ? [{ id: 'consent' as const, label: 'Under your approval', value: consentSpendWords(cost.consent) }] : []),
    { id: 'total', label: cost.total.kind === 'source' ? 'AI on this source so far' : 'This chat so far', value: totalWords(cost.total) },
    { id: 'day', label: `Left today with ${name}`, value: `${leftOf(cost.daily.remainingUsd, cost.daily.capUsd)}; starts again ${formatTime(cost.daily.resetsAt)}` },
    { id: 'month', label: `Left this month with ${name}`, value: `${leftOf(cost.monthly.remainingUsd, cost.monthly.capUsd)}; starts again ${formatTime(cost.monthly.resetsAt)}` },
  ];
}

/**
 * ADR-0021 §8 (ADR-0015's AI cost target): the cost of organising per 100 conversations over a period, and what it rests
 * on: "$0.18" and "2 conversations organised over 3 AI calls, $0.0036 in all, of which $0.0010 is an estimate". Calls
 * for conversations deleted since cannot be put to one, so they are named apart and left out of the figure.
 */
export function organiseCostWords(cost: AiOrganiseCost): { per100: string; basis: string; apart: string | null } {
  const apart = cost.deletedSources.requests > 0
    ? `Not in the figure: ${calls(cost.deletedSources.requests)} for conversations deleted since, ${formatUsd(cost.deletedSources.costUsd)}.`
    : null;
  if (cost.per100Usd === null) return { per100: 'Not known yet', basis: 'No conversation was sent for organising in this period.', apart };
  const estimate = cost.estimatedUsd > 0 ? `, of which ${formatUsd(cost.estimatedUsd)} is an estimate` : '';
  const conversations = `${cost.sources} conversation${cost.sources === 1 ? '' : 's'}`;
  return {
    per100: formatUsd(cost.per100Usd),
    basis: `${conversations} organised over ${calls(cost.requests)}, ${formatUsd(cost.costUsd)} in all${estimate}.`,
    apart,
  };
}

/** True when an estimate does not fit what is left (at the limit nothing more is sent). */
export function wouldExceedCap(estimatedCostUsd: number, remainingUsd: number): boolean {
  return remainingUsd <= 0 || estimatedCostUsd > remainingUsd;
}

/** Which limit sending a preview would go over, the month first as the API checks it; null when it fits both. */
export function capWarning(preview: { estimatedCostUsd: number; remainingCapUsd: number; remainingDailyCapUsd: number }): AiCapPeriod | null {
  if (wouldExceedCap(preview.estimatedCostUsd, preview.remainingCapUsd)) return 'monthly';
  if (wouldExceedCap(preview.estimatedCostUsd, preview.remainingDailyCapUsd)) return 'daily';
  return null;
}

export const PERIOD_LABEL: Record<AiCapPeriod, string> = { daily: 'daily', monthly: 'monthly' };

/** Where a limit comes from: the owner's change (with who and when), or the server setting. */
export function capSourceWords(cap: Pick<AiCapView, 'source' | 'settingCapUsd' | 'changedAt'>, changedBy: string | null): string {
  if (cap.source === 'setting') return 'the server setting';
  const who = changedBy ? `set by ${changedBy}` : 'set by the owner';
  return `${who}${cap.changedAt ? ` on ${formatTime(cap.changedAt)}` : ''} (server setting ${formatUsd(cap.settingCapUsd)})`;
}

// ----- changing a limit (PUT /v1/ai/caps) ----------------------------------------------------------------------------

export type CapChangeBody = { provider: AiProvider; period: AiCapPeriod; capUsd: number; currentPassword: string };

/** Whole cents from 0, as the API takes them: "5", "5.5", "5.50", "$5.50" or "1,000". */
const AMOUNT = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/;

/** An amount in US dollars and whole cents from 0, as typed ("5", "2.50", "$1,000"); null when it is not one. */
export function parseUsd(text: string): number | null {
  const amount = AMOUNT.exec(text.trim());
  return amount ? Number(`${amount[1]!.split(',').join('')}.${(amount[2] ?? '0').padEnd(2, '0')}`) : null;
}

/** The highest limit per period (the contracts' AI_CAP_MAX_USD, or `maxCapUsd` of GET /v1/ai/caps). */
export type CapBounds = Record<AiCapPeriod, number>;

/** The upper bounds in words: "$100.00 a day or $1,000.00 a month". */
export const boundsWords = (max: CapBounds): string => `${formatUsd(max.daily)} a day or ${formatUsd(max.monthly)} a month`;

/**
 * Reads the change form. The password is passed on to the API as typed (it is never trimmed, kept or shown); every
 * other field is checked here first, so a slip is explained before the password is sent anywhere.
 */
export function parseCapForm(fd: FormData, max: CapBounds): { ok: true; body: CapChangeBody } | { ok: false; message: string } {
  const text = (name: string) => {
    const value = fd.get(name);
    return typeof value === 'string' ? value : '';
  };
  const provider = text('provider');
  if (provider !== 'anthropic' && provider !== 'openai') return { ok: false, message: 'Choose Anthropic or OpenAI.' };
  const period = text('period');
  if (period !== 'daily' && period !== 'monthly') return { ok: false, message: 'Choose the daily or the monthly limit.' };
  const capUsd = parseUsd(text('capUsd'));
  if (capUsd === null) return { ok: false, message: `Give the new limit in US dollars and whole cents, for example 5 or 2.50, from $0 to ${boundsWords(max)}.` };
  if (capUsd > max[period]) {
    return { ok: false, message: `A ${PERIOD_LABEL[period]} limit is at most ${formatUsd(max[period])}: from $0 to ${boundsWords(max)}.` };
  }
  const currentPassword = text('currentPassword');
  if (!currentPassword) return { ok: false, message: 'Enter your password: changing a limit needs it again.' };
  if (currentPassword.length > 128) return { ok: false, message: 'That is not your password: a password has at most 128 characters.' };
  return { ok: true, body: { provider, period, capUsd, currentPassword } };
}

/** `details.retryAfterSeconds` of the API's 429 answer, when there is one. */
export function retryAfterOf(body: unknown): number | null {
  const details = (body as { details?: { retryAfterSeconds?: unknown } } | null)?.details;
  const seconds = details?.retryAfterSeconds;
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
}

/**
 * The API's refusals of a change in plain words. Nothing here ever carries the password: the API never echoes it,
 * and validation details are replaced by the bounds.
 */
export function capChangeProblem(problem: Problem, max: CapBounds, retryAfterSeconds: number | null = null): Problem {
  const plain = (message: string): Problem => ({ code: problem.code, message, ...(problem.requestId ? { requestId: problem.requestId } : {}) });
  switch (problem.code) {
    case 'wrong_password':
      return plain('That is not your password, so the limit was not changed. Enter the password you sign in with.');
    case 'rate_limited': {
      const wait = retryAfterSeconds ?? 10;
      return plain(`Too many wrong passwords in a short time, so the limit was not changed. Wait ${wait} second${wait === 1 ? '' : 's'}, then try again.`);
    }
    case 'caps_need_local_signin':
      return plain(NEEDS_SIGNIN);
    case 'validation_failed':
      return plain(`The limit was not changed: a limit is in US dollars and whole cents, from $0 to ${boundsWords(max)}.`);
    case 'role_not_allowed':
    case 'authority_required':
      return plain('Only the owner changes the limits. Nothing was changed.');
    default:
      return plain(problem.message);
  }
}

/**
 * Why the owner cannot change a limit here: under local-owner there is no password to enter again. In words (ADR-0014):
 * the setting names are for the owner and agents, under "Technical details" (CAP_SETTINGS, SIGNIN_SETTING).
 */
export const NEEDS_SIGNIN =
  'Changing a limit needs your password entered again, and this POII runs without sign-in, so there is no password to enter. ' +
  'The owner sets the limits in the server settings. Switch on POII’s own sign-in to change them here.';

/** The server settings that hold the limits, by name: shown under "Technical details" only. */
export const CAP_SETTINGS = [
  'POII_AI_DAILY_CAP_USD_ANTHROPIC',
  'POII_AI_DAILY_CAP_USD_OPENAI',
  'POII_AI_MONTHLY_CAP_USD_ANTHROPIC',
  'POII_AI_MONTHLY_CAP_USD_OPENAI',
] as const;

/** The server setting that switches on POII's own sign-in: shown under "Technical details" only. */
export const SIGNIN_SETTING = 'POII_IDENTITY_ADAPTER=local-signin';

/** The message after a change: "The Anthropic daily limit is now $5.00." */
export function changedWords(caps: AiCapView[], provider: AiProvider, period: AiCapPeriod): string {
  const cap = caps.find(c => c.provider === provider && c.period === period);
  return cap
    ? `The ${providerLabel(provider)} ${PERIOD_LABEL[period]} limit is now ${formatUsd(cap.capUsd)}${cap.capUsd === 0 ? ': AI with it is stopped for the period' : ''}.`
    : 'The limit was changed.';
}
