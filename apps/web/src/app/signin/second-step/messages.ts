// Plain words for what the API answers about the second step (ADR-0009 Amendment 2). Server-only. Used by the sign-in page's second page and by Account's "Second step".
import type { Problem } from '@/lib/api';
import { errorCode } from '../accesslobby/flow';

const MESSAGES: Record<string, string> = {
  invalid_code: 'That code is not right. Check that the clock of your phone is right, then type the code the app shows now.',
  code_already_used: 'That code was already used. Wait until the app shows the next one, then type that.',
  invalid_backup_code: 'That recovery code is not right, or it was already used. Each one works once.',
  invalid_two_factor_cookie: 'This sign-in took too long or was already finished. Start again with your password.',
  too_many_attempts_request_new_code: 'Too many wrong codes. Start again with your password.',
  account_temporarily_locked: 'Too many wrong codes. Wait 15 minutes, then try again.',
  too_many_attempts: 'Too many attempts; try again in a few seconds.',
  invalid_password: 'The password is wrong. Nothing was changed.',
  second_step_already_on: 'The second step is already on.',
  totp_already_enabled: 'The second step is already on.',
  second_step_off: 'The second step is already off.',
  totp_not_enabled: 'Start again: this key is no longer waiting for a code.',
  second_step_busy: 'Another change of your second step is under way. Try again in a moment.',
  password_session_required: 'You signed in with AccessLobby. Sign out, sign in with your POII password, and change the second step then.',
  membership_removed: 'You were removed from this workspace.',
  not_a_member: 'You are not a member of this workspace.',
  api_unreachable: 'The POII API is not reachable right now. Nothing was changed.',
};

export function secondStepProblem(code: string): Problem {
  const plain = MESSAGES[code] ?? 'That did not work. Try again.';
  return { code, message: plain, plain };
}

export async function secondStepFailure(response: Response): Promise<Problem> {
  // Two refusals answer 429: the account's own lock names itself; the limit per address does not.
  if (response.status === 429) {
    const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
    return secondStepProblem(body?.code === 'ACCOUNT_TEMPORARILY_LOCKED' ? 'account_temporarily_locked' : 'too_many_attempts');
  }
  return secondStepProblem(await errorCode(response));
}

/** A code as typed or pasted: an app shows "123 456". */
export const typedCode = (value: FormDataEntryValue | null): string => (typeof value === 'string' ? value.replace(/\s/g, '').slice(0, 64) : '');

/** Six digits come from the app; anything else is taken as a recovery code. */
export const isAppCode = (code: string): boolean => /^\d{6}$/.test(code);
