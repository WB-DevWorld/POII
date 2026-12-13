'use server';

// #13 AI server actions. Every call goes to the API over HTTP; the API enforces never-send, caps, approvals and
// single-use previews whatever this page offers. ADR-0019: a send under an approval (`POST /v1/ai/run`), giving an
// approval to ask once first when the person chose "Ask once", and "What was sent" with every reply. ADR-0018 §6: the
// pressed button says whether to use a stored answer ("Use it") or to ask the provider ("Run again"); a reply that used
// one shows what was sent when the answer was made.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, type AiConsentView, type AiExecuteResponse, type AiPreviewResponse, type AiSentView,
} from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { capScopeOf } from '@/lib/ai-allowance';
import { grantProblem, parseGrantForm } from '@/lib/ai-consent';
import { retryAfterOf } from '@/lib/ai-spending';
import { ApiError, apiJson, toProblem, type Problem } from '@/lib/api';
import { API_LONG_TIMEOUT_MS } from '@/lib/timeouts';
import {
  aiPageHref, approveAgainHref, mayBeOnItsWay, nextPress, parsePreviewForm, parseRunForm, refusalOf, reuseBody, reuseChoiceOf, runKeyOf,
  sentPreviewId, type AiRefusal, type ReuseChoice,
} from './logic';

/** "What was sent" (ADR-0019 §6), read with the reply: the text, or why it is not shown, or why it could not be read. */
export type SentResult = { ok: true; view: AiSentView } | { ok: false; problem: Problem };

export type AiSendState =
  | {
      ok: true;
      result: AiExecuteResponse;
      sent: SentResult;
      /** The key for a next press from the reply ("Run again instead" after a stored answer was used). */
      nextId: string;
      /** The part of the source the press asked for, as typed (empty for the whole revision). */
      span?: { start?: number; end?: number };
    }
  | {
      ok: false;
      problem: Problem;
      /** `approve`: the approval was not given (nothing was sent); `run`: nothing was sent, or no answer came in time. */
      stage?: 'approve' | 'run';
      /** The reason of a refusal under an approval, and the mode the page sent in. */
      refusal?: AiRefusal | null;
      /** "Approve again" with the scope filled in, when an approval would help. */
      again?: string | null;
      /**
       * The Idempotency-Key for the next click: the same one after no answer (a retry then never sends twice: the API
       * replays the first answer, or refuses while it is still on its way), a new one after a refusal.
       */
      retryId?: string;
      /** After no answer, the choice the next press repeats with the same key (ADR-0018 §6: Use it, Run again, or the default). */
      repeat?: ReuseChoice;
      /** The approval given in this request when the send under it then failed: the next click sends under it. */
      granted?: Pick<AiConsentView, 'id' | 'mode'> | null;
      /** Whose limit a `cap_reached` names (ADR-0022), so the form can say which one. */
      scope?: ReturnType<typeof capScopeOf>;
    }
  | null;

/**
 * Creates a preview (nothing is sent) and shows it. Its address names the part of the source and the provider too: a
 * sent preview can no longer be read, and without JavaScript the page is drawn again from this address after Send, so
 * the positions, the part-of-source links and the provider's name stay as they are with JavaScript.
 */
export async function previewAiAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parsePreviewForm(fd);
  if (!parsed.ok) return { ok: false, problem: { code: 'invalid_input', message: parsed.message } };
  let preview: AiPreviewResponse;
  try {
    preview = await apiJson<AiPreviewResponse>('/v1/ai/preview', { method: 'POST', body: parsed.body });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  redirect(aiPageHref(parsed.body.sourceId, {
    preview: preview.previewId, provider: preview.provider, start: preview.startChar, end: preview.endChar,
  }));
}

