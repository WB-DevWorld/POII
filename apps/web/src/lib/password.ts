// Changing and resetting a password (ADR-0009 Amendment 1): what the two pages, and the People page that hands out a
// reset link, share. Pure helpers, so the rules are tested on their own (test/password.test.ts). The API decides again.
import type { Problem } from './api';
import { PASSWORD_MAX, PASSWORD_MIN } from './people';

/** A reset link's secret as the API makes it: `poii_rst_` and 32 random bytes in base64url (43 characters). */
const SECRET = /^poii_rst_[A-Za-z0-9_-]{43}$/;

/** Whether a path segment can be a reset link's secret at all; anything else is not sent to the API. */
export function isResetSecret(value: string | undefined): value is string {
  return typeof value === 'string' && SECRET.test(value);
}

/** The link to pass on: the web app's own address and the path the API returned once. Null for any other shape. */
export function passwordResetLink(path: string, origin: string): string | null {
  const match = /^\/reset-password\/([^/?#]+)$/.exec(path);
  if (!match || !isResetSecret(match[1])) return null;
  try {
    return new URL(path, origin).href;
  } catch {
    return null;
  }
}

/** What is wrong with a new password typed twice, in the person's words; null when the API may be asked. */
export function newPasswordProblem(password: string, again: string): string | null {
  if (password.length < PASSWORD_MIN) return `A password is at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `A password is at most ${PASSWORD_MAX} characters.`;
  if (password !== again) return 'The two new passwords are not the same.';
  return null;
}

const tooMany = (seconds: number | null) => `Too many attempts; try again ${seconds ? `in ${seconds} s` : 'in a moment'}.`;

/** The words for a refused change of one's own password (Better Auth's codes, in lower case). */
export function changePasswordProblem(problem: Problem, retryAfterSeconds: number | null): Problem {
  if (problem.status === 429) return { ...problem, code: 'too_many_attempts', message: tooMany(retryAfterSeconds) };
  switch (problem.code) {
    case 'invalid_password':
      return { ...problem, message: 'The current password is not right. Your password was not changed.' };
    case 'password_too_short':
      return { ...problem, message: `A password is at least ${PASSWORD_MIN} characters.` };
    case 'password_too_long':
      return { ...problem, message: `A password is at most ${PASSWORD_MAX} characters.` };
    case 'credential_account_not_found':
      return { ...problem, message: 'You sign in without a POII password, so there is none to change.' };
    default:
      return problem;
  }
}

/** The words for a refused use of a reset link. */
export function resetPasswordProblem(problem: Problem, retryAfterSeconds: number | null): Problem {
  if (problem.status === 429) return { ...problem, code: 'too_many_attempts', message: tooMany(retryAfterSeconds) };
  if (problem.code === 'password_reset_not_valid') return { ...problem, status: undefined, message: `${RESET_REFUSED.title}. ${RESET_REFUSED.message}` };
  return problem;
}

/** One refusal for every link that does not work: whether an account exists is never said. */
export const RESET_REFUSED = {
  title: 'This link does not work',
  message: 'A link works once, for one hour, and a newer one takes its place. Check that you have the whole link, or ask the person who gave it to you for a new one.',
} as const;

/** The seconds a 429 asks to wait, from either header the API uses; null when it says none. */
export function retryAfterSeconds(headers: Pick<Headers, 'get'>): number | null {
  const wait = Number(headers.get('retry-after') ?? headers.get('x-retry-after'));
  return Number.isFinite(wait) && wait > 0 ? Math.ceil(wait) : null;
}
