// #13 AI: pure helpers for the per-action AI preview page (unit-tested in test/ai.test.ts). ADR-0019: the run under an
// approval, and every refusal of one in plain words. ADR-0018 §6: a stored answer offered, used or gone, in plain words.
import type {
  AiConsentRequiredReason, AiConsentScopeReason, AiProvider, AiReuseOffer, AiReuseUsed, AiSentView, AiTask, AiTier,
} from '@poii/contracts';
import { raisedCeiling } from '../../lib/ai-consent';
import { formatUsd, pricesAsOf, providerLabel, tierLabel } from '../../lib/ai-spending';
import { formatDay, formatTime } from '../../lib/format';
import { aiOutcomeTerms, labelOf } from '../../lib/labels';
import { API_LONG_TIMEOUT_MS } from '../../lib/timeouts';

// Money and limits are shared with the AI spending page (ADR-0015 §11).
export { capWarning, formatUsd, wouldExceedCap } from '../../lib/ai-spending';

export type AiAvailability = 'never_send' | 'off' | 'on';

/** Never-send wins over everything: the page never offers AI for such a source (the API refuses it anyway). */
export function aiAvailability(sourceAiAllowed: boolean, aiEnabled: boolean): AiAvailability {
  if (!sourceAiAllowed) return 'never_send';
  return aiEnabled ? 'on' : 'off';
}

/** This page's one task (ADR-0018): finding decisions in a span of the source. */
export const PAGE_TASK: AiTask = 'find_decisions';

export type PreviewBody = { sourceId: string; task: AiTask; provider?: AiProvider; tier?: AiTier; startChar?: number; endChar?: number };

const field = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/**
 * Reads the preview form: provider and model tier (both optional: the API takes the default provider and the task's
 * own tier) and an optional span given as both offsets or neither. The task is always this page's.
 */
export function parsePreviewForm(fd: FormData): { ok: true; body: PreviewBody } | { ok: false; message: string } {
  const sourceId = field(fd, 'sourceId');
  if (!sourceId) return { ok: false, message: 'The source is missing.' };
  const body: PreviewBody = { sourceId, task: PAGE_TASK };
  const provider = field(fd, 'provider');
  if (provider) {
    if (provider !== 'anthropic' && provider !== 'openai') return { ok: false, message: 'Choose a configured provider.' };
    body.provider = provider;
  }
  const tier = field(fd, 'tier');
  if (tier) {
    if (tier !== 'small' && tier !== 'mid' && tier !== 'top') return { ok: false, message: 'Choose Quick, Standard or Most capable.' };
    body.tier = tier;
  }
  const start = field(fd, 'startChar');
  const end = field(fd, 'endChar');
  if (start || end) {
    if (!/^\d+$/.test(start) || !/^\d+$/.test(end)) {
      return { ok: false, message: 'Give both positions as whole numbers, or leave both empty to send the whole source.' };
    }
    const s = Number(start);
    const e = Number(end);
    if (e <= s) return { ok: false, message: 'The end position must be after the start position.' };
    body.startChar = s;
    body.endChar = e;
  }
  return { ok: true, body };
}

/**
 * What a refusal of a send under an approval says (`details` of `409 consent_required`, `consent_out_of_scope` and
 * `ai_not_allowed`), read field by field: only these are kept, each only with the type it has. `consentMode` is the
 * mode the page sent in, which the API does not repeat.
 */
export type AiRefusal = {
  reason?: AiConsentRequiredReason | AiConsentScopeReason;
  consentId?: string;
  consentMode?: 'once' | 'standing';
  endReason?: string;
  expiredAt?: string;
  provider?: string;
  consentProvider?: string;
  tier?: string;
  consentTiers?: string[];
  model?: string;
  consentModel?: string;
  priceVersion?: string;
  currentPriceVersion?: string;
  ceilingUsd?: number;
  spentUsd?: number;
  remainingUsd?: number;
  estimatedCostUsd?: number;
  recordIds?: string[];
  sourceId?: string;
};

