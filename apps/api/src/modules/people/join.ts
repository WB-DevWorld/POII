// Joining by an invitation (ADR-0016 slice 1): the part both ways in share, a chosen login and password
// (people.service.ts) and an AccessLobby account (ADR-0016 Amendment 1, part C; adapters/better-auth.identity.ts).
// It imports no identity adapter, so the adapter can use it.
import { and, eq, isNull } from 'drizzle-orm';
import { sha256 } from '../../adapters/identity-secrets.js';
import { audit } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { iso, newId } from '../../common/util.js';
import { actor, authUser, invitation, workspace, workspaceMember, type InvitationRow } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';

const INVITATION_PATTERN = /^poii_inv_[A-Za-z0-9_-]{43}$/;

/** The SHA-256 an invitation is kept under, or undefined for a secret of the wrong shape (it names no invitation). */
export const invitationDigest = (secret: string): string | undefined => (INVITATION_PATTERN.test(secret) ? sha256(secret) : undefined);

/** The invitation with this digest; `lock` holds its row until the transaction ends. */
export async function findInvitation(exec: Exec, digest: string | undefined, lock = false): Promise<InvitationRow | undefined> {
  if (!digest) return undefined;
  const query = exec.select().from(invitation).where(eq(invitation.secretSha256, digest));
  return (await (lock ? query.for('update') : query))[0];
}

/** Throws the reason an invitation cannot be used (404 unknown; 410 used, revoked or expired). */
export function assertUsable(row: InvitationRow | undefined, now = new Date()): asserts row is InvitationRow {
  if (!row) throw new AppError(404, 'invitation_not_found', 'This invitation link is not valid');
  if (row.usedAt) throw new AppError(410, 'invitation_used', 'This invitation was already used');
  if (row.revokedAt) throw new AppError(410, 'invitation_revoked', 'This invitation was withdrawn');
  if (row.expiresAt.getTime() <= now.getTime()) throw new AppError(410, 'invitation_expired', 'This invitation has expired; ask for a new one');
}

export interface Joined {
  ctx: RequestContext;
  role: 'approver' | 'viewer';
}

/**
 * Inside the caller's transaction: the person's actor, their membership with the invitation's role, the invitation's
 * use (its row is locked, so a link is used once even by two people at the same moment) and the sign-in user `userId`,
 * which must have no person yet. Audited.
 */
export async function joinByInvitation(tx: Exec, input: { digest: string | undefined; userId: string; displayName: string; requestId?: string }): Promise<Joined> {
  const row = await findInvitation(tx, input.digest, true);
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
    .where(and(eq(authUser.id, input.userId), isNull(authUser.actorId))).returning({ id: authUser.id });
  if (attached.length !== 1) throw new AppError(409, 'conflict', 'The new sign-in user changed while it was being set up');
  const ctx: RequestContext = { actor: { ...person, role }, workspace: ws, requestId: input.requestId ?? newId() };
  await audit(tx, ctx, 'invitation.used', 'invitation', row.id, { role });
  await audit(tx, ctx, 'member.joined', 'actor', person.id, { role, invitedByActorId: row.createdByActorId, invitationId: row.id });
  await audit(tx, ctx, 'member.role_set', 'actor', person.id, { role, previousRole: null });
  return { ctx, role };
}

/** What a usable invitation gives (GET /v1/invitations/:secret). */
export const invitationView = (row: InvitationRow) => ({ role: row.role === 'viewer' ? 'viewer' as const : 'approver' as const, expiresAt: iso(row.expiresAt) });
