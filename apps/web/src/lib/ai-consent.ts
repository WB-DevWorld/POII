// ADR-0019: AI approvals for people. The API calls them consents; on screen they are "approvals", to send and to spend,
// never a record's approval (that reads "Confirmed by"). This file decides which approval covers a request, words an
// approval's scope and spend, offers the choices of the approval forms and reads them. Pure and unit-tested
// (test/ai-consent.test.ts). Only types come from @poii/contracts, so the client components that use it never load the
// contracts' schemas; the limits (AI_CONSENT_*) are handed in by the pages and actions, which read them from there.
import type { AiConsentView, AiProvider, AiTask, AiTier } from '@poii/contracts';
import type { Problem } from './api';
import { AI_TIERS, formatUsd, providerLabel, tierLabel } from './ai-spending';
import { formatTime } from './format';
import { aiTaskTerms, labelOf } from './labels';

/** The two modes that need an approval (`every_request` needs none). */
export type ConsentMode = 'once' | 'standing';
/** How the finding-decisions page asks (ADR-0019 §1). */
export type AskMode = 'every_request' | ConsentMode;

/** The approvals of one person in force that cover a task in one source, newest first (the API's order). */
export type Covering = { once: AiConsentView[]; standing: AiConsentView[] };

/**
 * ADR-0019 §1 and §2: the approvals `actorId` gave that are in force and cover `sourceId`: a `once` for this source, and
 * a `standing` for the whole workspace, each naming `task` (finding decisions unless another is given; ADR-0019 §2: an
 * approval covers only the tasks it names). Another person's approval never covers anyone else's request, the owner's
 * included, even though the owner's list shows everyone's.
 */
export function consentsCovering(consents: AiConsentView[], actorId: string, sourceId: string, task: AiTask = 'find_decisions'): Covering {
  const mine = consents.filter(c => c.state === 'in_force' && c.grantedByActorId === actorId && c.tasks.some(t => t.task === task));
  return {
    once: mine.filter(c => c.mode === 'once' && c.subject.kind === 'source' && c.subject.id === sourceId),
    standing: mine.filter(c => c.mode === 'standing' && c.subject.kind === 'workspace'),
  };
}

/** The approval to start with: the one for the preferred provider (the default), else the newest. */
export function pickConsent(list: AiConsentView[], provider: string | null): AiConsentView | null {
  return list.find(c => c.provider === provider) ?? list[0] ?? null;
}

/**
 * ADR-0019 §1: the page starts in "Ask every time" unless an approval in force covers the request; then it starts with
 * that approval, the one for this source before a standing one. A stricter mode is always one click away (`asked`),
 * and a prepared preview always belongs to "Ask every time". "Standing approval" can be chosen only while one covers
 * the request.
 */
export function startingMode(asked: string | undefined, covering: { once: unknown; standing: unknown }, hasPreview: boolean): AskMode {
  if (hasPreview || asked === 'every_request') return 'every_request';
  if (asked === 'once') return 'once';
  if (asked === 'standing' && covering.standing) return 'standing';
  if (covering.once) return 'once';
  if (covering.standing) return 'standing';
  return 'every_request';
}

/** "Finding decisions at Standard (claude-sonnet-5-5)", each task and tier the approval names, in tier order. */
export function consentModelsWords(tasks: AiConsentView['tasks']): string {
  return [...tasks]
    .sort((a, b) => a.task.localeCompare(b.task) || AI_TIERS.indexOf(a.tier) - AI_TIERS.indexOf(b.tier))
    .map(t => `${labelOf(aiTaskTerms, t.task)} at ${tierLabel(t.tier)} (${t.model})`)
    .join('; ');
}

/** What an approval covers: "This source" with its title, a source no longer held, "Whole workspace" or one organising run. */
export function consentSubjectWords(subject: AiConsentView['subject']): string {
  if (subject.kind === 'workspace') return 'Whole workspace';
  if (subject.kind === 'chat') return 'One chat';
  if (subject.kind === 'run') return 'One organising run';
  return subject.title ? `The source “${subject.title}”` : 'A source no longer held';
}