/** ADR-0019 §6: what was sent with a reply, rebuilt by the API and shown only when its sha256 matches. */
async function sentOf(previewId: string): Promise<SentResult> {
  try {
    return { ok: true, view: await apiJson<AiSentView>(`/v1/ai/sent/${encodeURIComponent(previewId)}`) };
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
}

/**
 * "Ask every time": sends exactly the previewed text ("Send", or "Run again" when POII holds a stored answer), or uses
 * the stored answer the preview named ("Use it": nothing is sent). One Idempotency-Key per drawing of the form, as under
 * an approval (ADR-0019 §5): after no answer the next press repeats it, so the API replays the first answer instead of
 * refusing the used preview; after a refusal a new one. Returns the candidates and what was sent, or why nothing was sent.
 */
export async function executeAiAction(_state: AiSendState, fd: FormData): Promise<AiSendState> {
  const previewId = fd.get('previewId');
  if (typeof previewId !== 'string' || !previewId) {
    return { ok: false, problem: { code: 'invalid_input', message: 'The preview is missing.' }, retryId: crypto.randomUUID() };
  }
  const key = runKeyOf(fd);
  const choice = reuseChoiceOf(fd);
  try {
    const result = await apiJson<AiExecuteResponse>('/v1/ai/execute', {
      method: 'POST',
      body: { previewId, ...reuseBody(choice, false) },
      idempotencyKey: key,
      timeoutMs: API_LONG_TIMEOUT_MS,
    });
    return { ok: true, result, sent: await sentOf(sentPreviewId(result)), nextId: crypto.randomUUID() };
  } catch (error) {
    const problem = toProblem(error);
    const scope = error instanceof ApiError ? capScopeOf(error.body) : null;
    return { ok: false, problem, ...(key ? nextPress(problem, key, choice, () => crypto.randomUUID()) : { retryId: crypto.randomUUID() }), scope };
  }
}

/**
 * ADR-0019 §5: "Approve and find decisions" (`approve`: give an approval to ask once for this source, then send under
 * it) and "Find decisions" under the approval in force (`consent`). One `POST /v1/ai/run` with the form's
 * Idempotency-Key, then "What was sent". A refusal comes back with its reason and, when an approval would help, the
 * "Ask once" form filled in to approve again.
 */
export async function runAiAction(_state: AiSendState, fd: FormData): Promise<AiSendState> {
  const parsed = parseRunForm(fd);
  if (!parsed.ok) return { ok: false, stage: 'run', problem: { code: 'invalid_input', message: parsed.message }, retryId: crypto.randomUUID() };
  const { form } = parsed;
  const page = `/sources/${encodeURIComponent(form.run.sourceId)}/ai`;
  let consentId = form.consentId;
  let consentMode = form.consentMode;
  let granted: Pick<AiConsentView, 'id' | 'mode'> | null = null;

  if (form.intent === 'approve') {
    const limits = { expiryHours: AI_CONSENT_EXPIRY_HOURS, maxCeilingUsd: AI_CONSENT_MAX_CEILING_USD };
    const grant = parseGrantForm(fd, 'once', limits, new Date());
    if (!grant.ok) return { ok: false, stage: 'approve', problem: { code: 'invalid_input', message: grant.message }, retryId: form.key };
    if (grant.body.subject.kind !== 'source' || grant.body.subject.id !== form.run.sourceId) {
      return { ok: false, stage: 'approve', problem: { code: 'invalid_input', message: 'Reload the page and try again.' }, retryId: form.key };
    }
    try {
      // Never with an Idempotency-Key: the API never stores this route's replies (a standing grant carries the password).
      const consent = await apiJson<AiConsentView>('/v1/ai/consents', { method: 'POST', body: grant.body });
      granted = { id: consent.id, mode: consent.mode };
      consentId = consent.id;
      consentMode = consent.mode;
    } catch (error) {
      const problem = grantProblem(toProblem(error), 'once', error instanceof ApiError ? retryAfterOf(error.body) : null, AI_CONSENT_MAX_CEILING_USD);
      return { ok: false, stage: 'approve', problem, retryId: form.key };
    }
  }

  try {
    const result = await apiJson<AiExecuteResponse>('/v1/ai/run', {
      method: 'POST',
      body: { ...form.run, consentId, ...reuseBody(form.reuse, true) },
      idempotencyKey: form.key,
      timeoutMs: API_LONG_TIMEOUT_MS,
    });
    const sent = await sentOf(sentPreviewId(result));
    // The approval line and its figures on this page change with every send.
    revalidatePath(page);
    return { ok: true, result, sent, nextId: crypto.randomUUID(), span: { start: form.run.startChar, end: form.run.endChar } };
  } catch (error) {
    const problem = toProblem(error);
    const refusal = error instanceof ApiError ? refusalOf(error.body, consentMode) : consentMode ? { consentMode } : null;
    const named = refusal ? { ...refusal, consentId: refusal.consentId ?? consentId } : null;
    const again = approveAgainHref(form.run.sourceId, problem.code, named, {
      provider: form.run.provider, tier: form.run.tier, startChar: form.run.startChar, endChar: form.run.endChar,
    }, AI_CONSENT_MAX_CEILING_USD);
    const pending = mayBeOnItsWay(problem);
    // Only an approval this press gave changes the page (its line, above this form). Drawing the page again after any
    // other refusal would replace the form, and the refusal with it, when the approval has ended or the source is now
    // never send to AI; the refusal says so itself, and the next visit shows the page as it now is.
    if (granted) revalidatePath(page);
    const scope = error instanceof ApiError ? capScopeOf(error.body) : null;
    return { ok: false, stage: 'run', problem, refusal: named, again, retryId: pending ? form.key : crypto.randomUUID(), repeat: pending ? form.reuse : undefined, granted, scope };
  }
}
