// Who is asking, read once per request and shared by the menu and the pages that need it. Project API rules (14 Dec
// 2026): a page reuses the copy the menu already read instead of asking the API again. On a page with the menu it is
// the frame call's answer (lib/frame); elsewhere, or when the frame call failed other than for being signed out, it is
// GET /v1/me.
import { cache } from 'react';
import type { MeResponse } from '@poii/contracts';
import { apiJson, signInPath, toProblem, type Result } from './api';
import { frameCall } from './frame';

/** The one call of this request, never redirecting; a navigation error (a redirect, not found) is passed on. */
const meCall = cache(async (): Promise<Result<MeResponse>> => {
  const frame = await frameCall();
  if (frame?.ok) return { ok: true, data: frame.data.me };
  if (frame && frame.problem.status === 401) return frame;
  try {
    return { ok: true, data: await apiJson<MeResponse>('/v1/me') };
  } catch (error) {
    const { unstable_rethrow } = await import('next/navigation');
    unstable_rethrow(error);
    return { ok: false, problem: toProblem(error) };
  }
});

/**
 * The signed-in person or token, or null when nobody is signed in or the API cannot say. Never redirects: the menu
 * and the invitation page use it while nobody is signed in, and a page that needs someone uses `meTry`.
 */
export const currentMe = cache(async (): Promise<MeResponse | null> => {
  const result = await meCall();
  return result.ok ? result.data : null;
});

/**
 * `apiTry('/v1/me')` for a page, from the same call as the menu's `currentMe`: a page that shows a notice when the API
 * cannot say who is asking gets the problem, and a 401 (signed out under local-signin) sends the browser to the sign-in
 * page, as apiTry does.
 */
export async function meTry(): Promise<Result<MeResponse>> {
  const result = await meCall();
  if (!result.ok && result.problem.status === 401) {
    const { redirect } = await import('next/navigation');
    redirect(await signInPath());
  }
  return result;
}