/** "$0.0156 spent over 2 AI calls; $0.98 left of its limit of $1.00". */
export function consentUseWords(consent: Pick<AiConsentView, 'spentUsd' | 'estimatedUsd' | 'ceilingUsd' | 'remainingUsd' | 'calls'>): string {
  const calls = `${consent.calls} AI call${consent.calls === 1 ? '' : 's'}`;
  const estimate = consent.estimatedUsd > 0 ? `, of which ${formatUsd(consent.estimatedUsd)} is an estimate` : '';
  const left = consent.ceilingUsd === null
    ? 'no limit of its own (the daily and monthly limits still apply)'
    : `${formatUsd(consent.remainingUsd ?? 0)} left of its limit of ${formatUsd(consent.ceilingUsd)}`;
  return `${formatUsd(consent.spentUsd)} spent over ${calls}${estimate}; ${left}`;
}

/** "until 5 Dec 2026, 10:00 UTC", or when it ended or expired. */
export function consentTimeWords(consent: Pick<AiConsentView, 'state' | 'expiresAt' | 'endedAt'>): string {
  if (consent.state === 'ended' && consent.endedAt) return `ended ${formatTime(consent.endedAt)}`;
  if (consent.state === 'expired') return `expired ${formatTime(consent.expiresAt)}`;
  return `until ${formatTime(consent.expiresAt)}`;
}

// ----- the forms ---------------------------------------------------------------------------------------------------

/** The limits of the contracts (AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD), handed in by the caller. */
export type ExpiryHours = Readonly<Record<ConsentMode, { default: number; max: number }>>;

const CHOICES: Record<ConsentMode, number[]> = { once: [1, 24, 7 * 24, 30 * 24], standing: [30 * 24, 90 * 24, 180 * 24, 365 * 24] };

const hoursWords = (hours: number): string => (hours % 24 === 0 ? `${hours / 24} day${hours === 24 ? '' : 's'}` : `${hours} hour${hours === 1 ? '' : 's'}`);

export type ExpiryChoice = { hours: number; label: string; isDefault: boolean };

/** The ends a form offers (ADR-0019 §2): for `once` 1 hour to 30 days, 24 hours first; for `standing` 30 to 365 days, 90 days first. */
export function expiryChoices(mode: ConsentMode, limits: ExpiryHours): ExpiryChoice[] {
  const { default: usual, max } = limits[mode];
  const hours = [...new Set([...CHOICES[mode], usual])].filter(h => h <= max).sort((a, b) => a - b);
  return hours.map(h => ({ hours: h, label: h === 24 ? '24 hours' : hoursWords(h), isDefault: h === usual }));
}

/**
 * The `expiresAt` to send for a choice: nothing for the mode's default (the API applies it), otherwise now plus the
 * hours. The longest choice ends five minutes short of the limit, so a clock on the API's machine a little behind
 * this one never refuses it.
 */
export function expiresAtFor(mode: ConsentMode, hours: number, limits: ExpiryHours, now: Date): string | undefined {
  const { default: usual, max } = limits[mode];
  if (hours === usual) return undefined;
  const ms = hours * 3_600_000 - (hours === max ? 5 * 60_000 : 0);
  return new Date(now.getTime() + ms).toISOString();
}

/** Whole cents, as for a limit: "1", "1.5", "1.50", "$1.50" or "1,000". */
const AMOUNT = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/;

/** An approval's own spending limit: empty for none, else whole cents from $0.01 to `max`. */
export function parseCeiling(text: string, max: number): { ok: true; ceilingUsd: number | null } | { ok: false; message: string } {
  const value = text.trim();
  if (!value) return { ok: true, ceilingUsd: null };
  const amount = AMOUNT.exec(value);
  const usd = amount ? Number(`${amount[1]!.split(',').join('')}.${(amount[2] ?? '0').padEnd(2, '0')}`) : NaN;
  if (!amount || usd < 0.01 || usd > max) {
    return { ok: false, message: `Give the approval’s limit in US dollars and whole cents, from $0.01 to ${formatUsd(max)}, or leave it empty for none.` };
  }
  return { ok: true, ceilingUsd: usd };
}

