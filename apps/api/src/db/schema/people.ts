// People in a workspace and the invitations that bring them in (ADR-0016 §3, slice 1). Changing this file is a gated
// change. A person who signs in is a `person` actor with one workspace_member row per workspace; the row's role is what
// authorization.ts decides by. Removal sets removed_at and never deletes the row. An invitation stores only the SHA-256
// of its random secret. Foreign keys cascade with the workspace and its actors so that a restore, which replaces the
// empty bootstrap workspace (modules/backup), also removes its memberships and invitations, as for owner tokens.
import { sql } from 'drizzle-orm';
import { check, index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { actor, workspace } from './index.js';

/**
 * Release one: owner, approver and viewer (ADR-0016 §4). Admin and contributor are designed but off; they are added
 * later with `ALTER TYPE member_role ADD VALUE` (expand only) and a line in authorization.ts.
 */
export const memberRole = pgEnum('member_role', ['owner', 'approver', 'viewer']);

export const workspaceMember = pgTable('workspace_member', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  /** The person actor (kind `person`). */
  actorId: uuid('actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  role: memberRole('role').notNull(),
  /** Who created the invitation this person accepted; null for the owner. */
  invitedByActorId: uuid('invited_by_actor_id').references(() => actor.id, { onDelete: 'set null' }),
  joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  /** Set once by removal; the row is kept for history. A removed person gets 401 on the next request. */
  removedAt: timestamp('removed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
}, table => [
  uniqueIndex('workspace_member_actor_unique').on(table.workspaceId, table.actorId),
  index('workspace_member_actor_idx').on(table.actorId),
  // Exactly one active owner per workspace (replaces auth_user_single_owner, ADR-0016 §3).
  uniqueIndex('workspace_member_one_owner').on(table.workspaceId).where(sql`${table.role} = 'owner' AND ${table.removedAt} IS NULL`),
]);

/** A one-time link that lets one person join with one role. Valid for 7 days, used once, revocable. */
export const invitation = pgTable('invitation', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  /** Never `owner`: the owner is never invited. */
  role: memberRole('role').notNull(),
  /** SHA-256 (hex) of the link's random secret; the secret itself is shown once and never stored. */
  secretSha256: text('secret_sha256').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  usedAt: timestamp('used_at', { withTimezone: true }),
  /** The person actor created when the invitation was accepted. */
  usedByActorId: uuid('used_by_actor_id').references(() => actor.id, { onDelete: 'set null' }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, table => [
  uniqueIndex('invitation_secret_unique').on(table.secretSha256),
  index('invitation_workspace_idx').on(table.workspaceId, table.createdAt),
  check('invitation_role_not_owner', sql`${table.role} <> 'owner'`),
]);

export type WorkspaceMemberRow = typeof workspaceMember.$inferSelect;
export type InvitationRow = typeof invitation.$inferSelect;