const REASONS = new Set(['unknown', 'ended', 'expired', 'task', 'provider', 'tier', 'model', 'price_version', 'subject', 'ceiling']);

/** The `details` of an API error body as an AiRefusal; null when there are none. */
export function refusalOf(body: unknown, consentMode?: 'once' | 'standing'): AiRefusal | null {
  const details = (body as { details?: unknown } | null)?.details;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return consentMode ? { consentMode } : null;
  const d = details as Record<string, unknown>;
  const refusal: AiRefusal = consentMode ? { consentMode } : {};
  const str = (key: string) => (typeof d[key] === 'string' ? (d[key] as string) : undefined);
  const num = (key: string) => (typeof d[key] === 'number' && Number.isFinite(d[key]) ? (d[key] as number) : undefined);
  const list = (key: string) => (Array.isArray(d[key]) && (d[key] as unknown[]).every(v => typeof v === 'string') ? (d[key] as string[]) : undefined);
  const reason = str('reason');
  if (reason && REASONS.has(reason)) refusal.reason = reason as AiRefusal['reason'];
  for (const key of ['consentId', 'endReason', 'expiredAt', 'provider', 'consentProvider', 'tier', 'model', 'consentModel', 'priceVersion', 'currentPriceVersion', 'sourceId'] as const) {
    const value = str(key);
    if (value !== undefined) refusal[key] = value;
  }
  for (const key of ['ceilingUsd', 'spentUsd', 'remainingUsd', 'estimatedCostUsd'] as const) {
    const value = num(key);
    if (value !== undefined) refusal[key] = value;
  }
  for (const key of ['consentTiers', 'recordIds'] as const) {
    const value = list(key);
    if (value !== undefined) refusal[key] = value;
  }
  return refusal;
}

const OR_EVERY_TIME = 'Approve again, or ask every time instead.';

/** ADR-0019 §2: one sentence (or two) per reason POII asks again; the page offers to approve again with the scope filled in. */
function consentRequiredWords(refusal: AiRefusal | null | undefined): string {
  switch (refusal?.reason) {
    case 'expired':
      return `Your approval expired${refusal.expiredAt ? ` on ${formatTime(refusal.expiredAt)}` : ''}, so nothing was sent. ${OR_EVERY_TIME}`;
    case 'ended':
      switch (refusal.endReason) {
        case 'withdrawn':
          return `Your approval was withdrawn, so nothing was sent. ${OR_EVERY_TIME}`;
        case 'replaced':
          return 'Your approval was replaced by a newer one, so nothing was sent. Reload the page to use the newer one, or ask every time instead.';
        case 'never_send':
          return NEVER_SEND_AFTER_APPROVAL;
        case 'subject_deleted':
          return 'Your approval ended because its source was deleted, so nothing was sent.';
        default:
          return `Your approval has ended, so nothing was sent. ${OR_EVERY_TIME}`;
      }
    default:
      return `POII found no approval of yours in force for this, so nothing was sent. ${OR_EVERY_TIME}`;
  }
}

const tiersWords = (tiers: string[] | undefined) => (tiers?.length ? tiers.map(tierLabel).join(' and ') : 'other models');

