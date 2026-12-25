// Password reset links (ADR-0009 Amendment 1, docs/api.md "Changing and resetting a password"). POII sends no email, so
// a person who forgot their password gets a one-time link from someone who may give it: an owner for a member of their
// workspace (modules/people/password-reset.service.ts), or whoever runs the server for the owner
// (password-reset-cli.ts). This file holds the rules both share.
//
// A link is one row of Better Auth's `auth_verification`, so it needs no table of its own:
// - `id` is the SHA-256 of the link's secret (found by primary key); the secret itself is never stored, logged or audited;
// - `identifier` names the person's sign-in user, so every link of one person is found, and removed, by the index;
// - `value` says for whom, in which workspace and by whom it was made. The rules are checked again when it is used.
// A person has at most one link that works: a new one takes the place of the one before it, and using a link, changing
// the password or an hour passing ends it. A used link's row is deleted in the transaction that sets the password.
import { randomBytes } from 'node:crypto';
import { and, eq, inArray, isNotNull, isNull, like, lt, ne, or } from 'drizzle-orm';
import { sha256 } from '../adapters/identity-secrets.js';
import { roleHolds } from '../authorization/authorization.js';
import { AppError, notFound } from '../common/errors.js';
import { activeRoleOf } from '../common/membership.js';
import { newId } from '../common/util.js';
import type { Db } from '../db/client.js';
import { actor, auditEvent, authAccount, authSession, authUser, authVerification, workspaceMember } from '../db/schema/index.js';
import type { Exec } from '../db/types.js';

/** How long a reset link works. */
export const PASSWORD_RESET_MINUTES = 60;
/** The link's secret: a recognisable prefix and 32 random bytes, base64url. Never the shape of an owner-token secret. */
export const PASSWORD_RESET_PREFIX = 'poii_rst_';
const SECRET_PATTERN = /^poii_rst_[A-Za-z0-9_-]{43}$/;
const newResetSecret = (): string => `${PASSWORD_RESET_PREFIX}${randomBytes(32).toString('base64url')}`;
/** Where the web app opens a link (the only place the secret is ever written). */
export const passwordResetPath = (secret: string) => `/reset-password/${secret}`;

const IDENTIFIER_PREFIX = 'poii-password-reset:';
const identifierOf = (userId: string) => `${IDENTIFIER_PREFIX}${userId}`;

/**
 * The one answer for a link that is unknown, malformed, used, replaced or expired, or whose person may no longer use it:
 * it says nothing about whether an account exists.
 */
export const passwordResetNotValid = () => new AppError(404, 'password_reset_not_valid', 'This link does not work, or no longer works; ask for a new one');
export const noLocalPassword = () => new AppError(409, 'no_local_password', 'This person signs in without a POII password, so there is none to reset');
const notForManagers = () => new AppError(409, 'password_reset_not_for_owner',
  'An owner changes their own password on the Account page; one that was forgotten is reset on the server (docs/runbooks/owner-setup.md)');
const usedElsewhere = () => new AppError(409, 'password_reset_other_workspace',
  'This person also belongs to another workspace, so one workspace alone cannot reset their password');

/** What a link's row says about it. `madeByActorId` is null for a link made on the server. */
interface LinkValue {
  linkId: string;
  userId: string;
  actorId: string;
  workspaceId: string;
  madeByActorId: string | null;
}

function parseValue(value: string): LinkValue | null {
  try {
    const parsed = JSON.parse(value) as LinkValue | null;
    return parsed && [parsed.linkId, parsed.userId, parsed.actorId, parsed.workspaceId].every(v => typeof v === 'string') ? parsed : null;
  } catch {
    return null;
  }
}

/** The sign-in user of a person, locked, so links and passwords of one person change one at a time. */
async function lockUserOf(tx: Exec, actorId: string): Promise<string | null> {
  return (await tx.select({ id: authUser.id }).from(authUser).where(eq(authUser.actorId, actorId)).for('update'))[0]?.id ?? null;
}

const credentialOf = (userId: string) => and(eq(authAccount.userId, userId), eq(authAccount.providerId, 'credential'), isNotNull(authAccount.password));

/** Whether this person signs in with a POII password (someone who only uses another way in has none). */
export async function hasLocalPassword(exec: Exec, actorId: string): Promise<boolean> {
  return (await exec.select({ id: authAccount.id }).from(authAccount).innerJoin(authUser, eq(authUser.id, authAccount.userId))
    .where(and(eq(authUser.actorId, actorId), eq(authAccount.providerId, 'credential'), isNotNull(authAccount.password))).limit(1)).length > 0;
}

