// Read-only share links (ADR-0016 §6, slice 2; ADR-0015 §9). Changing this file is a gated change. A link shows one
// item to someone without a session: a conversation with its marks, a record's story, the current picture, or a stored
// context pack. Only the SHA-256 of its random secret is stored. Every view is logged in its own row with a coarse
// client class, never a user agent or an address. Foreign keys cascade with the workspace and its actors, as for
// invitations, so that a restore (which replaces the empty bootstrap workspace) also removes them.
import { boolean, index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { actor, workspace } from './index.js';

/** What a link shows. */
export const shareLinkKind = pgEnum('share_link_kind', ['conversation', 'story', 'picture', 'context_pack']);
/** A coarse description of who opened a link, from its user agent; the user agent itself is never stored. */
export const shareViewerClient = pgEnum('share_viewer_client', ['browser_desktop', 'browser_mobile', 'bot', 'other']);

export const shareLink = pgTable('share_link', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  kind: shareLinkKind('kind').notNull(),
  /**
   * The item: a source id (`conversation`), a record id (`story`) or an export run id (`context_pack`); null for
   * `picture`. No foreign key: a deleted target leaves the link in place, and it answers 410 share_link_target_gone.
   */
  targetId: uuid('target_id'),
  /** `picture` only: the project (an area of the picture) the link is limited to; null shows the whole workspace. No foreign key, as for targetId. */
  projectId: uuid('project_id'),
  /** SHA-256 (hex) of the link's random secret; the secret itself is shown once and never stored. */
  secretSha256: text('secret_sha256').notNull(),
  /** Off by default; on only when the owner includes never-send material in this link explicitly. */
  includeNeverSend: boolean('include_never_send').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedByActorId: uuid('revoked_by_actor_id').references(() => actor.id, { onDelete: 'set null' }),
}, table => [
  uniqueIndex('share_link_secret_unique').on(table.secretSha256),
  index('share_link_workspace_idx').on(table.workspaceId, table.createdAt),
  index('share_link_target_idx').on(table.workspaceId, table.kind, table.targetId),
  index('share_link_creator_idx').on(table.createdByActorId),
]);

/**
 * One row per successful read of a share link. The ADR-0016 §1 exception: it has no creator actor, because the viewer
 * is anonymous (a guest with the link, not an actor of the workspace). It holds the time and a coarse client class
 * only: never the user agent, never an address.
 */
export const shareLinkView = pgTable('share_link_view', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  shareLinkId: uuid('share_link_id').notNull().references(() => shareLink.id, { onDelete: 'cascade' }),
  viewedAt: timestamp('viewed_at', { withTimezone: true }).notNull().defaultNow(),
  client: shareViewerClient('client').notNull(),
}, table => [
  index('share_link_view_link_idx').on(table.shareLinkId, table.viewedAt),
  index('share_link_view_workspace_idx').on(table.workspaceId),
]);

export type ShareLinkRow = typeof shareLink.$inferSelect;
export type ShareLinkViewRow = typeof shareLinkView.$inferSelect;