/** ADR-0019 §2: one sentence per part of a request an approval does not cover (`consent_out_of_scope`). */
function consentScopeWords(refusal: AiRefusal | null | undefined): string {
  switch (refusal?.reason) {
    case 'task':
      return 'Your approval does not cover this task, so nothing was sent. Approve again with it added, or ask every time instead.';
    case 'provider': {
      const asked = refusal.provider ? providerLabel(refusal.provider) : 'this provider';
      return `Your approval is for ${refusal.consentProvider ? providerLabel(refusal.consentProvider) : 'another provider'} and this request goes to ${asked}, ` +
        `so nothing was sent. Approve for ${asked}, or ask every time instead.`;
    }
    case 'tier': {
      const asked = refusal.tier ? tierLabel(refusal.tier) : 'this model';
      return `Your approval names ${tiersWords(refusal.consentTiers)}, not ${asked}, so nothing was sent. ` +
        `Approve again with ${asked} added, or ask every time instead.`;
    }
    case 'model':
      return `The model for ${refusal.tier ? tierLabel(refusal.tier) : 'this choice'} changed in the settings since you approved` +
        `${refusal.consentModel && refusal.model ? ` (from ${refusal.consentModel} to ${refusal.model})` : ''}, so nothing was sent. ` +
        'Approve again to use the new model, or ask every time instead.';
    case 'price_version':
      return `POII’s AI prices changed since you approved${refusal.priceVersion && refusal.currentPriceVersion
        ? ` (you approved at ${pricesAsOf(refusal.priceVersion)}; they are now ${pricesAsOf(refusal.currentPriceVersion)})` : ''}, so nothing was sent. ` +
        'Approve again at the new prices, or ask every time instead.';
    case 'subject':
      return 'This request includes material your approval does not cover (another source, or a record that does not quote this source), ' +
        'so nothing was sent. Leave it out, or ask every time instead.';
    case 'ceiling':
      return `This request could pass your approval’s own limit${refusal.ceilingUsd !== undefined && refusal.spentUsd !== undefined
        ? `: it has spent ${formatUsd(refusal.spentUsd)} of ${formatUsd(refusal.ceilingUsd)}${refusal.estimatedCostUsd !== undefined
          ? `, and this request may cost up to ${formatUsd(refusal.estimatedCostUsd)}` : ''}` : ''}. Nothing was sent. ` +
        'Approve again with a higher limit, or ask every time instead.';
    default:
      return 'This request is outside your approval, so nothing was sent. Approve again with the scope it needs, or ask every time instead.';
  }
}

/** ADR-0019 §8: the subject source was marked never send to AI after the person approved. */
export const NEVER_SEND_AFTER_APPROVAL =
  'This source was marked never send to AI after you approved. Nothing was sent, and your approval for it has ended. Adding records by hand works as usual.';
/** ADR-0019 §8: a record the person included now quotes a never-send source; the approval stays. */
export const NEVER_SEND_RECORD = 'A record you included now quotes a source marked never send to AI. Nothing was sent. Leave it out and send again.';

/**
 * Plain-language explanations for the AI error codes; null when the API's own message is enough. `refusal` carries the
 * reason of a refusal under an approval (ADR-0019) and the mode the page sent in.
 */
