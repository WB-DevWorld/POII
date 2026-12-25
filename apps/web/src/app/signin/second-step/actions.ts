'use server';

// The second page of a password sign-in (ADR-0009 Amendment 2): the code. The API holds the waiting sign-in; this server
// passes on the browser's cookie for it and, once the code is right, keeps the session the API then gives.
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ActionState } from '@/lib/action-state';
import { apiRaw } from '@/lib/api';
import {
  parseSessionSetCookie, safeNextPath, SECOND_STEP_COOKIE, SECOND_STEP_COOKIE_PATH, secondStepCookieHeader, SESSION_COOKIE, sessionCookieOptions,
} from '@/lib/session';
import { clientAddressHeaders } from '../client-address';
import { isAppCode, secondStepFailure, secondStepProblem, typedCode } from './messages';

export async function secondStepAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const code = typedCode(fd.get('code'));
  if (!code) return { ok: false, problem: { code: 'invalid_input', message: 'Type the code.' } };
  const store = await cookies();
  const cookie = secondStepCookieHeader(store.get(SECOND_STEP_COOKIE)?.value);
  if (!cookie) return { ok: false, problem: secondStepProblem('invalid_two_factor_cookie') };
  let response: Response;
  try {
    const incoming = await headers();
    response = await apiRaw(`/v1/auth/two-factor/${isAppCode(code) ? 'verify-totp' : 'verify-backup-code'}`, {
      method: 'POST',
      body: { code },
      // Whoever else is signed in in this browser: the code is for the waiting sign-in only.
      anonymous: true,
      headers: { ...clientAddressHeaders(name => incoming.get(name)), cookie },
    });
  } catch {
    return { ok: false, problem: secondStepProblem('api_unreachable') };
  }
  if (!response.ok) return { ok: false, problem: await secondStepFailure(response) };
  const issued = parseSessionSetCookie(response.headers.getSetCookie());
  if (!issued) return { ok: false, problem: { code: 'no_session', message: 'The API did not issue a session.' } };
  store.set(SESSION_COOKIE, issued.value, sessionCookieOptions(issued, process.env.WEB_BASE_URL));
  store.delete({ name: SECOND_STEP_COOKIE, path: SECOND_STEP_COOKIE_PATH });
  const next = fd.get('next');
  redirect(safeNextPath(typeof next === 'string' ? next : null));
}
