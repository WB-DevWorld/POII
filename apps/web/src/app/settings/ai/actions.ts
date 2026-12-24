'use server';

// AI spending (ADR-0015 §11): the owner changes one limit, with the password entered again. The API decides everything
// (`manage_caps`, password sign-in, the attempt limit, the password, the bounds); this action only reads the form and
// puts the API's refusals in plain words. The password goes to the API in this one request and nowhere else: it is not
// logged, not returned in the action's state and never put back into the form.
//
// ADR-0019: "Your AI approvals". The owner gives a standing approval with the password entered again, handled exactly
// like a limit; anyone withdraws their own approval, and the owner anyone's, without a password.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  AI_CAP_MAX_USD, AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, type AiCapsResponse, type AiConsentView,
} from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { grantedWords, grantProblem, parseGrantForm, withdrawReturnPath } from '@/lib/ai-consent';
import { capChangeProblem, changedWords, parseCapForm, retryAfterOf } from '@/lib/ai-spending';
import { ApiError, apiJson, toProblem } from '@/lib/api';

const PATH = '/settings/ai';

export async function changeCapAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseCapForm(fd, AI_CAP_MAX_USD);
  if (!parsed.ok) return { ok: false, problem: { code: 'invalid_input', message: parsed.message } };
  const { provider, period } = parsed.body;
  let caps: AiCapsResponse;
  try {
    // Never with an Idempotency-Key: the body carries the password, and the API never stores this route's replies.
    caps = await apiJson<AiCapsResponse>('/v1/ai/caps', { method: 'PUT', body: parsed.body });
  } catch (error) {
    return { ok: false, problem: capChangeProblem(toProblem(error), AI_CAP_MAX_USD, error instanceof ApiError ? retryAfterOf(error.body) : null) };
  }
  revalidatePath(PATH);
  return { ok: true, message: changedWords(caps.caps, provider, period) };
}

/** ADR-0019 §4: the owner gives a standing approval for the whole workspace, with the password entered again. */
export async function grantStandingAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const limits = { expiryHours: AI_CONSENT_EXPIRY_HOURS, maxCeilingUsd: AI_CONSENT_MAX_CEILING_USD };
  const parsed = parseGrantForm(fd, 'standing', limits, new Date());
  if (!parsed.ok) return { ok: false, problem: { code: 'invalid_input', message: parsed.message } };
  let consent: AiConsentView;
  try {
    // Never with an Idempotency-Key: the body carries the password, and the API never stores this route's replies.
    consent = await apiJson<AiConsentView>('/v1/ai/consents', { method: 'POST', body: parsed.body });
  } catch (error) {
    const retryAfter = error instanceof ApiError ? retryAfterOf(error.body) : null;
    return { ok: false, problem: grantProblem(toProblem(error), 'standing', retryAfter, AI_CONSENT_MAX_CEILING_USD) };
  }
  revalidatePath(PATH);
  return { ok: true, message: grantedWords(consent) };
}

/**
 * ADR-0019 §4: withdraws an approval, the person's own or (the owner) anyone's, with no password. It takes effect on
 * the next request; one already on its way finishes and is counted. Back to the page it was pressed on.
 */
export async function withdrawConsentAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = fd.get('consentId');
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return { ok: false, problem: { code: 'invalid_input', message: 'The approval is missing. Reload the page.' } };
  const back = withdrawReturnPath(typeof fd.get('back') === 'string' ? (fd.get('back') as string) : '');
  try {
    await apiJson<null>(`/v1/ai/consents/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (error) {
    const problem = toProblem(error);
    return {
      ok: false,
      problem: problem.code === 'forbidden'
        ? { ...problem, message: 'Only the person who gave this approval, or the owner, can withdraw it. Nothing was changed.' }
        : problem,
    };
  }
  revalidatePath(PATH);
  redirect(`${back}?withdrawn=${encodeURIComponent(id)}${back === PATH ? '#approvals' : ''}`);
}