export function explainAiCode(code: string, refusal?: AiRefusal | null): string | null {
  switch (code) {
    case 'ai_disabled':
      return 'AI is off on this POII instance. Nothing was sent. Add the record by hand: select the passage on the source and save it for review.';
    case 'ai_not_allowed':
      if (refusal?.consentMode && refusal.recordIds?.length) return NEVER_SEND_RECORD;
      if (refusal?.consentMode === 'once') return NEVER_SEND_AFTER_APPROVAL;
      if (refusal?.consentMode === 'standing') {
        return 'This source is marked never send to AI, so nothing from it is sent, whatever an approval says. Nothing was sent; your standing ' +
          'approval stays for everything else. Adding records by hand works as usual.';
      }
      return 'This source, or a record quoting a source marked Never send to AI, may never be sent to an AI provider. Nothing was sent.';
    case 'consent_required':
      return consentRequiredWords(refusal);
    case 'consent_out_of_scope':
      return consentScopeWords(refusal);
    case 'consent_needs_local_signin':
      return 'A standing approval needs your password entered again, and this POII runs without sign-in. Approve once for this source, or ask every time, instead.';
    case 'cap_reached':
      return "This provider's daily or monthly spending limit is reached, or this action would go over it. Nothing was sent. Adding records by hand keeps working.";
    case 'preview_expired':
      return 'This preview has expired. Prepare a new one; nothing was sent.';
    case 'preview_used':
      if (refusal?.consentMode) {
        // ADR-0019 §5: a second click while the first request is still on its way; the same key never sends twice.
        return 'This request is already on its way, so it was not sent a second time. The candidates it proposes appear under Records as awaiting review.';
      }
      // ADR-0018 §6: a preview is used once, by a send or by using its stored answer.
      return 'This preview was already used once: sent, or its stored answer used. Prepare a new one to send again.';
    case 'preview_stale':
      return 'Something in the previewed material, the provider settings or the price table changed since the preview. Prepare a new one; nothing was sent.';
    case 'span_too_large':
      return 'The selected text is too long for one AI action. Nothing was sent. Choose a shorter part of the source.';
    case 'provider_unavailable':
      return 'That provider is not set up on this POII instance. Nothing was sent.';
    case 'tier_unavailable':
      // ADR-0018 §3: POII never moves a request to another model by itself; the person chooses again.
      return 'That model is not set up for this provider on this POII instance, so nothing was sent and no other model was used. ' +
        'Choose another model or provider, or ask the owner to set a model with a price for it.';
    case 'api_timeout':
      // ADR-0015 §8: behind the Cloudflare proxy the page stops waiting before the proxy does; the API does not stop.
      return `The text was sent, but the provider had not answered within ${API_LONG_TIMEOUT_MS / 1000} seconds. POII keeps waiting for it: ` +
        'the candidates it proposes are saved and appear under Records as awaiting review, and the cost is recorded either way. ' +
        'This preview cannot be sent again.';
    case 'reuse_unavailable':
      // ADR-0018 §6: the person chose the stored answer and it went (expired, replaced, or its material changed or became never send).
      return 'The stored answer is no longer held, so nothing was sent and this preview can still be used. ' +
        'Run again asks the provider for a new answer, at the usual price.';
    default:
      return null;
  }
}

/**
 * ADR-0018 §6: what a press asks of a stored answer, the `reuse` of `POST /v1/ai/execute` and `POST /v1/ai/run`. `use`
 * (true): the stored answer, sending nothing; `again` (false): ask the provider at the usual price; `default` (no button
 * value): execute sends, and run uses a stored answer when POII holds one. The body always says which (`reuseBody`).
 */
export type ReuseChoice = 'use' | 'again' | 'default';

/** The choice a form's pressed button carries (`reuse` = `true` or `false`); anything else is the default. */
export function reuseChoiceOf(fd: FormData): ReuseChoice {
  const value = field(fd, 'reuse');
  return value === 'true' ? 'use' : value === 'false' ? 'again' : 'default';
}

/**
 * The form's fields and the pressed button's name and value, as the form sends them without JavaScript. The button is
 * added by hand: browsers before 2023 ignore `new FormData(form, submitter)`'s second argument and would drop the choice.
 */
export function submittedFormData(form: HTMLFormElement, submitter: EventTarget | null): FormData {
  const data = new FormData(form);
  if (submitter instanceof HTMLButtonElement && submitter.name) data.append(submitter.name, submitter.value);
  return data;
}

/**
 * The `reuse` of the request body for a choice, always set so the request says what it asks: `use` true, `again`
 * false, and the default what the endpoint does by default: false for execute (send; true would refuse when no answer
 * is held), true for run (a stored answer when held, else send).
 */
export const reuseBody = (choice: ReuseChoice, byDefault: boolean): { reuse: boolean } => ({
  reuse: choice === 'use' ? true : choice === 'again' ? false : byDefault,
});

/** A form's Idempotency-Key (one per drawing of the form, ADR-0019 §5); undefined when it has none of the right shape. */
export function runKeyOf(fd: FormData): string | undefined {
  const key = field(fd, 'runKey');
  return /^[A-Za-z0-9-]{8,100}$/.test(key) ? key : undefined;
}

/** No answer, or POII failed: the request may be on its way, so the next press repeats the same key. */
export const mayBeOnItsWay = (problem: { code: string; status?: number }): boolean =>
  problem.code === 'api_timeout' || problem.code === 'api_unreachable' || problem.code === 'unknown_error' || (problem.status ?? 0) >= 500;

