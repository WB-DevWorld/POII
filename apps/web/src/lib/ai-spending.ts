// ADR-0015 §11: the words and figures for AI spending, shared by the AI page (the cost of every reply and the warning
// before sending) and the AI spending page (/settings/ai: the limits, what was spent, and changing a limit). Pure and
// unit-tested (test/ai-spending.test.ts). "Cap" is the API's word; people read "limit" (ADR-0014).
import type { AiCapPeriod, AiCapView, AiProvider, AiReplyCost } from '@poii/contracts';
import type { Problem } from './api';
import { formatTime } from './format';

export const PROVIDER_LABEL: Record<AiProvider, string> = { anthropic: 'Anthropic', openai: 'OpenAI' };

/** A provider's name for people; anything unknown as it is. */
export const providerLabel = (provider: string): string => PROVIDER_LABEL[provider as AiProvider] ?? provider;

/** USD with enough precision for small AI costs: $0.0156, $1.25, $20.00, $1,000.00. */
export function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value !== 0 && Math.abs(value) < 1) return `$${value.toFixed(4)}`;
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "$1.98 of $2.00". */
export const leftOf = (remainingUsd: number, capUsd: number): string => `${formatUsd(remainingUsd)} of ${formatUsd(capUsd)}`;

const calls = (n: number) => `${n} AI call${n === 1 ? '' : 's'}`;

/** How a reply's cost was found, after its amount: the ledger counts reported usage, else the upper estimate. */
export function costBasisWords(
  basis: AiReplyCost['basis'],
  provider: string,
  tokens?: { inputTokens: number | null; outputTokens: number | null },
): string {
  switch (basis) {
    case 'reported': {
      const counted = tokens && tokens.inputTokens !== null && tokens.outputTokens !== null
        ? ` (${tokens.inputTokens.toLocaleString('en-US')} tokens in, ${tokens.outputTokens.toLocaleString('en-US')} out)`
        : '';
      return `from the usage ${provider} reported${counted}, at the list price`;
    }
    case 'estimate':
      return `an estimate: ${provider} reported no usage, so the most this call could cost is counted`;
    case 'not_billed':
      return `nothing is counted: ${provider} refused the request before working on it`;
  }
}

/** The running total of what the reply belongs to. Today that is always the source the AI read. */
export function totalWords(total: AiReplyCost['total']): string {
  const estimate = total.estimatedUsd > 0 ? `, of which ${formatUsd(total.estimatedUsd)} is an estimate` : '';
  return `${formatUsd(total.totalUsd)} over ${calls(total.calls)}${estimate}`;
}

export type CostLine = { id: 'call' | 'total' | 'day' | 'month'; label: string; value: string };

/**
 * The cost shown under every AI reply (ADR-0015 §11): this reply, the running total of the source it read, and what is
 * left today and this month with the provider that answered.
 */
export function replyCostLines(
  cost: AiReplyCost,
  provider: string,
  tokens?: { inputTokens: number | null; outputTokens: number | null },
): CostLine[] {
  const name = providerLabel(provider);
  return [
    { id: 'call', label: 'This reply', value: `${formatUsd(cost.callUsd)}, ${costBasisWords(cost.basis, name, tokens)}` },
    { id: 'total', label: cost.total.kind === 'source' ? 'AI on this source so far' : 'So far', value: totalWords(cost.total) },
    { id: 'day', label: `Left today with ${name}`, value: `${leftOf(cost.daily.remainingUsd, cost.daily.capUsd)}; starts again ${formatTime(cost.daily.resetsAt)}` },
    { id: 'month', label: `Left this month with ${name}`, value: `${leftOf(cost.monthly.remainingUsd, cost.monthly.capUsd)}; starts again ${formatTime(cost.monthly.resetsAt)}` },
  ];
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
  const amount = AMOUNT.exec(text('capUsd').trim());
  if (!amount) return { ok: false, message: `Give the new limit in US dollars and whole cents, for example 5 or 2.50, from $0 to ${boundsWords(max)}.` };
  const capUsd = Number(`${amount[1]!.split(',').join('')}.${(amount[2] ?? '0').padEnd(2, '0')}`);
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

/** Why the owner cannot change a limit here: under local-owner there is no password to enter again. */
export const NEEDS_SIGNIN =
  'Changing a limit needs your password entered again, and this POII runs without sign-in, so there is no password to enter. ' +
  'The limits are the server settings POII_AI_DAILY_CAP_USD_ANTHROPIC, POII_AI_DAILY_CAP_USD_OPENAI, POII_AI_MONTHLY_CAP_USD_ANTHROPIC ' +
  'and POII_AI_MONTHLY_CAP_USD_OPENAI. Switch on POII’s own sign-in (POII_IDENTITY_ADAPTER=local-signin) to change them here.';

/** The message after a change: "The Anthropic daily limit is now $5.00." */
export function changedWords(caps: AiCapView[], provider: AiProvider, period: AiCapPeriod): string {
  const cap = caps.find(c => c.provider === provider && c.period === period);
  return cap
    ? `The ${providerLabel(provider)} ${PERIOD_LABEL[period]} limit is now ${formatUsd(cap.capUsd)}${cap.capUsd === 0 ? ': AI with it is stopped for the period' : ''}.`
    : 'The limit was changed.';
}
