'use server';

// ADR-0021 §10: the organising page's server actions. Every call goes to the API over HTTP; the API enforces never-send,
// the caps, the run's approval and single-use previews whatever this page offers. "Ask every time": a preview of one
// part (`POST /v1/ai/preview`, task organise), then Send (`POST /v1/ai/execute`) with what was sent; when POII holds a
// stored answer for exactly that text (ADR-0018 §6), "Use it" (nothing sent, nothing spent) or "Run again". A run: approve it and
// start it, or start it under the standing approval in force (`POST /v1/ai/organise/runs`), and stop it
// (`POST /v1/jobs/:id/cancel`); of one source, or of a list (`from`, ADR-0021 §9) the API fixes when the run starts.
// Without JavaScript each form posts and the page is drawn again.
//
// ADR-0021 §8: "Approve for this source and start organising" gives an approval to ask once for this source naming
// organising (`POST /v1/ai/consents`), then starts the run under it; the approval stays for later runs of this source
// until it ends.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, type AiConsentsResponse, type AiConsentView, type AiExecuteResponse,
  type AiPreviewResponse, type AiSentView, type JobView, type MeResponse, type OrganiseRunStarted,
} from '@poii/contracts';
import { nextPress, reuseBody, reuseChoiceOf, runKeyOf, sentPreviewId, type ReuseChoice } from '@/app/ai/logic';
import type { ActionState } from '@/lib/action-state';
import { capScopeOf } from '@/lib/ai-allowance';
import { grantProblem, parseGrantForm } from '@/lib/ai-consent';
import { retryAfterOf } from '@/lib/ai-spending';
import { ApiError, apiJson, toProblem, type Problem } from '@/lib/api';
import { API_LONG_TIMEOUT_MS } from '@/lib/timeouts';
import { explainOrganiseCode, fromParam, isId, organiseHref, parseFrom, parseOrganisePreviewForm, parseRunStartForm } from './logic';

/** "What was sent" (ADR-0019 §6), read with the reply: the text, or why it is not shown, or why it could not be read. */
export type OrganiseSentResult = { ok: true; view: AiSentView } | { ok: false; problem: Problem };

export type OrganiseSendState =
  | { ok: true; result: AiExecuteResponse; sent: OrganiseSentResult }
  | {
      ok: false;
      problem: Problem;
      /** The Idempotency-Key of the next press: the same after no answer (the API replays it), a new one after a refusal. */
      retryId: string;
      /** After no answer: only the same choice again, under the same key. */
      repeat?: ReuseChoice;
    }
  | null;

/**
 * The API's problem in this page's words, when it has its own; the code stays as it is. ADR-0022: a `cap_reached` names
 * whose limit it was (`details.scope`), so the approver's own daily limit is said as such.
 */
const explained = (problem: Problem, error?: unknown): Problem => {
  const scope = error instanceof ApiError ? capScopeOf(error.body) : null;
  return { ...problem, message: explainOrganiseCode(problem.code, scope) ?? problem.message };
};

/**
 * Prepares the preview of one part (nothing is sent) and shows it. Its address names the provider too: a sent preview
 * can no longer be read, and without JavaScript the page is drawn again from this address after Send, so the Send
 * button and the reply keep the provider's name.
 */
export async function previewOrganiseAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseOrganisePreviewForm(fd);
  if (!parsed.ok) return { ok: false, problem: { code: 'invalid_input', message: parsed.message } };
  let preview: AiPreviewResponse;
  try {
    preview = await apiJson<AiPreviewResponse>('/v1/ai/preview', { method: 'POST', body: parsed.body });
  } catch (error) {
    return { ok: false, problem: explained(toProblem(error), error) };
  }
  redirect(organiseHref({ source: parsed.body.sourceId, preview: preview.previewId, provider: preview.provider }, 'organise-preview'));
}

async function sentOf(previewId: string): Promise<OrganiseSentResult> {
  try {
    return { ok: true, view: await apiJson<AiSentView>(`/v1/ai/sent/${encodeURIComponent(previewId)}`) };
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
}

/**
 * Sends exactly the previewed part ("Ask every time": Send, or "Run again" when POII holds a stored answer), or uses the
 * stored answer the preview named ("Use it": nothing is sent, nothing is spent; ADR-0018 §6). One Idempotency-Key per
 * drawing of the form, as on the finding-decisions page: after no answer the next press repeats it, so the API replays
 * the first answer instead of refusing the used preview; after a refusal a new one. Returns what the answer stored and
 * what was sent, or why nothing was sent.
 */
export async function executeOrganiseAction(_state: OrganiseSendState, fd: FormData): Promise<OrganiseSendState> {
  const previewId = fd.get('previewId');
  if (typeof previewId !== 'string' || !isId(previewId)) {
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
    // A stored answer used: what was sent is what its own request sent, when it was made.
    return { ok: true, result, sent: await sentOf(sentPreviewId(result)) };
  } catch (error) {
    const problem = explained(toProblem(error), error);
    return { ok: false, problem, ...(key ? nextPress(problem, key, choice, () => crypto.randomUUID()) : { retryId: crypto.randomUUID() }) };
  }
}

/** The run a refusal names: `409 conflict` when this form's Idempotency-Key already started one. */
function startedBefore(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.code !== 'conflict') return null;
  const details = (error.body as { details?: { jobId?: unknown } } | null)?.details;
  return typeof details?.jobId === 'string' && isId(details.jobId) ? details.jobId : null;
}