/**
 * The key and the choice of the next press after a failed one. After no answer: the same key, and only the same choice
 * (the API replays the first answer or says it is on its way; another choice under that key would be another request).
 * After a refusal: a new key, and every choice again.
 */
export function nextPress(problem: { code: string; status?: number }, key: string, choice: ReuseChoice, newKey: () => string): { retryId: string; repeat?: ReuseChoice } {
  return mayBeOnItsWay(problem) ? { retryId: key, repeat: choice } : { retryId: newKey() };
}

/** "Already done on 3 Dec 2026 with Anthropic claude-…. It cost $0.0123 then; using it again costs nothing." */
export function reuseOfferWords(offer: Pick<AiReuseOffer, 'madeAt' | 'provider' | 'model' | 'costThenUsd' | 'costBasis'>): string {
  // `estimate`: the provider reported no usage, so the most it could cost was counted.
  const cost = `${offer.costBasis === 'estimate' ? 'at most ' : ''}${formatUsd(offer.costThenUsd)}`;
  return `Already done on ${formatDay(offer.madeAt)} with ${providerLabel(offer.provider)} ${offer.model}. It cost ${cost} then; using it again costs nothing.`;
}

/** The cost of a reply that used a stored answer. */
export const reuseCostWords = (reuse: Pick<AiReuseUsed, 'madeAt'>): string => `Nothing sent, nothing spent. Used the answer from ${formatDay(reuse.madeAt)}.`;

/** ADR-0015 §6, rejected suggestions do not come back: how many of the stored answer's were left out; null for none. */
export function leftOutWords(count: number): string | null {
  if (count <= 0) return null;
  return count === 1 ? '1 suggestion rejected before was left out.' : `${count} suggestions rejected before were left out.`;
}

/** No answer in time after "Use it": a stored answer sends nothing, so pressing again only repeats the same request. */
export const REUSE_NO_ANSWER =
  `POII had not finished using the stored answer within ${API_LONG_TIMEOUT_MS / 1000} seconds. Nothing was sent to the provider. ` +
  'Press Use it again: the same request is repeated, so its drafts are made once.';

/** "What was sent" for a reply: its own preview, or for a reused answer the preview that made it (ADR-0018 §6). */
export const sentPreviewId = (result: { previewId: string; reuse: Pick<AiReuseUsed, 'madeWithPreviewId'> | null }): string =>
  result.reuse ? result.reuse.madeWithPreviewId : result.previewId;

/** The form of a send under an approval (AiRunForm): what to send, and how. */
export type RunForm = {
  /** `approve`: give an approval to ask once, then send under it; `consent`: send under the approval in force. */
  intent: 'approve' | 'consent';
  run: PreviewBody;
  /** The Idempotency-Key of this drawing of the form (ADR-0019 §5: a retry never sends twice). */
  key: string;
  /** ADR-0018 §6: the default uses a stored answer when POII holds one; `again` ("Run again instead") asks the provider. */
  reuse: ReuseChoice;
  consentId?: string;
  consentMode?: 'once' | 'standing';
};

/** Reads the run form: the preview form's fields, plus the key, and for `consent` the approval it sends under. */
export function parseRunForm(fd: FormData): { ok: true; form: RunForm } | { ok: false; message: string } {
  const preview = parsePreviewForm(fd);
  if (!preview.ok) return preview;
  const intent = field(fd, 'intent');
  if (intent !== 'approve' && intent !== 'consent') return { ok: false, message: 'Reload the page and try again.' };
  const key = runKeyOf(fd);
  if (!key) return { ok: false, message: 'Reload the page and try again.' };
  const form: RunForm = { intent, run: preview.body, key, reuse: reuseChoiceOf(fd) };
  if (intent === 'consent') {
    const consentId = field(fd, 'consentId');
    const consentMode = field(fd, 'consentMode');
    if (!consentId || (consentMode !== 'once' && consentMode !== 'standing')) return { ok: false, message: 'The approval is missing. Reload the page.' };
    form.consentId = consentId;
    form.consentMode = consentMode;
  }
  return { ok: true, form };
}

