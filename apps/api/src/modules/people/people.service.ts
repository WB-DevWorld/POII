// People, roles and invitations (ADR-0016 slice 1, docs/api.md "People and invitations").
// The owner invites a person by a one-time link: 7 days, used once, revocable, stored only as the SHA-256 of its random
// secret. Accepting it (local-signin only) creates the person's sign-in user, their person actor and their membership
// with the invitation's role, then signs them in as a password sign-in would. Removal ends the membership (the row and
// everything the person did are kept), ends their sessions at once, and their next request gets 401.
// The owner can change an approver to a viewer and back; the owner's own role is never given, taken or changed.
import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  AcceptInvitationRequest, AcceptInvitationResponse, ChangeMemberRoleRequest, CreateInvitationRequest, CreatedInvitationResponse, InvitationCheck,
  InvitationView, MemberView, PeopleResponse,
} from '@poii/contracts';
import { and, asc, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import type { z } from 'zod';
import { BetterAuthIdentity } from '../../adapters/better-auth.identity.js';
import { sha256 } from '../../adapters/identity-secrets.js';
import { OwnerTokenIdentity } from '../../adapters/owner-token.identity.js';
import { resettablePeople } from '../../auth/password-reset.js';
import { requireCapability, roleHolds } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, notFound } from '../../common/errors.js';
import type { PoiiRequest, RequestContext } from '../../common/request-context.js';
import { DB, IDENTITY_PORT } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { actor, authSession, authUser, invitation, ownerToken, workspace, workspaceMember, type InvitationRow } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import type { IdentityPort } from '../../ports/identity.js';
import { revokeLinksCreatedBy } from '../sharing/share-links.service.js';
import { AiAllowanceService, allowanceViews } from './ai-allowance.service.js';

type CreateInvitation = z.output<typeof CreateInvitationRequest>;
type ChangeMemberRole = z.output<typeof ChangeMemberRoleRequest>;
type AcceptInvitation = z.output<typeof AcceptInvitationRequest>;

/** How long an invitation link stays valid. */
export const INVITATION_DAYS = 7;
/** The link's secret: a recognisable prefix and 32 random bytes, base64url. Never the shape of an owner-token secret. */
export const INVITATION_PREFIX = 'poii_inv_';
const INVITATION_PATTERN = /^poii_inv_[A-Za-z0-9_-]{43}$/;
export const newInvitationSecret = (): string => `${INVITATION_PREFIX}${randomBytes(32).toString('base64url')}`;
/** Where the web app shows an invitation (the only place the secret is ever written). */
export const invitationPath = (secret: string) => `/invitations/${secret}`;

const needLocalSignin = () => new AppError(409, 'invitations_need_local_signin',
  'Invitations need password sign-in (POII_IDENTITY_ADAPTER=local-signin): an invited person signs in with a login and password');
const invitationNotFound = () => new AppError(404, 'invitation_not_found', 'This invitation link is not valid');

export function toInvitationView(row: InvitationRow): InvitationView {
  return {
    id: row.id,
    role: row.role === 'viewer' ? 'viewer' : 'approver',
    createdAt: iso(row.createdAt),
    expiresAt: iso(row.expiresAt),
    createdByActorId: row.createdByActorId,
  };
}

/** Throws the reason an invitation cannot be used (404 unknown; 410 used, revoked or expired). */
function assertUsable(row: InvitationRow | undefined, now = new Date()): asserts row is InvitationRow {
  if (!row) throw invitationNotFound();
  if (row.usedAt) throw new AppError(410, 'invitation_used', 'This invitation was already used');
  if (row.revokedAt) throw new AppError(410, 'invitation_revoked', 'This invitation was withdrawn');
  if (row.expiresAt.getTime() <= now.getTime()) throw new AppError(410, 'invitation_expired', 'This invitation has expired; ask for a new one');
}

