'use server';

// Joining POII by an invitation link (ADR-0016 slice 1). The person has no session yet: the link is checked and
// accepted as nobody (`anonymous`), with the CSRF header and the web app's Origin as every change. Accepting signs them
// in exactly as a password sign-in does, so the session cookie is copied the way app/signin/actions.ts copies it.
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ActionState } from '@/lib/action-state';
import { apiRaw, ApiError, toProblem } from '@/lib/api';
import { invitationRefusal, isInvitationSecret, joinProblem } from '@/lib/people';
import { accessLobbyMessage } from '@/app/signin/accesslobby/flow';
import { startJoin } from '@/app/signin/accesslobby/start';
import { parseSessionSetCookie, SESSION_COOKIE, sessionCookieOptions } from '@/lib/session';

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value : '';
};

const NOT_A_LINK: ActionState = { ok: false, problem: { code: 'invitation_not_found', message: 'This invitation link does not work.' } };

export async function acceptInvitationAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const secret = text(fd, 'secret');
  if (!isInvitationSecret(secret)) return NOT_A_LINK;
  const input = { displayName: text(fd, 'displayName').trim(), login: text(fd, 'login').trim(), password: text(fd, 'password'), again: text(fd, 'again') };
  const wrong = joinProblem(input);
  if (wrong) return { ok: false, problem: { code: 'invalid_input', message: wrong } };
  let response: Response;
  try {
    response = await apiRaw(`/v1/invitations/${secret}/accept`, {
      method: 'POST',
      anonymous: true,
      body: { login: input.login, password: input.password, displayName: input.displayName },
    });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  if (!response.ok) {
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const problem = toProblem(new ApiError(response.status, body));
    const refusal = invitationRefusal(problem.code);
    if (refusal) return { ok: false, problem: { ...problem, message: `${refusal.title}. ${refusal.message}` } };
    if (problem.code === 'login_taken') return { ok: false, problem: { ...problem, message: 'That login is taken. Choose another one.' } };
    return { ok: false, problem };
  }
  const issued = parseSessionSetCookie(response.headers.getSetCookie());
  // Joined, but the sign-in after it did not work (`signedIn: false`): the login and password they chose work.
  if (!issued) redirect('/signin?joined=1');
  (await cookies()).set(SESSION_COOKIE, issued.value, sessionCookieOptions(issued, process.env.WEB_BASE_URL));
  redirect('/start?notice=joined');
}

/**
 * Joining with an AccessLobby account in place of a login and password (ADR-0016 Amendment 1, part C): the browser goes
 * to AccessLobby and comes back to /signin/accesslobby/callback, where the API uses the invitation and signs them in.
 */
export async function joinWithAccessLobbyAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const secret = text(fd, 'secret');
  if (!isInvitationSecret(secret)) return NOT_A_LINK;
  const displayName = text(fd, 'displayName').trim();
  if (!displayName || displayName.length > 200) return { ok: false, problem: { code: 'invalid_input', message: 'Enter your name, up to 200 characters.' } };
  const started = await startJoin(secret, displayName);
  if ('code' in started) {
    const refusal = invitationRefusal(started.code);
    const message = refusal ? `${refusal.title}. ${refusal.message}` : accessLobbyMessage(started.code);
    return { ok: false, problem: { code: started.code, message: message ?? 'Joining with AccessLobby could not start. Try again.' } };
  }
  redirect(started.url);
}

/**
 * Someone else is signed in in this browser (the owner trying their own link, say). Joining would replace their
 * session, so the page asks them to sign out first; this does that and comes back to the same link.
 */
export async function signOutToJoinAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const secret = text(fd, 'secret');
  if (!isInvitationSecret(secret)) return NOT_A_LINK;
  try {
    await apiRaw('/v1/auth/sign-out', { method: 'POST', body: {} });
  } catch {
    // The cookie is dropped anyway; the API-side session expires on its own if the API was unreachable.
  }
  (await cookies()).delete(SESSION_COOKIE);
  redirect(`/invitations/${secret}`);
}
