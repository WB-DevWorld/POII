// ADR-0016 §3: a person's membership is checked on every request (ContextInterceptor) and before every job
// (JobRunner), so a removal takes effect on the very next one. The role of the active membership is what
// authorization.ts decides by; it never comes from the actor row or from the request.
// ADR-0022: for an approver, the owner's AI allowance is read with the membership (one query), so taking it away also
// takes effect on the next request; authorization.ts grants `ai_execute` (and `ai_top_tier`) from it.
import { and, eq, isNull } from 'drizzle-orm';
import { memberAiAllowance, workspaceMember } from '../db/schema/index.js';
import type { ActorRow, Exec } from '../db/types.js';
import { AppError } from './errors.js';
import type { MemberRole } from '../authorization/authorization.js';
import type { ContextActor } from './request-context.js';

/** 401: this person was removed from the workspace. Their sessions were ended when they were removed. */
export const membershipRemoved = () => new AppError(401, 'membership_removed', 'You were removed from this workspace');
/** 401: this person has no membership in the workspace at all. */
export const notAMember = () => new AppError(401, 'not_a_member', 'You are not a member of this workspace');

/**
 * The actor with the role of its active membership in `workspaceId`. A person without one is refused (401
 * `membership_removed` or `not_a_member`); every other kind of actor is returned as it is (an agent token carries its
 * scopes; AI and system actors hold no capability). `adminRole` is `Settings.teamAdmin`: while it is off, a stored admin
 * is an approver, so switching team admin off takes the admin's extra powers away on the next request.
 */
export async function withMembership(exec: Exec, who: ActorRow, workspaceId: string, adminRole = false): Promise<ContextActor> {
  if (who.kind !== 'person') return who;
  const row = (await exec.select({
    role: workspaceMember.role, removedAt: workspaceMember.removedAt,
    aiAllowed: memberAiAllowance.allowed, aiTopTier: memberAiAllowance.topTierAllowed,
  }).from(workspaceMember)
    .leftJoin(memberAiAllowance, and(eq(memberAiAllowance.workspaceId, workspaceMember.workspaceId), eq(memberAiAllowance.actorId, workspaceMember.actorId)))
    .where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.actorId, who.id))).limit(1))[0];
  if (!row) throw notAMember();
  if (row.removedAt) throw membershipRemoved();
  // Only an approver's allowance counts (authorization.ts ignores it on any other role too).
  const aiAllowance = row.role === 'approver' && row.aiAllowed === true ? { topTier: row.aiTopTier === true } : null;
  return { ...who, role: row.role === 'admin' && !adminRole ? 'approver' : row.role, aiAllowance };
}

/** The role of an actor's active membership in `workspaceId`, or null (not a member, or removed). */
export async function activeRoleOf(exec: Exec, workspaceId: string, actorId: string): Promise<MemberRole | null> {
  const row = (await exec.select({ role: workspaceMember.role }).from(workspaceMember)
    .where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.actorId, actorId), isNull(workspaceMember.removedAt))).limit(1))[0];
  return row?.role ?? null;
}