/**
 * Of these people, those a link can be made for in this workspace: with a POII password and in no other workspace. The
 * caller leaves out the removed ones and those who manage people themselves (`resetByWorkspace` checks all of it).
 */
export async function resettablePeople(exec: Exec, workspaceId: string, actorIds: string[]): Promise<Set<string>> {
  if (actorIds.length === 0) return new Set();
  const withPassword = await exec.select({ actorId: authUser.actorId }).from(authUser).innerJoin(authAccount, eq(authAccount.userId, authUser.id))
    .where(and(inArray(authUser.actorId, actorIds), eq(authAccount.providerId, 'credential'), isNotNull(authAccount.password)));
  const elsewhere = await exec.select({ actorId: workspaceMember.actorId }).from(workspaceMember)
    .where(and(inArray(workspaceMember.actorId, actorIds), ne(workspaceMember.workspaceId, workspaceId), isNull(workspaceMember.removedAt)));
  const out = new Set(withPassword.flatMap(r => (r.actorId ? [r.actorId] : [])));
  for (const { actorId } of elsewhere) out.delete(actorId);
  return out;
}

/**
 * Whether someone who manages people in `workspaceId` may reset this person's password: an active member there (404
 * otherwise, as for anyone unknown), whose role does not manage people itself (never an owner's account, the caller's own
 * included), and who belongs to no other workspace (409: one workspace never decides about an account used in another).
 */
async function assertResettableIn(exec: Exec, workspaceId: string, actorId: string): Promise<void> {
  const role = await activeRoleOf(exec, workspaceId, actorId);
  if (!role) throw notFound('Member');
  if (roleHolds(role, 'manage_people')) throw notForManagers();
  const person = (await exec.select({ workspaceId: actor.workspaceId, revokedAt: actor.revokedAt }).from(actor).where(eq(actor.id, actorId)))[0];
  if (!person || person.revokedAt) throw notFound('Member');
  const elsewhere = await exec.select({ id: workspaceMember.id }).from(workspaceMember)
    .where(and(eq(workspaceMember.actorId, actorId), ne(workspaceMember.workspaceId, workspaceId), isNull(workspaceMember.removedAt))).limit(1);
  if (person.workspaceId !== workspaceId || elsewhere.length > 0) throw usedElsewhere();
}

export interface MadeResetLink {
  secret: string;
  expiresAt: Date;
}

/**
 * Makes a link for a person, in the caller's transaction, and ends any earlier one. `madeByActorId`: who manages people
 * in that workspace; null on the server, where only the person's own active membership is needed. Audited as
 * `password_reset.link_made`, without the secret or its hash.
 */
export async function makeResetLink(
  tx: Exec, input: { workspaceId: string; actorId: string; madeByActorId: string | null; requestId?: string },
): Promise<MadeResetLink> {
  const { workspaceId, actorId, madeByActorId } = input;
  if (madeByActorId) await assertResettableIn(tx, workspaceId, actorId);
  else if (!(await activeRoleOf(tx, workspaceId, actorId))) throw notFound('Member');
  const userId = await lockUserOf(tx, actorId);
  if (!userId || !(await hasLocalPassword(tx, actorId))) throw noLocalPassword();
  const secret = newResetSecret();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + PASSWORD_RESET_MINUTES * 60_000);
  // Links nobody used leave no rows behind: this person's earlier one, and everyone's that have expired.
  await tx.delete(authVerification).where(eq(authVerification.identifier, identifierOf(userId)));
  await tx.delete(authVerification).where(and(like(authVerification.identifier, `${IDENTIFIER_PREFIX}%`), lt(authVerification.expiresAt, now)));
  const value: LinkValue = { linkId: newId(), userId, actorId, workspaceId, madeByActorId };
  await tx.insert(authVerification).values({ id: sha256(secret), identifier: identifierOf(userId), value: JSON.stringify(value), expiresAt });
  await tx.insert(auditEvent).values({
    id: newId(), workspaceId, actorId: madeByActorId, action: 'password_reset.link_made', targetType: 'actor', targetId: actorId,
    ...(input.requestId ? { requestId: input.requestId } : {}),
    details: { linkId: value.linkId, expiresAt: expiresAt.toISOString(), via: madeByActorId ? 'workspace' : 'server' },
  });
  return { secret, expiresAt };
}