/**
 * ADR-0019 §2: "approve again with the scope filled in, changed only where needed". The "Ask once" form for this
 * source, filled in from the request that was refused: the model asked for (with the models the approval named kept,
 * after `tier`), a limit that covers the request (after `ceiling`), and the approval it replaces when it was this
 * source's. Null when no approval could help: the source or a record is never send to AI, or the source is gone.
 */
export function approveAgainHref(
  sourceId: string,
  code: string,
  refusal: AiRefusal | null,
  asked: { provider?: string; tier?: string; startChar?: number; endChar?: number },
  maxCeilingUsd: number,
): string | null {
  if (code !== 'consent_required' && code !== 'consent_out_of_scope') return null;
  if (refusal?.reason === 'ended' && (refusal.endReason === 'never_send' || refusal.endReason === 'subject_deleted')) return null;
  const params: Record<string, string | number | undefined> = {
    mode: 'once',
    provider: refusal?.reason === 'provider' ? refusal.provider ?? asked.provider : asked.provider,
    tier: refusal?.reason === 'tier' ? refusal.tier ?? asked.tier : asked.tier,
    start: asked.startChar,
    end: asked.endChar,
  };
  if (refusal?.reason === 'tier' && refusal.consentTiers?.length) params.keep = refusal.consentTiers.join(',');
  if (refusal?.reason === 'ceiling' && refusal.spentUsd !== undefined && refusal.estimatedCostUsd !== undefined) {
    const raised = raisedCeiling(refusal.spentUsd, refusal.estimatedCostUsd, refusal.ceilingUsd ?? null, maxCeilingUsd);
    params.ceiling = raised.toFixed(2);
  }
  // Only an approval to ask once for this source is replaced; a standing one is given again on AI spending.
  if (refusal?.consentMode === 'once' && refusal.consentId && refusal.reason !== 'provider') params.replaces = refusal.consentId;
  return `${aiPageHref(sourceId, params)}#ask-once`;
}

/**
 * "Check before it is sent" for finding decisions in one source (ADR-0023 §5: the fold of `/sources/[id]/ai`), with its
 * choices in the query: the mode, a preview, the provider and model, the part of the source, an approval to renew.
 */
export const aiPageHref = (sourceId: string, params: Record<string, string | number | undefined> = {}): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') search.set(key, String(value));
  const text = search.toString();
  return `/ai/check/${encodeURIComponent(sourceId)}${text ? `?${text}` : ''}`;
};

/** "What was sent" for one request (ADR-0019 §6), on its own page: the fold of `/sources/[id]/ai/sent/[previewId]`. */
export const aiSentHref = (previewId: string): string => `/ai/sent/${encodeURIComponent(previewId)}`;

/**
 * An old address folded into a new one (ADR-0023 §5): the new path with the old address's query, every value of every
 * name in the order it came. The part after `#` never reaches a server; the browser carries it over itself.
 */
export function foldedHref(path: string, query: Record<string, string | string[] | undefined>): string {
  const kept = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const one of Array.isArray(value) ? value : [value]) if (typeof one === 'string') kept.append(name, one);
  }
  const text = kept.toString();
  return text ? `${path}?${text}` : path;
}

/**
 * ADR-0023 §5, "Check before it is sent" for a file: the page prepares the preview on arrival and shows it at its own
 * address. That address keeps every name of the asked one (the mode, the part, a withdrawn approval), drops the model
 * the person picked (`model`, `tier`: the preview names its own) and names the preview and its provider. The provider
 * stays in the address so the page can name it after the preview is used (drawn again without JavaScript).
 */
