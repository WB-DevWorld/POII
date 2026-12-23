// Team admin (ADR-0016 Amendment 1, part B; docs/api.md "Team admin"): who is in and how they sign in, changing a
// person's role, and ending their sign-ins. Registered only while POII_TEAM_ADMIN_ENABLED=true. The owner may do all of
// it; an admin everything but touch an admin or make one (`manage_admins`). Nobody changes the owner here, and so nobody
// changes themself: the owner is the owner, and an admin would need `manage_admins`.
import { Inject, Injectable } from '@nestjs/common';
import { aiProviders, type AssignableRole, type EndSessionsResponse, type SetMemberRoleResponse, type TeamQuery, type TeamResponse } from '@poii/contracts';
import { and, asc, count, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { lockProvider } from '../../ai/caps.js';
import { can, requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { AI_EXECUTION_PORT, DB, SETTINGS } from '../../common/tokens.js';
import { iso } from '../../common/util.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { actor, authAccount, authSession, authUser, identityLink, invitation, memberAiAllowance, workspaceMember } from '../../db/schema/index.js';
import type { WorkspaceMemberRow } from '../../db/schema/people.js';
import type { Exec } from '../../db/types.js';
import type { AiExecutionPort } from '../../ports/ai-execution.js';
import { revokeInvitationsMadeBy } from './people.service.js';

@Injectable()
export class TeamAdminService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(AI_EXECUTION_PORT) private readonly ai: AiExecutionPort,
  ) {}

  /** The people who are in, a page at a time, with their sign-ins; three queries, whatever the number of people. */
  async overview(ctx: RequestContext, query: TeamQuery): Promise<TeamResponse> {
    requireCapability(ctx.actor, 'manage_roles');
    const now = new Date();
    const inWorkspace = and(eq(workspaceMember.workspaceId, ctx.workspace.id), isNull(workspaceMember.removedAt));
    const [members, [people], [open]] = await Promise.all([
      this.db.orm.select({
        actorId: workspaceMember.actorId, displayName: actor.displayName, role: workspaceMember.role, joinedAt: workspaceMember.joinedAt,
        sessions: count(authSession.id),
        // Read as a Date through the column's own mapping.
        lastSignInAt: sql`max(${authSession.createdAt})`.mapWith(authSession.createdAt),
        password: sql<boolean>`EXISTS (SELECT 1 FROM ${authAccount} WHERE ${authAccount.userId} = ${authUser.id} AND ${authAccount.providerId} = 'credential')`,
        accessLobby: sql<boolean>`EXISTS (SELECT 1 FROM ${identityLink} WHERE ${identityLink.authUserId} = ${authUser.id})`,
      }).from(workspaceMember)
        .innerJoin(actor, eq(actor.id, workspaceMember.actorId))
        .leftJoin(authUser, eq(authUser.actorId, workspaceMember.actorId))
        .leftJoin(authSession, and(eq(authSession.userId, authUser.id), gt(authSession.expiresAt, now)))
        .where(inWorkspace)
        .groupBy(workspaceMember.id, actor.id, authUser.id)
        .orderBy(asc(workspaceMember.joinedAt), asc(workspaceMember.id))
        .limit(query.limit).offset(query.offset),
      this.db.orm.select({ n: count() }).from(workspaceMember).where(inWorkspace),
      this.db.orm.select({ n: count() }).from(invitation).where(and(
        eq(invitation.workspaceId, ctx.workspace.id), isNull(invitation.usedAt), isNull(invitation.revokedAt), gt(invitation.expiresAt, now),
      )),
    ]);
    return {
      members: members.map(m => ({ ...m, joinedAt: iso(m.joinedAt), lastSignInAt: iso(m.lastSignInAt as Date | null), manageable: this.manageable(ctx, m.role) })),
      total: people?.n ?? 0,
      openInvitations: open?.n ?? 0,
      features: {
        passwordSignIn: this.settings.identityAdapter === 'local-signin',
        accessLobby: this.settings.accesslobby !== null,
        teamSignIn: this.settings.accesslobby !== null && this.settings.teamSignIn,
        auditLog: this.settings.auditLog,
        connector: this.settings.connector !== null,
        ai: this.settings.aiEnabled && this.ai.enabled,
      },
    };
  }

  private manageable(ctx: RequestContext, role: WorkspaceMemberRow['role']): boolean {
    return role !== 'owner' && can(ctx.actor, role === 'admin' ? 'manage_admins' : 'manage_roles');
  }

  /** The membership, locked: 404 unknown or removed, 409 the owner, 403 an admin without `manage_admins`. */
  private async lockManageable(tx: Exec, ctx: RequestContext, actorId: string): Promise<WorkspaceMemberRow> {
    const row = (await tx.select().from(workspaceMember).where(and(
      eq(workspaceMember.workspaceId, ctx.workspace.id), eq(workspaceMember.actorId, actorId), isNull(workspaceMember.removedAt),
    )).for('update'))[0];
    if (!row) throw notFound('Member');
    if (row.role === 'owner') throw new AppError(409, 'owner_cannot_be_changed', 'The owner’s role and sign-ins cannot be changed here');
    if (row.role === 'admin') requireCapability(ctx.actor, 'manage_admins');
    return row;
  }

  /**
   * Changes a person's role; it counts from their next request, because the role is read on every one. Whoever stops
   * being an approver loses their AI allowance (ADR-0022 gives it to approvers only, and coming back must not bring it
   * back), under every provider's lock, as taking it away does. Whoever stops being an admin loses the invitations they
   * made that nobody used. The same role again changes nothing.
   */
  async setRole(ctx: RequestContext, actorId: string, role: AssignableRole): Promise<SetMemberRoleResponse> {
    requireCapability(ctx.actor, 'manage_roles');
    if (role === 'admin') requireCapability(ctx.actor, 'manage_admins');
    await this.db.orm.transaction(async tx => {
      for (const provider of [...aiProviders].sort()) await lockProvider(tx, provider);
      const row = await this.lockManageable(tx, ctx, actorId);
      if (row.role === role) return;
      const at = new Date();
      await tx.update(workspaceMember).set({ role }).where(eq(workspaceMember.id, row.id));
      const allowance = row.role === 'approver'
        ? await tx.update(memberAiAllowance).set({ allowed: false, updatedAt: at, updatedByActorId: ctx.actor.id }).where(and(
          eq(memberAiAllowance.workspaceId, ctx.workspace.id), eq(memberAiAllowance.actorId, actorId), eq(memberAiAllowance.allowed, true),
        )).returning({ id: memberAiAllowance.id })
        : [];
      if (row.role === 'admin') await revokeInvitationsMadeBy(tx, ctx, actorId, at);
      await audit(tx, ctx, 'member.role_set', 'actor', actorId, { role, previousRole: row.role, ...(allowance.length ? { aiAllowanceRemoved: true } : {}) });
    }, { isolationLevel: 'read committed' });
    return { actorId, role };
  }

  /** Signs a person out of every browser. They can sign in again; removing them is what keeps them out. */
  async endSessions(ctx: RequestContext, actorId: string): Promise<EndSessionsResponse> {
    requireCapability(ctx.actor, 'manage_roles');
    return this.db.orm.transaction(async tx => {
      await this.lockManageable(tx, ctx, actorId);
      const users = tx.select({ id: authUser.id }).from(authUser).where(eq(authUser.actorId, actorId));
      const ended = await tx.delete(authSession).where(inArray(authSession.userId, users)).returning({ id: authSession.id });
      await audit(tx, ctx, 'member.sessions_ended', 'actor', actorId, { sessionsEnded: ended.length });
      return { sessionsEnded: ended.length };
    });
  }
}