/** The link a secret names, when it can still be used now; throws the one refusal otherwise. */
async function usableLink(exec: Exec, secret: string): Promise<{ id: string; expiresAt: Date; value: LinkValue }> {
  if (!SECRET_PATTERN.test(secret)) throw passwordResetNotValid();
  const row = (await exec.select().from(authVerification).where(eq(authVerification.id, sha256(secret))))[0];
  const value = row?.identifier.startsWith(IDENTIFIER_PREFIX) ? parseValue(row.value) : null;
  if (!row || !value || row.expiresAt.getTime() <= Date.now()) throw passwordResetNotValid();
  // The rules at the time of use: the person still belongs there, the maker still manages people there, and so on.
  try {
    if (value.madeByActorId) {
      const maker = await activeRoleOf(exec, value.workspaceId, value.madeByActorId);
      if (!maker || !roleHolds(maker, 'manage_people')) throw passwordResetNotValid();
      await assertResettableIn(exec, value.workspaceId, value.actorId);
    } else if (!(await activeRoleOf(exec, value.workspaceId, value.actorId))) {
      throw passwordResetNotValid();
    }
  } catch (error) {
    throw error instanceof AppError ? passwordResetNotValid() : error;
  }
  return { id: row.id, expiresAt: row.expiresAt, value };
}

/** Until when a link works; the one refusal when it does not. Changes nothing. */
export async function checkResetLink(db: Db, secret: string): Promise<Date> {
  return (await usableLink(db.orm, secret)).expiresAt;
}

/** Sets the password's new hash, ends every session of the user and every reset link, and audits it. */
async function setPassword(
  tx: Exec, userId: string, hash: string,
  event: { workspaceId: string; byActorId: string | null; actorId: string; requestId?: string; details: Record<string, unknown> },
): Promise<void> {
  const changed = await tx.update(authAccount).set({ password: hash }).where(credentialOf(userId)).returning({ id: authAccount.id });
  if (changed.length !== 1) throw noLocalPassword();
  const ended = await tx.delete(authSession).where(eq(authSession.userId, userId)).returning({ id: authSession.id });
  await dropResetLinks(tx, userId);
  await tx.insert(auditEvent).values({
    id: newId(), workspaceId: event.workspaceId, actorId: event.byActorId, action: 'auth.password_reset', targetType: 'actor', targetId: event.actorId,
    ...(event.requestId ? { requestId: event.requestId } : {}),
    details: { ...event.details, sessionsEnded: ended.length },
  });
}

/**
 * Uses a link: checks it, hashes the new password, then in one transaction takes the link (its row is deleted, so of two
 * uses at the same moment one wins), sets the password, ends every session of that person and audits who used it and who
 * made it. Signs nobody in: the person signs in with the new password, through every check a sign-in has.
 */
export async function useResetLink(
  db: Db, secret: string, password: string, hashPassword: (password: string) => Promise<string>, requestId?: string,
): Promise<void> {
  await usableLink(db.orm, secret);
  const hash = await hashPassword(password);
  try {
    await db.orm.transaction(async tx => {
      const { id, value } = await usableLink(tx, secret);
      if (await lockUserOf(tx, value.actorId) !== value.userId) throw passwordResetNotValid();
      const taken = await tx.delete(authVerification).where(eq(authVerification.id, id)).returning({ id: authVerification.id });
      if (taken.length !== 1) throw passwordResetNotValid();
      await setPassword(tx, value.userId, hash, {
        workspaceId: value.workspaceId, byActorId: value.actorId, actorId: value.actorId, requestId,
        details: { via: 'link', linkId: value.linkId, linkMadeByActorId: value.madeByActorId },
      });
    });
  } catch (error) {
    throw error instanceof AppError && error.code === 'no_local_password' ? passwordResetNotValid() : error;
  }
}

/** On the server only: sets a person's password without a link (password-reset-cli.ts). */
export async function setPasswordOnServer(db: Db, input: { workspaceId: string; actorId: string; hash: string }): Promise<void> {
  await db.orm.transaction(async tx => {
    const userId = await lockUserOf(tx, input.actorId);
    if (!userId) throw noLocalPassword();
    await setPassword(tx, userId, input.hash, { workspaceId: input.workspaceId, byActorId: null, actorId: input.actorId, details: { via: 'server' } });
  });
}

/**
 * Ends every reset link of a sign-in user, and every sign-in of theirs that still waits for its second step's code (it
 * began with the old password): after a reset, and after they changed the password themselves.
 */
export async function dropResetLinks(exec: Exec, userId: string): Promise<void> {
  await exec.delete(authVerification).where(or(
    eq(authVerification.identifier, identifierOf(userId)),
    and(like(authVerification.identifier, '2fa-%'), eq(authVerification.value, userId)),
  ));
}