export function previewAddress(sourceId: string, query: Record<string, string | string[] | undefined>, preview: { previewId: string; provider: string }): string {
  const kept = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (name === 'preview' || name === 'model' || name === 'tier' || name === 'provider') continue;
    for (const one of Array.isArray(value) ? value : [value]) if (typeof one === 'string') kept.append(name, one);
  }
  kept.set('preview', preview.previewId);
  kept.set('provider', preview.provider);
  return `/ai/check/${encodeURIComponent(sourceId)}?${kept.toString()}`;
}

/** The model the "Change" menu chose (`model=anthropic:top`), or null for anything else. */
export function modelChoiceOf(value: string | undefined): { provider: AiProvider; tier: AiTier } | null {
  const match = /^(anthropic|openai):(small|mid|top)$/.exec(value ?? '');
  return match ? { provider: match[1] as AiProvider, tier: match[2] as AiTier } : null;
}

/** A passage the address names (`start` and `end`, whole numbers, the end after the start), or null. */
export function passageOf(start: string | undefined, end: string | undefined): { start: number; end: number } | null {
  if (!start || !end || !/^\d+$/.test(start) || !/^\d+$/.test(end)) return null;
  const s = Number(start);
  const e = Number(end);
  return e > s ? { start: s, end: e } : null;
}

/** The part of a reading layout that matters here: its kind and where each message starts and ends. */
export type LayoutLike = { kind: 'conversation' | 'document'; blocks: ReadonlyArray<{ type: string; index?: number; start: number; end: number }> };

/** The first and last message a span of the text meets, in a conversation; null when it meets none. */
export function messagesIn(layout: LayoutLike | null | undefined, start: number, end: number): [number, number] | null {
  if (!layout || layout.kind !== 'conversation') return null;
  let firstNo: number | null = null;
  let lastNo: number | null = null;
  for (const block of layout.blocks) {
    if (block.type !== 'message' || block.index === undefined || block.start >= end || block.end <= start) continue;
    if (firstNo === null || block.index < firstNo) firstNo = block.index;
    if (lastNo === null || block.index > lastNo) lastNo = block.index;
  }
  return firstNo !== null && lastNo !== null ? [firstNo, lastNo] : null;
}

/**
 * "Which part", in the words of the reading layout (ADR-0023 §6: never the character offsets, which stay under
 * Technical details): "the whole file: messages 1 to 14", "messages 3 to 5", "message 8 only", "the whole file", or
 * "a passage of 164 characters". Lower case, to start a sentence or follow one.
 */
export function partWords(span: { start: number; end: number }, textLength: number, layout?: LayoutLike | null): string {
  const whole = span.start === 0 && span.end >= textLength;
  const messages = messagesIn(layout, span.start, span.end);
  const said = messages ? (messages[0] === messages[1] ? `message ${messages[0]}` : `messages ${messages[0]} to ${messages[1]}`) : null;
  if (whole) return said ? `the whole file: ${said}` : 'the whole file';
  if (said) return messages![0] === messages![1] ? `${said} only` : said;
  return `a passage of ${(span.end - span.start).toLocaleString('en-US')} characters`;
}

/** The first letter in upper case, for words that open a sentence. */
export const capitalised = (words: string): string => (words ? words[0]!.toUpperCase() + words.slice(1) : words);

/** ", with 1 record as context", or nothing. */
export const contextWords = (records: number): string => (records > 0 ? `, with ${records} record${records === 1 ? '' : 's'} as context` : '');

/**
 * "What was sent" opens with what came back and the way on (ADR-0023 §6; the New look's choice 16). `review` leads to
 * what waits for review: the drafted records (finding decisions) or the organising suggestions. A chat's answer is read
 * in the chat, so a chat's request has none.
 */