@Injectable()
export class PeopleService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(IDENTITY_PORT) private readonly identity: IdentityPort,
    @Inject(AiAllowanceService) private readonly allowance: AiAllowanceService,
  ) {}

  private hasSignIn(): boolean {
    return (this.identity instanceof OwnerTokenIdentity ? this.identity.inner : this.identity) instanceof BetterAuthIdentity;
  }

  /** Better Auth behind the identity port, or 409 invitations_need_local_signin. */
  private signIn(): BetterAuthIdentity {
    const inner = this.identity instanceof OwnerTokenIdentity ? this.identity.inner : this.identity;
    if (!(inner instanceof BetterAuthIdentity)) throw needLocalSignin();
    return inner;
  }

  /**
   * Every member (removed ones too, for history) and the invitations that can still be used. `manage_people` only. Each
   * approver still in carries their AI allowance (ADR-0022), on or off, with today's figures; everyone else null.
   */
  async list(ctx: RequestContext): Promise<PeopleResponse> {
    requireCapability(ctx.actor, 'manage_people');
    const members = await this.memberViews(ctx);
    const open = await this.db.orm.select().from(invitation)
      .where(and(eq(invitation.workspaceId, ctx.workspace.id), isNull(invitation.usedAt), isNull(invitation.revokedAt), gt(invitation.expiresAt, new Date())))
      .orderBy(desc(invitation.createdAt), desc(invitation.id));
    return { members, invitations: open.map(toInvitationView) };
  }

  /** The memberships of the caller's workspace as the contract shows them, oldest first; with `actorId`, that person's only. */
  private async memberViews(ctx: RequestContext, actorId?: string): Promise<MemberView[]> {
    const members = await this.db.orm.select({ member: workspaceMember, displayName: actor.displayName }).from(workspaceMember)
      .innerJoin(actor, eq(actor.id, workspaceMember.actorId))
      .where(and(eq(workspaceMember.workspaceId, ctx.workspace.id), actorId === undefined ? undefined : eq(workspaceMember.actorId, actorId)))
      .orderBy(asc(workspaceMember.joinedAt), asc(workspaceMember.id));
    const approvers = members.filter(({ member }) => member.role === 'approver' && !member.removedAt).map(({ member }) => member.actorId);
    const others = members.filter(({ member }) => !member.removedAt && !roleHolds(member.role, 'manage_people')).map(({ member }) => member.actorId);
    const resettable = this.hasSignIn() ? await resettablePeople(this.db.orm, ctx.workspace.id, others) : new Set<string>();
    const allowances = await allowanceViews(this.db.orm, ctx.workspace.id, approvers, new Date());
    return members.map(({ member, displayName }): MemberView => ({
      actorId: member.actorId,
      displayName,
      role: member.role,
      invitedByActorId: member.invitedByActorId,
      joinedAt: iso(member.joinedAt),
      removedAt: iso(member.removedAt),
      aiAllowance: allowances.get(member.actorId) ?? null,
      canResetPassword: resettable.has(member.actorId),
      canChangeRole: !member.removedAt && !roleHolds(member.role, 'manage_people'),
    }));
  }

  /** A new one-time link. The response is the only place its secret ever appears; the database keeps its SHA-256. */
  async invite(ctx: RequestContext, input: CreateInvitation): Promise<CreatedInvitationResponse> {
    requireCapability(ctx.actor, 'manage_people');
    this.signIn();
    const secret = newInvitationSecret();
    const expiresAt = new Date(Date.now() + INVITATION_DAYS * 86_400_000);
    const row = await this.db.orm.transaction(async tx => {
      const created = (await tx.insert(invitation).values({
        id: newId(), workspaceId: ctx.workspace.id, role: input.role, secretSha256: sha256(secret), expiresAt, createdByActorId: ctx.actor.id,
      }).returning())[0]!;
      await audit(tx, ctx, 'invitation.created', 'invitation', created.id, { role: input.role, expiresAt: expiresAt.toISOString() });
      return created;
    });
    return { invitation: toInvitationView(row), path: invitationPath(secret) };
  }

  /** Withdraws an open invitation: its link answers 410 invitation_revoked from now on. Revoking twice is a no-op. */
  async revoke(ctx: RequestContext, id: string): Promise<void> {
    requireCapability(ctx.actor, 'manage_people');
    await this.db.orm.transaction(async tx => {
      const row = (await tx.select().from(invitation)
        .where(and(eq(invitation.id, id), eq(invitation.workspaceId, ctx.workspace.id))).for('update'))[0];
      if (!row) throw notFound('Invitation');
      if (row.revokedAt) return;
      if (row.usedAt) throw new AppError(409, 'invitation_used', 'This invitation was already used; remove the person instead');
      await tx.update(invitation).set({ revokedAt: new Date() }).where(eq(invitation.id, id));
      await audit(tx, ctx, 'invitation.revoked', 'invitation', id, { role: row.role });
    });
  }

  /**
   * Removes a person: the membership is ended (kept for history), every sign-in session of theirs is deleted, and any
   * owner token and share link they made is revoked, in one transaction; their next request gets 401 membership_removed. The owner
   * cannot be removed. Removing twice is a no-op.
   */
  async remove(ctx: RequestContext, actorId: string): Promise<void> {
    requireCapability(ctx.actor, 'manage_people');
    await this.db.orm.transaction(async tx => {
      const row = (await tx.select().from(workspaceMember)
        .where(and(eq(workspaceMember.workspaceId, ctx.workspace.id), eq(workspaceMember.actorId, actorId))).for('update'))[0];
      if (!row) throw notFound('Member');
      if (row.role === 'owner') throw new AppError(409, 'owner_cannot_be_removed', 'The owner cannot be removed');
      if (row.removedAt) return;
      const at = new Date();
      await tx.update(workspaceMember).set({ removedAt: at }).where(eq(workspaceMember.id, row.id));
      const users = tx.select({ id: authUser.id }).from(authUser).where(eq(authUser.actorId, actorId));
      const ended = await tx.delete(authSession).where(inArray(authSession.userId, users)).returning({ id: authSession.id });
      const tokens = await tx.select({ id: ownerToken.id, actorId: ownerToken.actorId }).from(ownerToken)
        .where(and(eq(ownerToken.workspaceId, ctx.workspace.id), eq(ownerToken.ownerActorId, actorId), isNull(ownerToken.revokedAt)));
      if (tokens.length > 0) {
        await tx.update(ownerToken).set({ revokedAt: at }).where(inArray(ownerToken.id, tokens.map(t => t.id)));
        await tx.update(actor).set({ revokedAt: at }).where(and(inArray(actor.id, tokens.map(t => t.actorId)), isNull(actor.revokedAt)));
      }
      // ADR-0016 slice 2: the share links they made stop working too.
      const linksRevoked = await revokeLinksCreatedBy(tx, ctx, actorId, at);
      await audit(tx, ctx, 'member.removed', 'actor', actorId, {
        role: row.role, sessionsEnded: ended.length, tokensRevoked: tokens.length, shareLinksRevoked: linksRevoked,
      });
    });
  }

  /**
   * Changes the role of someone still in to another role an invitation can give, and answers with their row. Never the
   * owner's role: the owner keeps it (409 owner_role_fixed) and nobody is given it (the contract refuses it). Unknown,
   * removed, or of another workspace: 404. The membership row is locked, as removal locks it, so a change, another change
   * and a removal of one person happen one after the other. The role is read from that row on every request, before every
   * job and under the provider's lock before every AI call, so the change counts from the next of each; sessions stay.
   * Someone who stops being an approver loses their AI allowance (ADR-0022): made an approver again, they start without.
   * The same role again changes nothing and is not audited.
   */
  async changeRole(ctx: RequestContext, actorId: string, input: ChangeMemberRole): Promise<MemberView> {
    requireCapability(ctx.actor, 'manage_people');
    await this.db.orm.transaction(async tx => {
      // Every provider's lock first, then the membership, in the order an allowance change takes them.
      await this.allowance.lockAll(tx);
      const row = (await tx.select().from(workspaceMember)
        .where(and(eq(workspaceMember.workspaceId, ctx.workspace.id), eq(workspaceMember.actorId, actorId))).for('update'))[0];
      if (!row || row.removedAt) throw notFound('Member');
      if (row.role === 'owner') throw new AppError(409, 'owner_role_fixed', 'The owner keeps their role; it cannot be changed or given to someone else');
      if (row.role === input.role) return;
      await tx.update(workspaceMember).set({ role: input.role }).where(eq(workspaceMember.id, row.id));
      await audit(tx, ctx, 'member.role_set', 'actor', actorId, { role: input.role, previousRole: row.role });
      if (row.role === 'approver') await this.allowance.turnOff(tx, ctx, actorId, 'role_changed');
    }, { isolationLevel: 'read committed' });
    const [view] = await this.memberViews(ctx, actorId);
    if (!view) throw notFound('Member');
    return view;
  }

  /** Public: whether a link can be used, and for which role. Nothing about the workspace. */
  async check(secret: string): Promise<InvitationCheck> {
    this.signIn();
    const row = await this.find(this.db.orm, secret);
    assertUsable(row);
    return { role: row.role === 'viewer' ? 'viewer' : 'approver', expiresAt: iso(row.expiresAt) };
  }

  /**
   * Public: accepts a link. Creates the person's sign-in user (Better Auth, same password rules as the owner's), then in
   * one transaction their person actor, their membership and the invitation's use (the invitation row is locked, so a
   * link is used once even by two accepts at the same moment); a user whose transaction failed is deleted again.
   * Then signs the person in: the session cookie is in the returned `setCookie` values.
   */
  async accept(secret: string, input: AcceptInvitation, request: PoiiRequest): Promise<{ body: AcceptInvitationResponse; setCookie: string[] }> {
    const signIn = this.signIn();
    signIn.assertSameSite(request);
    assertUsable(await this.find(this.db.orm, secret));
    if (await signIn.loginTaken(input.login)) throw new AppError(409, 'login_taken', 'This login is already in use; choose another');
    const userId = await signIn.createMemberUser(input);
    let joined: { ctx: RequestContext; role: 'approver' | 'viewer' };
    try {
      joined = await this.db.orm.transaction(async tx => {
        const row = await this.find(tx, secret, true);
        assertUsable(row);
        const role = row.role === 'viewer' ? 'viewer' as const : 'approver' as const;
        const ws = (await tx.select({ id: workspace.id, name: workspace.name }).from(workspace).where(eq(workspace.id, row.workspaceId)))[0]!;
        const person = (await tx.insert(actor).values({
          id: newId(), workspaceId: ws.id, kind: 'person', displayName: input.displayName,
          // No authority on the actor row: the role lives only in the membership (an approver's approvals are recorded
          // as `delegated` from the role, authorization.ts). This also keeps an older API image, which decided by this
          // column, from giving an invited person anything if the release is ever rolled back.
          authority: null, details: {},
        }).returning())[0]!;
        await tx.insert(workspaceMember).values({
          id: newId(), workspaceId: ws.id, actorId: person.id, role, invitedByActorId: row.createdByActorId, joinedAt: new Date(),
          createdByActorId: person.id,
        });
        await tx.update(invitation).set({ usedAt: new Date(), usedByActorId: person.id }).where(eq(invitation.id, row.id));
        const attached = await tx.update(authUser).set({ actorId: person.id })
          .where(and(eq(authUser.id, userId), isNull(authUser.actorId))).returning({ id: authUser.id });
        if (attached.length !== 1) throw new AppError(409, 'conflict', 'The new sign-in user changed while it was being set up');
        const ctx: RequestContext = { actor: { ...person, role }, workspace: ws, requestId: request.requestId ?? newId() };
        await audit(tx, ctx, 'invitation.used', 'invitation', row.id, { role });
        await audit(tx, ctx, 'member.joined', 'actor', person.id, { role, invitedByActorId: row.createdByActorId, invitationId: row.id });
        await audit(tx, ctx, 'member.role_set', 'actor', person.id, { role, previousRole: null });
        return { ctx, role };
      });
    } catch (error) {
      await signIn.discardUser(userId).catch(() => undefined);
      throw error;
    }
    let setCookie: string[] = [];
    try {
      setCookie = await signIn.signInMember(input.login, input.password, request);
    } catch (error) {
      // The person exists and can sign in with the password they chose; only this automatic sign-in failed.
      console.warn(JSON.stringify({ event: 'people.accept_signin_failed', requestId: request.requestId, message: String((error as Error)?.message ?? error) }));
    }
    const signedIn = setCookie.length > 0;
    // As Better Auth's after hook audits a password sign-in over HTTP (this one is server-side, so it does not).
    if (signedIn) await audit(this.db.orm, joined.ctx, 'auth.signed_in', 'actor', joined.ctx.actor.id, { via: 'invitation' }).catch(() => undefined);
    return { body: { actorId: joined.ctx.actor.id, displayName: input.displayName, role: joined.role, signedIn }, setCookie };
  }

  /** The invitation a link names, by the SHA-256 of its secret; a secret of the wrong shape names none. */
  private async find(exec: Exec, secret: string, lock = false): Promise<InvitationRow | undefined> {
    if (!INVITATION_PATTERN.test(secret)) return undefined;
    const query = exec.select().from(invitation).where(eq(invitation.secretSha256, sha256(secret)));
    return (await (lock ? query.for('update') : query))[0];
  }
}
