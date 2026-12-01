// Recognition (ADR-0015 §6). Level 5, the same source: what identifies each revision (cleaned links, DOIs, ISBNs,
// title and author). Derived, like passages: never in a backup, written again from the text and origin.
// Level 7, typed links between sources: same as, replaces, supports, contradicts, mentions, comes from. Workspace
// data (backed up), with its workspace and creator (ADR-0016 §1). Recognition only suggests links; it never merges,
// changes or deletes a source. A rejected suggestion stays, so it does not come back.
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { actor, source, sourceRevision, workspace } from './index.js';
import { assignmentState } from './labels.js';

export const identifierKind = pgEnum('identifier_kind', ['url', 'doi', 'isbn', 'title_author']);

export const sourceIdentifier = pgTable('source_identifier', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  sourceId: uuid('source_id').notNull().references(() => source.id, { onDelete: 'cascade' }),
  revisionId: uuid('revision_id').notNull().references(() => sourceRevision.id, { onDelete: 'cascade' }),
  kind: identifierKind('kind').notNull(),
  value: text('value').notNull(),
}, table => [
  primaryKey({ columns: [table.revisionId, table.kind, table.value] }),
  index('source_identifier_lookup_idx').on(table.workspaceId, table.kind, table.value),
  index('source_identifier_source_idx').on(table.sourceId),
]);

export const linkKind = pgEnum('link_kind', ['same_as', 'replaces', 'supports', 'contradicts', 'mentions', 'comes_from']);
/** `recognition`: suggested by recognition (levels 2 and 5); `agent`: an owner token. */
export const linkMadeBy = pgEnum('link_made_by', ['person', 'agent', 'recognition', 'ai']);

/** From one source to another. `same_as` has no direction: it is stored with the smaller id first. */
export const sourceLink = pgTable('source_link', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  fromSourceId: uuid('from_source_id').notNull().references(() => source.id, { onDelete: 'cascade' }),
  toSourceId: uuid('to_source_id').notNull().references(() => source.id, { onDelete: 'cascade' }),
  kind: linkKind('kind').notNull(),
  madeBy: linkMadeBy('made_by').notNull(),
  madeByActorId: uuid('made_by_actor_id').notNull().references(() => actor.id),
  state: assignmentState('state').notNull(),
  /** Why recognition suggested it: `{ level, identifiers? }`. */
  basis: jsonb('basis').$type<Record<string, unknown>>().notNull().default({}),
  note: text('note').notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decidedByActorId: uuid('decided_by_actor_id').references(() => actor.id),
}, table => [
  uniqueIndex('source_link_unique').on(table.fromSourceId, table.toSourceId, table.kind),
  index('source_link_to_idx').on(table.toSourceId),
  index('source_link_workspace_idx').on(table.workspaceId, table.state),
  check('source_link_not_itself', sql`${table.fromSourceId} <> ${table.toSourceId}`),
  check('source_link_same_as_ordered', sql`${table.kind} <> 'same_as' OR ${table.fromSourceId} < ${table.toSourceId}`),
]);