export function outcomeLead(task: AiTask | null, outcome: string | null): { headline: string; after: string; review: { href: string; words: string } | null } {
  if (outcome === null) {
    return {
      headline: 'No answer has come back yet.',
      after: task === 'ask' ? 'The answer shows in the chat when it comes.' : 'Whatever it drafts will wait for your review.',
      review: null,
    };
  }
  if (outcome === 'ok') {
    if (task === 'ask') return { headline: 'The model answered.', after: 'The answer is in the chat; nothing it says is a record, and nothing is confirmed.', review: null };
    if (task === 'organise') {
      return { headline: 'The model answered.', after: 'Its suggestions wait for your review; none of them changes anything until you confirm it.', review: { href: '/suggestions', words: 'Review them' } };
    }
    return {
      headline: 'The model answered.',
      after: 'Whatever it drafted waits for your review; none of it is a record until you confirm it.',
      review: { href: '/records?reviewState=candidate', words: 'Review them' },
    };
  }
  const known = Object.hasOwn(aiOutcomeTerms, outcome) ? aiOutcomeTerms[outcome as keyof typeof aiOutcomeTerms] : null;
  return { headline: `${labelOf(aiOutcomeTerms, outcome) || 'No answer'}.`, after: known?.meaning ?? '', review: null };
}

/**
 * A model's cost against the usual one for the task, for the "Change" menu: "about 25% of the cost", "about 5 times the
 * cost"; null when about the same or not known. From the most one request can cost at each (`perRequestMaxUsd`).
 */
export function costAgainstUsual(cost: number | null | undefined, usual: number | null | undefined): string | null {
  if (cost === null || cost === undefined || usual === null || usual === undefined || !(usual > 0)) return null;
  const ratio = cost / usual;
  if (ratio >= 0.95 && ratio < 1.05) return null;
  if (ratio < 0.95) return `about ${Math.max(1, Math.round(ratio * 100))}% of the cost`;
  const times = ratio >= 10 ? Math.round(ratio) : Math.round(ratio * 10) / 10;
  return `about ${times === 2 ? 'twice' : `${times} times`} the cost`;
}

/** What is left now with one provider: "$1.93 of $2.00 today, $18.37 of $20.00 this month, with Anthropic"; null when unknown. */
export function leftNowWords(usage: { providers: ReadonlyArray<{ provider: string; remainingUsd: number; capUsd: number; daily: { remainingUsd: number; capUsd: number } }> } | null, provider: string): string | null {
  const used = usage?.providers.find(u => u.provider === provider);
  if (!used) return null;
  return `${formatUsd(used.daily.remainingUsd)} of ${formatUsd(used.daily.capUsd)} today, ${formatUsd(used.remainingUsd)} of ${formatUsd(used.capUsd)} this month, with ${providerLabel(provider)}`;
}

/** The manual path for the same span: the source page with the span highlighted and the candidate form ready. */
export const manualPathHref = (sourceId: string, startChar?: number, endChar?: number): string =>
  startChar !== undefined && endChar !== undefined
    ? `/sources/${encodeURIComponent(sourceId)}?start=${startChar}&end=${endChar}#span`
    : `/sources/${encodeURIComponent(sourceId)}`;

/** Why there is no text, in the words of ADR-0019 §6, with the moment it was sent. */
export function unavailableWords(view: Pick<AiSentView, 'unavailableReason' | 'sentAt'>): string {
  const day = formatDay(view.sentAt);
  switch (view.unavailableReason) {
    case 'never_send':
      return `Sent on ${day} while it was allowed. It has since been marked never send to AI, so POII no longer shows it here.`;
    case 'not_held':
      return `Sent on ${day}. The source, a record in it or the stored request is no longer held (deleted, or not in a restored backup), so POII cannot show it.`;
    case 'changed':
      return `Sent on ${day}. What POII can rebuild now does not match what was sent, byte for byte, so it shows nothing rather than something else.`;
    default:
      return `Sent on ${day}. POII cannot show it.`;
  }
}

/** The note every view carries: the only other parts of the request. */
export function requestNote(maxOutputTokens: number | null): string {
  const limit = maxOutputTokens ? ` (${maxOutputTokens.toLocaleString('en-US')} tokens)` : '';
  return `The request also carried the fixed answer format, the model name and the limit on the answer’s length${limit}, and no other text.`;
}
