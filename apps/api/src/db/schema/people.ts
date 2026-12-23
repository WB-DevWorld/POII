// People in a workspace and the invitations that bring them in (ADR-0016 §3, slice 1). Changing this file is a gated
// change. A person who signs in is a `person` actor with one workspace_member row per workspace; the row's role is what
// authorization.ts decides by. Removal sets removed_at and never deletes the row. An invitation stores only the SHA-256
// of its random secret. Foreign keys cascade with the workspace and its actors so that a restore, which replaces the
// empty bootstrap workspace (modules/backup), also removes its memberships and invitations, as for owner tokens.
// ADR-0022: an approver's own AI allowance (member_ai_allowance) and their daily cap per provider (member_ai_cap), off
// unless the owner turns it on; changed in place, never deleted; not in a backup.
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { actor, workspace } from './index.js';

/**
 * Owner, approver and viewer, and admin while team admin is on (ADR-0016 §4 and Amendment 1). Contributor is designed but
 * off; it is added later with `ALTER TYPE member_role ADD VALUE` (expand only) and a line in authorization.ts.
 */
export const memberRole = pgEnum('member_role', ['owner', 'approver', 'viewer', 'admin']);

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

/**
 * ADR-0022: the owner's per-person AI allowance for an approver, one row per workspace and person (migration
 * 0022_approver_ai.sql). Off by default: no row, or `allowed` false. Changed in place, every change audited
 * (`member.ai_allowance_set`, `member.ai_allowance_removed`) with the values before and after; never deleted, so the
 * caps stay for the next time it is turned on. `allowed_at` is when it was last turned on. Read on every request by
 * common/membership.ts (authorization.ts grants `ai_execute`, and `ai_top_tier` with `top_tier_allowed`, from it) and
 * again under the provider's lock by every send (ai/allowance.ts). Not in a backup: a restore never gives anyone
 * permission to spend. Foreign keys cascade with the workspace and its actors, as for `ai_cap`.
 */
export const memberAiAllowance = pgTable('member_ai_allowance', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  /** The approver (a person actor). */
  actorId: uuid('actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  allowed: boolean('allowed').notNull().default(false),
  topTierAllowed: boolean('top_tier_allowed').notNull().default(false),
  allowedAt: timestamp('allowed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedByActorId: uuid('updated_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
}, table => [
  uniqueIndex('member_ai_allowance_actor_unique').on(table.workspaceId, table.actorId),
  check('member_ai_allowance_allowed_at_check', sql`NOT ${table.allowed} OR ${table.allowedAt} IS NOT NULL`),
]);

/**
 * ADR-0022 §3: an approver's own daily AI cap, per workspace, person and provider, in micro-USD; 0 (or no row) means
 * nothing can be sent to that provider. It applies on top of the workspace's caps (`ai_cap`): both apply and the first
 * reached stops. Counted from the person's own `ai_usage` rows reserved on the UTC day. Changed in place with the
 * allowance; not in a backup.
 */
export const memberAiCap = pgTable('member_ai_cap', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  actorId: uuid('actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  dailyCapMicroUsd: bigint('daily_cap_micro_usd', { mode: 'number' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedByActorId: uuid('updated_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
}, table => [
  uniqueIndex('member_ai_cap_actor_provider_unique').on(table.workspaceId, table.actorId, table.provider),
  check('member_ai_cap_provider_check', sql`${table.provider} IN ('anthropic', 'openai')`),
  check('member_ai_cap_amount_check', sql`${table.dailyCapMicroUsd} >= 0`),
]);

export type WorkspaceMemberRow = typeof workspaceMember.$inferSelect;
export type MemberAiAllowanceRow = typeof memberAiAllowance.$inferSelect;
export type MemberAiCapRow = typeof memberAiCap.$inferSelect;
export type InvitationRow = typeof invitation.$inferSelect;
