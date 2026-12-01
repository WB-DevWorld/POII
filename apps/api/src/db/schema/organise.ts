// Files and folders (ADR-0015 §5): a navigation view over the same sources and records, never a second place
// where knowledge lives. Projects are the top level; folders nest inside a project; a source can be filed in several
// projects (one of them its home) and in several folders. Filing, moving or removing never changes a source, its
// revisions or its records. Workspace data (backed up), every row with its workspace and creator (ADR-0016 §1).
import { sql } from 'drizzle-orm';
import { boolean, check, index, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { actor, source, workspace } from './index.js';

export const project = pgTable('project', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** Every source filed here is never sent to AI (the strictest setting wins; turning it off loosens nothing). */
  neverSendDefault: boolean('never_send_default').notNull().default(false),
  /** Projects of an export it stands for: `[{ provider: 'chatgpt' | 'claude', id }]`. */
  externalRefs: jsonb('external_refs').$type<Array<{ provider: string; id: string }>>().notNull().default([]),
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
}, table => [
  index('project_workspace_idx').on(table.workspaceId),
  uniqueIndex('project_name_unique').on(table.workspaceId, sql`lower(${table.name})`).where(sql`${table.archivedAt} IS NULL`),
]);

export const folder = pgTable('folder', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  projectId: uuid('project_id').notNull().references(() => project.id, { onDelete: 'cascade' }),
  /** Null: at the top of its project. A folder can never end up inside itself (checked when it moves). */
  parentFolderId: uuid('parent_folder_id').references((): AnyPgColumn => folder.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('folder_project_idx').on(table.projectId, table.parentFolderId),
  check('folder_not_own_parent', sql`${table.parentFolderId} IS NULL OR ${table.parentFolderId} <> ${table.id}`),
]);

/** What a rule looks at: every condition given must hold. */
export interface RuleCondition {
  /** The export project a conversation came from (its source's origin). */
  exportProject?: { provider: 'chatgpt' | 'claude'; id: string };
  /** Words in the title, ignoring case. */
  titleContains?: string;
  sourceKind?: 'paste' | 'upload' | 'import';
}
/** What a rule does: file in a project or a folder, and/or attach a label. */
export interface RuleAction {
  projectId?: string;
  folderId?: string;
  labelId?: string;
}

/**
 * Organising rules without AI (ADR-0015 §6): they apply at once, to what exists and to what arrives, mark what they did
 * "by rule", and can be undone. Owner decisions: only a person with authority creates or changes one.
 */
export const organiseRule = pgTable('organise_rule', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  name: text('name').notNull(),
  condition: jsonb('condition').$type<RuleCondition>().notNull(),
  action: jsonb('action').$type<RuleAction>().notNull(),
  enabled: boolean('enabled').notNull().default(true),
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  lastAppliedAt: timestamp('last_applied_at', { withTimezone: true }),
}, table => [index('organise_rule_workspace_idx').on(table.workspaceId)]);

/** A source in a project. At most one home project per source. */
export const sourceProject = pgTable('source_project', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  sourceId: uuid('source_id').notNull().references(() => source.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id').notNull().references(() => project.id, { onDelete: 'cascade' }),
  isHome: boolean('is_home').notNull().default(false),
  filedByActorId: uuid('filed_by_actor_id').notNull().references(() => actor.id),
  /** True when a rule filed it (for example an export's project), not a person; it can be undone like any filing. */
  filedByRule: boolean('filed_by_rule').notNull().default(false),
  /** The rule that filed it, so undoing the rule takes it out again. */
  ruleId: uuid('rule_id').references(() => organiseRule.id, { onDelete: 'set null' }),
  filedAt: timestamp('filed_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.sourceId, table.projectId] }),
  index('source_project_project_idx').on(table.projectId),
  index('source_project_rule_idx').on(table.ruleId),
  uniqueIndex('source_project_one_home').on(table.sourceId).where(sql`${table.isHome}`),
]);

/** A source in a folder (and therefore in the folder's project). */
export const folderSource = pgTable('folder_source', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  folderId: uuid('folder_id').notNull().references(() => folder.id, { onDelete: 'cascade' }),
  sourceId: uuid('source_id').notNull().references(() => source.id, { onDelete: 'cascade' }),
  filedByActorId: uuid('filed_by_actor_id').notNull().references(() => actor.id),
  /** The rule that filed it, when a rule did. */
  ruleId: uuid('rule_id').references(() => organiseRule.id, { onDelete: 'set null' }),
  filedAt: timestamp('filed_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.folderId, table.sourceId] }),
  index('folder_source_source_idx').on(table.sourceId),
  index('folder_source_rule_idx').on(table.ruleId),
]);

/** A person's own settings (ADR-0016 §1: per person and per workspace), such as which screen POII opens on. */
export const personSetting = pgTable('person_setting', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  actorId: uuid('actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  value: jsonb('value').$type<unknown>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.workspaceId, table.actorId, table.key] })]);