/**
 * ADR-0021 §9, §10: "Approve and start organising" (the run gets its own approval: the spending limit and the end from
 * the form) or "Start organising" under the standing approval in force. One `POST /v1/ai/organise/runs` with the form's
 * Idempotency-Key, so pressing twice starts one run; then the run's page. A refusal starts nothing and says why.
 */
export async function startRunAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseRunStartForm(fd, { expiryHours: AI_CONSENT_EXPIRY_HOURS, maxCeilingUsd: AI_CONSENT_MAX_CEILING_USD }, new Date());
  if (!parsed.ok) return { ok: false, problem: { code: 'invalid_input', message: parsed.message } };
  const { form } = parsed;
  // The run's page keeps what it organises: the source, or the list (a folder, a project, a saved view or a batch).
  const subject = { source: form.sourceId, from: form.from ? fromParam(form.from) : undefined };
  if (form.intent === 'source') {
    // ADR-0021 §8: first the approval for this source naming organising, then the run under it.
    const grant = parseGrantForm(fd, 'once', { expiryHours: AI_CONSENT_EXPIRY_HOURS, maxCeilingUsd: AI_CONSENT_MAX_CEILING_USD }, new Date());
    if (!grant.ok) return { ok: false, problem: { code: 'invalid_input', message: grant.message } };
    const body = grant.body;
    if (body.subject.kind !== 'source' || body.subject.id !== form.sourceId || body.provider !== form.body.provider
      || !body.tasks.some(t => t.task === 'organise' && t.tier === form.body.tier)) {
      return { ok: false, problem: { code: 'invalid_input', message: 'Reload the page and try again.' } };
    }
    // A second press of the same form (without JavaScript nothing stops one) uses the approval the first press gave: giving
    // another would replace it, and the run the first press started would stop at its next request.
    let consentId = await givenByThisForm(form.sourceId!, form.body.provider, form.body.tier, String(fd.get('drawnAt') ?? ''));
    if (!consentId) {
      try {
        // Never with an Idempotency-Key: the API never stores this route's replies.
        consentId = (await apiJson<AiConsentView>('/v1/ai/consents', { method: 'POST', body })).id;
      } catch (error) {
        return { ok: false, problem: grantProblem(toProblem(error), 'once', error instanceof ApiError ? retryAfterOf(error.body) : null, AI_CONSENT_MAX_CEILING_USD) };
      }
    }
    // The page shows the new approval's line from now on, whatever happens to the run.
    revalidatePath('/ai/organise');
    form.body.consentId = consentId;
  }
  let started: OrganiseRunStarted;
  try {
    started = await apiJson<OrganiseRunStarted>('/v1/ai/organise/runs', { method: 'POST', body: form.body, idempotencyKey: form.key });
  } catch (error) {
    const before = startedBefore(error);
    if (before) redirect(organiseHref({ ...subject, run: before }));
    const problem = explained(toProblem(error), error);
    // The approval for this source was given; only the run did not start. Say both.
    return {
      ok: false,
      problem: form.intent === 'source'
        ? { ...problem, message: `Your approval for this source was given, but the run was not started: ${problem.message} Reload the page to start a run under the approval.` }
        : problem,
    };
  }
  redirect(organiseHref({ ...subject, run: started.jobId }));
}

/**
 * The person's own approval in force for this source and provider naming organising at `tier`, given since the form was
 * drawn (`drawnAt`): one an earlier press of the same form gave. Null when there is none, or it cannot be told.
 */
async function givenByThisForm(sourceId: string, provider: string, tier: string, drawnAt: string): Promise<string | null> {
  const since = Date.parse(drawnAt);
  if (!Number.isFinite(since)) return null;
  try {
    const [me, list] = await Promise.all([apiJson<MeResponse>('/v1/me'), apiJson<AiConsentsResponse>('/v1/ai/consents')]);
    const found = list.consents.find(c => c.state === 'in_force' && c.grantedByActorId === me.actor.id && c.mode === 'once'
      && c.subject.kind === 'source' && c.subject.id === sourceId && c.provider === provider
      && c.tasks.some(t => t.task === 'organise' && t.tier === tier) && Date.parse(c.createdAt) >= since);
    return found?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Stop (ADR-0021 §9): a run still waiting ends at once; a running one stops after the request on its way, which finishes
 * and is counted. Either way the run's own approval ends with it.
 */
export async function stopRunAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const jobId = String(fd.get('jobId') ?? '');
  const sourceId = String(fd.get('sourceId') ?? '');
  const from = parseFrom(String(fd.get('from') ?? ''));
  if (!isId(jobId)) return { ok: false, problem: { code: 'invalid_input', message: 'The run is missing. Reload the page.' } };
  try {
    await apiJson<JobView>(`/v1/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', body: {} });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  redirect(organiseHref({ source: isId(sourceId) ? sourceId : undefined, from: from ? fromParam(from) : undefined, run: jobId, stopped: 1 }));
}
