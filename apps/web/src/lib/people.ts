// People and invitations (ADR-0016 slice 1): what the People page and the invitation page share. Pure helpers, so the
// rules are tested on their own (test/people.test.ts).
import type { MemberView } from '@poii/contracts';

/** An invitation secret as the API makes it: `poii_inv_` and 32 random bytes in base64url (43 characters). */
const SECRET = /^poii_inv_[A-Za-z0-9_-]{43}$/;

/** Whether a path segment can be an invitation secret at all; anything else is not sent to the API. */
export function isInvitationSecret(value: string | undefined): value is string {
  return typeof value === 'string' && SECRET.test(value);
}

/**
 * The link to send: the web app's own address and the path the API returned once (`/invitations/<secret>`). Null when
 * the path is not that shape, so nothing else can ever be shown as an invitation.
 */
export function invitationLink(path: string, origin: string): string | null {
  const match = /^\/invitations\/([^/?#]+)$/.exec(path);
  if (!match || !isInvitationSecret(match[1])) return null;
  try {
    return new URL(path, origin).href;
  } catch {
    return null;
  }
}

/** The owner's rules, as the API checks them (AcceptInvitationRequest). */
export const LOGIN_RULE = /^[A-Za-z0-9_.]{3,30}$/;
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

export type JoinInput = { login: string; password: string; again: string; displayName: string };

/** What is wrong with what a person typed to join, in their words; null when the API may be asked. */
export function joinProblem(input: JoinInput): string | null {
  if (!input.displayName.trim()) return 'Enter your name, as the others will see it.';
  if (input.displayName.trim().length > 200) return 'Your name can be at most 200 characters.';
  if (!LOGIN_RULE.test(input.login.trim())) return 'A login is 3 to 30 letters, digits, _ or . (no spaces).';
  if (input.password.length < PASSWORD_MIN) return `A password is at least ${PASSWORD_MIN} characters.`;
  if (input.password.length > PASSWORD_MAX) return `A password is at most ${PASSWORD_MAX} characters.`;
  if (input.password !== input.again) return 'The two passwords are not the same.';
  return null;
}

export type Refusal = { title: string; message: string; signIn?: boolean };

/** Why an invitation link cannot be used, by the API's code; null for a code that is not about the link. */
export function invitationRefusal(code: string): Refusal | null {
  switch (code) {
    case 'invitation_not_found':
      return {
        title: 'This link does not work',
        message: 'Check that you have the whole link. If it still does not work, ask the person who invited you for a new one.',
      };
    case 'invitation_used':
      return { title: 'This link has been used', message: 'Each link works once. If you joined with it, sign in with your login and password.', signIn: true };
    case 'invitation_expired':
      return { title: 'This link has expired', message: 'A link works for 7 days. Ask the person who invited you for a new one.' };
    case 'invitation_revoked':
      return { title: 'This link was withdrawn', message: 'The person who made it withdrew it. Ask them for a new one if you still need to join.' };
    case 'invitations_need_local_signin':
      return {
        title: 'This POII does not take invitations',
        message: 'Invitations need POII’s own sign-in, with a login and a password, and this POII runs without it.',
      };
    default:
      return null;
  }
}

/** The owner first, then the people still here (oldest first), then those removed (most recently removed first). */
export function orderMembers(members: MemberView[]): MemberView[] {
  const rank = (m: MemberView) => (m.role === 'owner' ? 0 : m.removedAt ? 2 : 1);
  return [...members].sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank) return byRank;
    if (a.removedAt && b.removedAt) return b.removedAt.localeCompare(a.removedAt);
    return a.joinedAt.localeCompare(b.joinedAt);
  });
}

/**
 * The initials in a person's round mark on People (the New look's avatar): the first letter of the first two words of
 * their name, in capitals; one letter for a one-word name, and "?" when the name has no letter at all.
 */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).map(word => Array.from(word).find(ch => /\p{L}|\p{N}/u.test(ch))).filter((ch): ch is string => !!ch);
  if (!words.length) return '?';
  return words.slice(0, 2).join('').toUpperCase();
}
