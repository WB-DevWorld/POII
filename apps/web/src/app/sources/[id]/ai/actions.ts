'use server';

// #13 AI server actions. Every call goes to the API over HTTP; the API enforces never-send, caps, approvals and
// single-use previews whatever this page offers. ADR-0019: a send under an approval (`POST /v1/ai/run`), giving an
// approval to ask once first when the person chose "Ask once", and "What was sent" with every reply.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, type AiConsentView, type AiExecuteResponse, type AiPreviewResponse, type AiSentView,
} from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { grantProblem, parseGrantForm } from '@/lib/ai-consent';
import { retryAfterOf } from '@/lib/ai-spending';
import { ApiError, apiJson, toProblem, type Problem } from '@/lib/api';
import { API_LONG_TIMEOUT_MS } from '@/lib/timeouts';
import { aiPageHref, approveAgainHref, parsePreviewForm, parseRunForm, refusalOf, type AiRefusal } from './logic';

/** "What was sent" (ADR-0019 §6), read with the reply: the text, or why it is not shown, or why it could not be read. */
export type SentResult = { ok: true; view: AiSentView } | { ok: false; problem: Problem };

export type AiSendState =
  | { ok: true; result: AiExecuteResponse; sent: SentResult }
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
      retryKey?: string;
      /** The approval given in this request when the send under it then failed: the next click sends under it. */
      granted?: Pick<AiConsentView, 'id' | 'mode'> | null;
    }
  | null;

/** Creates a preview (nothing is sent) and shows it. */
export async function previewAiAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parsePreviewForm(fd);
  if (!parsed.ok) return { ok: false, problem: { code: 'invalid_input', message: parsed.message } };
  let preview: AiPreviewResponse;
  try {
    preview = await apiJson<AiPreviewResponse>('/v1/ai/preview', { method: 'POST', body: parsed.body });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  redirect(aiPageHref(parsed.body.sourceId, { preview: preview.previewId }));
}

/** ADR-0019 §6: what was sent with a reply, rebuilt by the API and shown only when its sha256 matches. */
async function sentOf(previewId: string): Promise<SentResult> {
  try {
    return { ok: true, view: await apiJson<AiSentView>(`/v1/ai/sent/${encodeURIComponent(previewId)}`) };
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
}

/** Sends exactly the previewed text ("Ask every time"). Returns the new candidates and what was sent, or why nothing was sent. */
export async function executeAiAction(_state: AiSendState, fd: FormData): Promise<AiSendState> {
  const previewId = fd.get('previewId');
  if (typeof previewId !== 'string' || !previewId) return { ok: false, problem: { code: 'invalid_input', message: 'The preview is missing.' } };
  try {
    const result = await apiJson<AiExecuteResponse>('/v1/ai/execute', { method: 'POST', body: { previewId }, timeoutMs: API_LONG_TIMEOUT_MS });
    return { ok: true, result, sent: await sentOf(result.previewId) };
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
}

/** No answer, or POII failed: the request may be on its way, so the next click repeats the same key. */
const mayBeOnItsWay = (problem: Problem) =>
  problem.code === 'api_timeout' || problem.code === 'api_unreachable' || problem.code === 'unknown_error' || (problem.status ?? 0) >= 500;

/**
 * ADR-0019 §5: "Approve and find decisions" (`approve`: give an approval to ask once for this source, then send under
 * it) and "Find decisions" under the approval in force (`consent`). One `POST /v1/ai/run` with the form's
 * Idempotency-Key, then "What was sent". A refusal comes back with its reason and, when an approval would help, the
 * "Ask once" form filled in to approve again.
 */
export async function runAiAction(_state: AiSendState, fd: FormData): Promise<AiSendState> {
  const parsed = parseRunForm(fd);
  if (!parsed.ok) return { ok: false, stage: 'run', problem: { code: 'invalid_input', message: parsed.message }, retryKey: crypto.randomUUID() };
  const { form } = parsed;
  const page = `/sources/${encodeURIComponent(form.run.sourceId)}/ai`;
  let consentId = form.consentId;
  let consentMode = form.consentMode;
  let granted: Pick<AiConsentView, 'id' | 'mode'> | null = null;

  if (form.intent === 'approve') {
    const limits = { expiryHours: AI_CONSENT_EXPIRY_HOURS, maxCeilingUsd: AI_CONSENT_MAX_CEILING_USD };
    const grant = parseGrantForm(fd, 'once', limits, new Date());
    if (!grant.ok) return { ok: false, stage: 'approve', problem: { code: 'invalid_input', message: grant.message }, retryKey: form.key };
    if (grant.body.subject.kind !== 'source' || grant.body.subject.id !== form.run.sourceId) {
      return { ok: false, stage: 'approve', problem: { code: 'invalid_input', message: 'Reload the page and try again.' }, retryKey: form.key };
    }
    try {
      // Never with an Idempotency-Key: the API never stores this route's replies (a standing grant carries the password).
      const consent = await apiJson<AiConsentView>('/v1/ai/consents', { method: 'POST', body: grant.body });
      granted = { id: consent.id, mode: consent.mode };
      consentId = consent.id;
      consentMode = consent.mode;
    } catch (error) {
      const problem = grantProblem(toProblem(error), 'once', error instanceof ApiError ? retryAfterOf(error.body) : null, AI_CONSENT_MAX_CEILING_USD);
      return { ok: false, stage: 'approve', problem, retryKey: form.key };
    }
  }

  try {
    const result = await apiJson<AiExecuteResponse>('/v1/ai/run', {
      method: 'POST',
      // ADR-0018 §6 (#202): under an approval the API reuses a stored answer unless told not to. This page does not show a
      // reuse yet (its cost, its "What was sent" and the rejected drafts it leaves out), so it always sends, as it did
      // before #202, until the reuse screens land.
      body: { ...form.run, consentId, reuse: false },
      idempotencyKey: form.key,
      timeoutMs: API_LONG_TIMEOUT_MS,
    });
    const sent = await sentOf(result.previewId);
    // The approval line and its figures on this page change with every send.
    revalidatePath(page);
    return { ok: true, result, sent };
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
    return { ok: false, stage: 'run', problem, refusal: named, again, retryKey: pending ? form.key : crypto.randomUUID(), granted };
  }
}
