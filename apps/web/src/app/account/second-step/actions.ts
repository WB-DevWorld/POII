'use server';

// Turning the second step on and off (ADR-0009 Amendment 1). The API decides everything; each change gives this browser a
// new session, which this server keeps. The key and the recovery codes go to this one page and are kept nowhere here.
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { SecondStepStartResponse } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiRaw, type Problem } from '@/lib/api';
import { parseSessionSetCookie, SESSION_COOKIE, sessionCookieOptions } from '@/lib/session';
import { clientAddressHeaders } from '../../signin/client-address';
import { isAppCode, secondStepFailure, secondStepProblem, typedCode } from '../../signin/second-step/messages';
import { keyOf } from './key';

/** `setup` stays through a wrong code, so the page that comes back, also without JavaScript, still shows the key. */
export type TurnOnState = { setup?: { uri: string; codes: string[] }; problem?: Problem } | null;

const PAGE = '/account/second-step';

async function call(path: string, body: Record<string, string>): Promise<Response | Problem> {
  try {
    const incoming = await headers();
    return await apiRaw(`/v1/auth/two-factor/${path}`, { method: 'POST', body, headers: clientAddressHeaders(name => incoming.get(name)) });
  } catch {
    return secondStepProblem('api_unreachable');
  }
}

/** Keeps the session the API gave this browser with the change, then shows the page with what is true now. */
async function finish(response: Response, done: 'on' | 'off'): Promise<never> {
  const issued = parseSessionSetCookie(response.headers.getSetCookie());
  if (issued) (await cookies()).set(SESSION_COOKIE, issued.value, sessionCookieOptions(issued, process.env.WEB_BASE_URL));
  redirect(`${PAGE}?done=${done}`);
}

/** Two sends of one form: the password, which answers with the key and the recovery codes, then the first code. */
export async function turnOnAction(state: TurnOnState, fd: FormData): Promise<TurnOnState> {
  if (!state?.setup) {
    const password = fd.get('password');
    if (typeof password !== 'string' || !password) return { problem: { code: 'invalid_input', message: 'Enter your POII password.' } };
    const response = await call('enable', { password });
    if (!(response instanceof Response)) return { problem: response };
    if (!response.ok) return { problem: await secondStepFailure(response) };
    const body = (await response.json()) as SecondStepStartResponse;
    if (!keyOf(body.totpURI)) return { problem: secondStepProblem('unknown_error') };
    return { setup: { uri: body.totpURI, codes: body.backupCodes } };
  }
  const { setup } = state;
  const code = typedCode(fd.get('code'));
  if (!isAppCode(code)) return { setup, problem: { code: 'invalid_input', message: 'Type the six digits your app shows.' } };
  const response = await call('verify-totp', { code });
  if (!(response instanceof Response)) return { setup, problem: response };
  if (!response.ok) return { setup, problem: await secondStepFailure(response) };
  return finish(response, 'on');
}

export async function turnOffAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const password = fd.get('password');
  const code = typedCode(fd.get('code'));
  if (typeof password !== 'string' || !password || !code) {
    return { ok: false, problem: { code: 'invalid_input', message: 'Enter your POII password and a code.' } };
  }
  const response = await call('disable', { password, code });
  if (!(response instanceof Response)) return { ok: false, problem: response };
  if (!response.ok) return { ok: false, problem: await secondStepFailure(response) };
  return finish(response, 'off');
}