/** The ceiling to fill in when approving again after `ceiling`: whole dollars that cover what was spent plus the request. */
export function raisedCeiling(spentUsd: number, estimatedCostUsd: number, oldCeilingUsd: number | null, max: number): number {
  const needed = Math.ceil(spentUsd + estimatedCostUsd);
  return Math.min(max, Math.max(1, needed, oldCeilingUsd === null ? 1 : Math.ceil(oldCeilingUsd)));
}

const isProvider = (value: string): value is AiProvider => value === 'anthropic' || value === 'openai';
const isTier = (value: string): value is AiTier => (AI_TIERS as string[]).includes(value);

/** The body of `POST /v1/ai/consents` (AiConsentGrantRequest), as this web app sends it. */
export type GrantBody = {
  mode: ConsentMode;
  subject: { kind: 'source'; id: string } | { kind: 'workspace' };
  provider: AiProvider;
  tasks: Array<{ task: 'find_decisions'; tier: AiTier }>;
  ceilingUsd: number | null;
  expiresAt?: string;
  replacesConsentId?: string;
  currentPassword?: string;
};

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value : '';
};

/**
 * Reads an approval form. `once` ("Approve and find decisions"): `sourceId`, `provider`, `tier` (the model to use now)
 * and `keep` (models an earlier approval named, kept when approving again), `ceiling`, `expiry` (hours) and
 * `replaces`. `standing` ("Give a standing approval"): `provider`, one `tier` per model it covers, `ceiling`, `expiry`
 * and `currentPassword`, passed on as typed and never trimmed, kept or shown. Every slip is explained here, before the
 * password goes anywhere.
 */
export function parseGrantForm(
  fd: FormData,
  mode: ConsentMode,
  limits: { expiryHours: ExpiryHours; maxCeilingUsd: number },
  now: Date,
): { ok: true; body: GrantBody } | { ok: false; message: string } {
  const provider = text(fd, 'provider');
  if (!isProvider(provider)) return { ok: false, message: 'Choose Anthropic or OpenAI.' };
  const tiers = new Set<AiTier>();
  for (const name of mode === 'once' ? ['tier', 'keep'] : ['tier']) {
    for (const value of fd.getAll(name)) {
      for (const tier of String(value).split(',').map(t => t.trim()).filter(Boolean)) {
        if (!isTier(tier)) return { ok: false, message: 'Choose Quick, Standard or Most capable.' };
        tiers.add(tier);
      }
    }
  }
  if (!tiers.size) return { ok: false, message: 'Choose at least one model the approval covers.' };
  const ceiling = parseCeiling(text(fd, 'ceiling'), limits.maxCeilingUsd);
  if (!ceiling.ok) return ceiling;
  const hours = Number(text(fd, 'expiry') || limits.expiryHours[mode].default);
  if (!expiryChoices(mode, limits.expiryHours).some(c => c.hours === hours)) return { ok: false, message: 'Choose when the approval ends.' };
  const body: GrantBody = {
    mode,
    subject: { kind: 'workspace' },
    provider,
    tasks: AI_TIERS.filter(t => tiers.has(t)).map(tier => ({ task: 'find_decisions', tier })),
    ceilingUsd: ceiling.ceilingUsd,
  };
  const expiresAt = expiresAtFor(mode, hours, limits.expiryHours, now);
  if (expiresAt) body.expiresAt = expiresAt;
  if (mode === 'once') {
    const sourceId = text(fd, 'sourceId').trim();
    if (!sourceId) return { ok: false, message: 'The source is missing.' };
    body.subject = { kind: 'source', id: sourceId };
    const replaces = text(fd, 'replaces').trim();
    if (replaces) body.replacesConsentId = replaces;
  } else {
    const currentPassword = text(fd, 'currentPassword');
    if (!currentPassword) return { ok: false, message: 'Enter your password: a standing approval needs it again.' };
    if (currentPassword.length > 128) return { ok: false, message: 'That is not your password: a password has at most 128 characters.' };
    body.currentPassword = currentPassword;
  }
  return { ok: true, body };
}

