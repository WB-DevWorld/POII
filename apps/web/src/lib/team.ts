// Team admin (ADR-0016 Amendment 1, part B): what the page and its actions share. Pure helpers (test/team.test.ts).
import type { AssignableRole, MemberRole, TeamMemberView } from '@poii/contracts';
import type { Problem } from './api';

export const TEAM_PAGE = 50;
const ASSIGNABLE: readonly AssignableRole[] = ['viewer', 'approver', 'admin'];

export const isAssignableRole = (value: string): value is AssignableRole => (ASSIGNABLE as readonly string[]).includes(value);

/** The roles this person can be moved to by someone who may, or may not, make admins; never the one they have. */
export function rolesToOffer(current: MemberRole, canManageAdmins: boolean): AssignableRole[] {
  return ASSIGNABLE.filter(role => role !== current && (role !== 'admin' || canManageAdmins));
}

export function signInWords(member: Pick<TeamMemberView, 'password' | 'accessLobby'>): string {
  if (member.password && member.accessLobby) return 'Password or AccessLobby';
  return member.accessLobby ? 'AccessLobby' : member.password ? 'Password' : 'No sign-in';
}

export function sessionWords(sessions: number): string {
  return sessions === 0 ? 'Not signed in' : sessions === 1 ? 'Signed in on 1 browser' : `Signed in on ${sessions} browsers`;
}

/** Where a page starts: a whole number of pages in, or the first. */
export function teamOffset(value: string | string[] | undefined): number {
  const n = typeof value === 'string' && /^\d{1,6}$/.test(value) ? Number(value) : 0;
  return n - (n % TEAM_PAGE);
}

/** The page's words for the API's refusals; anything else is shown as the API said it. */
export function teamProblem(problem: Problem): Problem {
  if (problem.code === 'role_not_allowed') return { ...problem, message: 'Only the owner makes an admin, or changes one.' };
  if (problem.code === 'owner_cannot_be_changed') return { ...problem, message: 'The owner’s role and sign-ins cannot be changed here.' };
  if (problem.status === 404) return { ...problem, message: 'This person is no longer in. Reload the page to see who is.' };
  return problem;
}
