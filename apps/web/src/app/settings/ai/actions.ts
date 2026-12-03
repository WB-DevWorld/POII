'use server';

// AI spending (ADR-0015 §11): the owner changes one limit, with the password entered again. The API decides everything
// (`manage_caps`, password sign-in, the attempt limit, the password, the bounds); this action only reads the form and
// puts the API's refusals in plain words. The password goes to the API in this one request and nowhere else: it is not
// logged, not returned in the action's state and never put back into the form.
import { revalidatePath } from 'next/cache';
import { AI_CAP_MAX_USD, type AiCapsResponse } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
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