/** Why a standing approval cannot be given here: under local-owner there is no password to enter again. */
export const STANDING_NEEDS_SIGNIN =
  'A standing approval needs your password entered again, and this POII runs without sign-in, so there is no password to enter. ' +
  'Approve once for a source on its “Draft records with AI” page, or ask every time, instead. Switch on POII’s own sign-in ' +
  'to give one here.';

/**
 * The API's refusals of an approval in plain words. Nothing here ever carries the password: the API never echoes it,
 * and validation details are replaced by what the form takes.
 */
export function grantProblem(problem: Problem, mode: ConsentMode, retryAfterSeconds: number | null, maxCeilingUsd: number): Problem {
  const plain = (message: string): Problem => ({ code: problem.code, message, ...(problem.requestId ? { requestId: problem.requestId } : {}) });
  const nothing = mode === 'standing' ? 'no standing approval was given' : 'nothing was approved and nothing was sent';
  switch (problem.code) {
    case 'wrong_password':
      return plain(`That is not your password, so ${nothing}. Enter the password you sign in with.`);
    case 'rate_limited': {
      const wait = retryAfterSeconds ?? 10;
      return plain(`Too many wrong passwords in a short time, so ${nothing}. Wait ${wait} second${wait === 1 ? '' : 's'}, then try again.`);
    }
    case 'consent_needs_local_signin':
      return plain(STANDING_NEEDS_SIGNIN);
    case 'invalid_expiry':
      return plain(`That end is not allowed, so ${nothing}: an approval to ask once lasts at most 30 days, a standing one at most 365 days.`);
    case 'ai_not_allowed':
      return plain(`This source is marked never send to AI, so no approval can cover it and ${nothing}. Adding records by hand works as usual.`);
    case 'provider_unavailable':
      return plain(`That provider is not set up on this POII, so ${nothing}. Choose another provider.`);
    case 'tier_unavailable':
      return plain(`That model is not set up for this provider on this POII, so ${nothing} and no other model was used. Choose another model or provider.`);
    case 'validation_failed':
      return plain(`The approval was not given: check the provider, the models, the end and the limit (whole cents from $0.01 to ${formatUsd(maxCeilingUsd)}, or none).`);
    case 'conflict':
      return plain(`The approval this was to replace is not one of yours for this provider and subject, so ${nothing}. Reload the page and try again.`);
    case 'role_not_allowed':
    case 'authority_required':
      return plain(mode === 'standing'
        ? 'Only the owner gives a standing approval. Nothing was given.'
        : `Only someone who may spend on AI gives an approval, so ${nothing}. Ask every time instead: you can still prepare a preview.`);
    case 'ai_disabled':
      return plain(`AI is off on this POII, so ${nothing}. Adding records by hand works as usual.`);
    default:
      return plain(problem.message);
  }
}

/** The message after a standing approval is given: "Standing approval given for Anthropic: ... until ...". */
export function grantedWords(consent: Pick<AiConsentView, 'provider' | 'tasks' | 'expiresAt' | 'ceilingUsd'>): string {
  const limit = consent.ceilingUsd === null ? 'no limit of its own' : `a limit of ${formatUsd(consent.ceilingUsd)}`;
  return `Standing approval given for ${providerLabel(consent.provider)}: ${consentModelsWords(consent.tasks)}, with ${limit}, until ${formatTime(consent.expiresAt)}.`;
}

/**
 * The pages a withdrawal may return to: AI spending, one approval, "Check before it is sent" for a source (ADR-0023 §5;
 * also at its old address, which leads there), or an Ask POII chat (ADR-0020 §9).
 */
export function withdrawReturnPath(value: string): string {
  return /^\/settings\/ai(?:\/approvals\/[0-9a-f-]{36})?$/.test(value) || /^\/ai\/check\/[0-9a-f-]{36}$/.test(value)
    || /^\/sources\/[0-9a-f-]{36}\/ai$/.test(value) || /^\/ask\/[0-9a-f-]{36}$/.test(value)
    ? value
    : '/settings/ai';
}
