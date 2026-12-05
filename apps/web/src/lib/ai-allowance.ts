// ADR-0022: the words and the form of an approver's own AI allowance, shared by People (/settings/people, where the
// owner turns it on, changes it and takes it away) and AI spending (/settings/ai, where the approver reads their own).
// Pure and unit-tested (test/ai-allowance.test.ts). "Cap" is the API's word; people read "limit" (ADR-0014).
// Only types from the contracts: the web's unit tests run without building them.
import type { AiAllowanceSetRequest, AiAllowanceView, AiCapScope, AiProvider } from '@poii/contracts';
import type { Problem } from './api';
import { formatUsd, parseUsd, PROVIDER_LABEL, providerLabel } from './ai-spending';
import { aiAllowanceStateTerms, aiTierTerms, labelOf } from './labels';

/** Every provider, in the order the forms show them. */
export const ALLOWANCE_PROVIDERS = Object.keys(PROVIDER_LABEL) as AiProvider[];

/** The form's field for a provider's daily limit. */
export const capField = (provider: AiProvider): string => `dailyCapUsd.${provider}`;

const MOST_CAPABLE = labelOf(aiTierTerms, 'top');

/** A daily limit, always whole cents: $0.50, $2.50, $100.00 (what is spent keeps formatUsd's finer figures). */
export const formatLimit = (usd: number): string =>
  Number.isFinite(usd) ? `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—';

/**
 * The allowance in one line, for the approver's row on People: "No AI", or "AI allowed: Anthropic $1.00 a day ($0.40
 * left today), OpenAI $0.00 a day; Most capable allowed".
 */
export function allowanceLine(view: AiAllowanceView): string {
  if (view.state === 'off') return labelOf(aiAllowanceStateTerms, 'off');
  const providers = view.providers.map(p => {
    const left = p.dailyCapUsd > 0 ? ` (${formatUsd(p.remainingUsd)} left today)` : '';
    return `${providerLabel(p.provider)} ${formatLimit(p.dailyCapUsd)} a day${left}`;
  });
  return `${labelOf(aiAllowanceStateTerms, 'on')}: ${providers.join(', ')}; ${MOST_CAPABLE} ${view.topTierAllowed ? 'allowed' : 'not allowed'}`;
}

/** Two decimals for a form field: 1 → "1.00". */
const amountText = (usd: number): string => usd.toFixed(2);

/**
 * What the form shows: the stored daily limits, or `defaultUsd` for each provider when the allowance was never set
 * (the contracts' AI_ALLOWANCE_DEFAULT_DAILY_CAP_USD, ADR-0022 §3, default, owner to confirm). Taking the allowance
 * away keeps the limits, so turning it on again shows them.
 */
export function allowanceFormValues(view: AiAllowanceView, defaultUsd: number): { dailyCapUsd: Record<AiProvider, string>; topTierAllowed: boolean } {
  const neverSet = view.changedAt === null;
  const dailyCapUsd = Object.fromEntries(ALLOWANCE_PROVIDERS.map(provider => {
    const stored = view.providers.find(p => p.provider === provider)?.dailyCapUsd ?? 0;
    return [provider, amountText(neverSet ? defaultUsd : stored)];
  })) as Record<AiProvider, string>;
  return { dailyCapUsd, topTierAllowed: view.topTierAllowed };
}

/**
 * Reads the allowance form. The password is passed on to the API as typed (it is never trimmed, kept or shown); every
 * other field is checked here first, so a slip is explained before the password is sent anywhere.
 */
export function parseAllowanceForm(fd: FormData, maxDailyUsd: number): { ok: true; body: AiAllowanceSetRequest } | { ok: false; message: string } {
  const text = (name: string) => {
    const value = fd.get(name);
    return typeof value === 'string' ? value : '';
  };
  const dailyCapUsd = {} as Record<AiProvider, number>;
  for (const provider of ALLOWANCE_PROVIDERS) {
    const amount = parseUsd(text(capField(provider)));
    if (amount === null) {
      return { ok: false, message: `Give the daily limit for ${providerLabel(provider)} in US dollars and whole cents, for example 1 or 2.50, from $0 to ${formatUsd(maxDailyUsd)}.` };
    }
    if (amount > maxDailyUsd) return { ok: false, message: `A daily limit is at most ${formatUsd(maxDailyUsd)}.` };
    dailyCapUsd[provider] = amount;
  }
  const currentPassword = text('currentPassword');
  if (!currentPassword) return { ok: false, message: 'Enter your password: allowing AI needs it again.' };
  if (currentPassword.length > 128) return { ok: false, message: 'That is not your password: a password has at most 128 characters.' };
  return { ok: true, body: { dailyCapUsd, topTierAllowed: text('topTierAllowed') === 'on', currentPassword } };
}

/** The message after the owner saves an allowance: "AI is allowed: Anthropic $1.00 a day, OpenAI $0.50 a day; …". */
export function allowanceSavedWords(view: AiAllowanceView): string {
  const limits = view.providers.map(p => `${providerLabel(p.provider)} ${formatLimit(p.dailyCapUsd)} a day`).join(', ');
  return `AI is allowed: ${limits}; ${MOST_CAPABLE} ${view.topTierAllowed ? 'allowed' : 'not allowed'}. It applies from their next AI call.`;
}

/**
 * The API's refusals of an allowance change in plain words. Nothing here ever carries the password: the API never
 * echoes it, and validation details are replaced by the bounds.
 */
export function allowanceProblem(problem: Problem, maxDailyUsd: number, retryAfterSeconds: number | null = null): Problem {
  const plain = (message: string): Problem => ({ code: problem.code, message, ...(problem.requestId ? { requestId: problem.requestId } : {}) });
  switch (problem.code) {
    case 'wrong_password':
      return plain('That is not your password, so nothing was changed. Enter the password you sign in with.');
    case 'rate_limited': {
      const wait = retryAfterSeconds ?? 10;
      return plain(`Too many wrong passwords in a short time, so nothing was changed. Wait ${wait} second${wait === 1 ? '' : 's'}, then try again.`);
    }
    case 'ai_allowance_needs_local_signin':
      return plain(ALLOWANCE_NEEDS_SIGNIN);
    case 'ai_allowance_approvers_only':
      return plain('Only an approver can be allowed AI: the owner always may, and a viewer or someone removed never may. Nothing was changed.');
    case 'validation_failed':
      return plain(`Nothing was changed: a daily limit is in US dollars and whole cents, from $0 to ${formatUsd(maxDailyUsd)}.`);
    case 'not_found':
      return plain('That person is not in this workspace. Nothing was changed.');
    case 'role_not_allowed':
    case 'authority_required':
      return plain('Only the owner allows AI for an approver. Nothing was changed.');
    default:
      return plain(problem.message);
  }
}

/** Why the owner cannot allow AI here: under local-owner there is no password to enter again, and no approvers. */
export const ALLOWANCE_NEEDS_SIGNIN =
  'Allowing AI for an approver needs your password entered again, and this POII runs without sign-in, so there is no password ' +
  'to enter. Switch on POII’s own sign-in (POII_IDENTITY_ADAPTER=local-signin) to allow it here.';

/** Whose limit a `409 cap_reached` names (`details.scope` of the API's answer); null for anything else. */
export function capScopeOf(body: unknown): AiCapScope | null {
  const scope = (body as { details?: { scope?: unknown } } | null)?.details?.scope;
  return scope === 'workspace' || scope === 'person' ? scope : null;
}

/**
 * ADR-0022 §3: a `cap_reached` with `scope` `person` is the approver's own daily limit, not the provider's limit for the
 * workspace, so the finding-decisions page says that instead of its own words; null for anything else.
 */
export function explainOwnLimit(code: string, scope: AiCapScope | null | undefined): string | null {
  if (code !== 'cap_reached' || scope !== 'person') return null;
  return 'Your own daily limit with this provider is reached, or this action would go over it. The owner sets it for you on People. ' +
    'Nothing was sent. It starts again at midnight UTC. Adding records by hand keeps working.';
}
