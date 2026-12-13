'use server';

// AI spending (ADR-0015 §11): the owner changes one limit, with the password entered again. The API decides everything
// (`manage_caps`, password sign-in, the attempt limit, the password, the bounds); this action only reads the form and
// puts the API's refusals in plain words. The password goes to the API in this one request and nowhere else: it is not
// logged, not returned in the action's state and never put back into the form.
//
// ADR-0019: "Your AI approvals". The owner gives a standing approval with the password entered again, handled exactly
// like a limit; anyone withdraws their own approval, and the owner anyone's, without a password.
//
// ADR-0021 §8: "Approve again with organising added". A person's own approval in force that does not name organising
// (one source, or standing) is given again as a NEW approval with the same terms plus organising; the API ends the old one
// as replaced in the same transaction, and never changes it. A standing one needs the password again, as when it was given.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  AI_CAP_MAX_USD, AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, type AiCapsResponse, type AiConsentDetail, type AiConsentsResponse,
  type AiConsentView,
} from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import {
  grantedWords, grantProblem, mayAddOrganising, organiseAddedBody, organiseReturnPath, parseGrantForm, parseOrganiseAgainForm, withdrawReturnPath,
  withQuery,
} from '@/lib/ai-consent';
import { capChangeProblem, changedWords, parseCapForm, retryAfterOf } from '@/lib/ai-spending';
import { ApiError, apiJson, toProblem } from '@/lib/api';
import { currentMe } from '@/lib/me';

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
  const asked = typeof fd.get('back') === 'string' ? (fd.get('back') as string) : '';
  // ADR-0021 §8: the organising page of a source or a list, as its own address only; else the pages a withdrawal knows.
  const back = organiseReturnPath(asked) ?? withdrawReturnPath(asked);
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
  redirect(`${withQuery(back, 'withdrawn', id)}${back === PATH ? '#approvals' : ''}`);
}

/**
 * ADR-0021 §8: "Approve again with organising added". Reads the approval as it is now (`GET /v1/ai/consents/:id`), so the
 * new one takes exactly its terms, and gives a new approval with organising added at the model chosen
 * (`POST /v1/ai/consents` with `replacesConsentId`). Only the person's own approval in force that does not name
 * organising; a standing one needs the password, which goes to the API in that one request and nowhere else. Then back
 * to the organising page it was opened from, or to the new approval's page.
 */
export async function organiseAgainAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseOrganiseAgainForm(fd);
  if (!parsed.ok) return { ok: false, problem: { code: 'invalid_input', message: parsed.message } };
  const { consentId, tier, currentPassword, back } = parsed.form;
  let consent: AiConsentDetail;
  try {
    consent = await apiJson<AiConsentDetail>(`/v1/ai/consents/${encodeURIComponent(consentId)}`);
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  const me = await currentMe();
  const actorId = me?.actor.id ?? null;
  if (!mayAddOrganising(consent, actorId)) {
    // A second press of the same form (without JavaScript nothing stops one): the first press replaced it already.
    const given = consent.endReason === 'replaced' ? await replacementNamingOrganise(consent.id, actorId) : null;
    if (given) organiseAgainDone(given, consent.id, back);
    return {
      ok: false,
      problem: {
        code: 'invalid_input',
        message: 'Only your own approval in force that does not name organising yet can be approved again with organising added. Nothing was changed.',
      },
    };
  }
  const body = organiseAddedBody(consent, tier, currentPassword);
  if (!body.ok) return { ok: false, problem: { code: 'invalid_input', message: body.message } };
  let granted: AiConsentView;
  try {
    // Never with an Idempotency-Key: the body may carry the password, and the API never stores this route's replies.
    granted = await apiJson<AiConsentView>('/v1/ai/consents', { method: 'POST', body: body.body });
  } catch (error) {
    const retryAfter = error instanceof ApiError ? retryAfterOf(error.body) : null;
    return { ok: false, problem: grantProblem(toProblem(error), consent.mode, retryAfter, AI_CONSENT_MAX_CEILING_USD) };
  }
  organiseAgainDone(granted.id, consent.id, back);
}

/**
 * After approving again: back to the organising page it was opened from, or to the new approval's page, at the notice
 * that says so (`#approved-again`; without it, a browser posting without JavaScript keeps the form page's own anchor).
 */
function organiseAgainDone(newId: string, oldId: string, back: string | null): never {
  revalidatePath(PATH);
  if (back) {
    revalidatePath('/ai/organise');
    redirect(`${withQuery(back, 'approved', 'again')}#approved-again`);
  }
  redirect(`${withQuery(`/settings/ai/approvals/${encodeURIComponent(newId)}`, 'again', oldId)}#approved-again`);
}

/** The person's own approval in force that replaced `consentId` and names organising, or null (also when it cannot be told). */
async function replacementNamingOrganise(consentId: string, actorId: string | null): Promise<string | null> {
  if (!actorId) return null;
  try {
    const list = await apiJson<AiConsentsResponse>('/v1/ai/consents');
    const found = list.consents.find(c => c.replacesConsentId === consentId && c.state === 'in_force' && c.grantedByActorId === actorId
      && c.tasks.some(t => t.task === 'organise'));
    return found?.id ?? null;
  } catch {
    return null;
  }
}
