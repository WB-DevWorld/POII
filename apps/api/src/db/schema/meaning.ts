// ADR-0028 search by meaning: what has been read for it, and the vectors. Derived from passages and records and rebuildable
// at any time, never in backups. Only material that may go to AI is ever here (ai/disclosure-meaning.ts), although the model
// runs on POII's own server. Plain PostgreSQL types: no extension.
import { sql } from 'drizzle-orm';
import { check, customType, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { actor, record, source, sourcePassage, sourceRevision, workspace } from './index.js';

const signs = customType<{ data: string }>({ dataType: () => 'bit(384)' });
const bytes = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

/** One source's newest revision, or one version of a record, read by one model. Removing it removes its vectors. */
export const meaningItem = pgTable('meaning_item', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  /** The model and how its vectors were made (EmbeddingPort.model). */
  model: text('model').notNull(),
  sourceId: uuid('source_id').references(() => source.id, { onDelete: 'cascade' }),
  revisionId: uuid('revision_id').references(() => sourceRevision.id, { onDelete: 'cascade' }),
  recordId: uuid('record_id').references(() => record.id, { onDelete: 'cascade' }),
  /** The record's version that was read: a later one is read again. */
  recordVersionNo: integer('record_version_no'),
  /** Null while only part of it has been read. */
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  /** The actor who created the revision or the record: this is derived from it. */
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
}, table => [
  uniqueIndex('meaning_item_revision_unique').on(table.revisionId),
  uniqueIndex('meaning_item_record_unique').on(table.recordId),
  index('meaning_item_source_idx').on(table.sourceId),
  check('meaning_item_one_subject', sql`(${table.revisionId} IS NOT NULL AND ${table.sourceId} IS NOT NULL AND ${table.recordId} IS NULL AND ${table.recordVersionNo} IS NULL)
    OR (${table.revisionId} IS NULL AND ${table.sourceId} IS NULL AND ${table.recordId} IS NOT NULL AND ${table.recordVersionNo} IS NOT NULL)`),
]);

/** One vector: of a passage (a long one has several, by `part`) or of a record's title and text. */
export const meaningVector = pgTable('meaning_vector', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  itemId: uuid('item_id').notNull().references(() => meaningItem.id, { onDelete: 'cascade' }),
  passageId: uuid('passage_id').references(() => sourcePassage.id, { onDelete: 'cascade' }),
  part: integer('part').notNull(),
  /** The signs of its numbers (meaning/vectors.ts): the database finds the nearest by these. */
  signs: signs('signs').notNull(),
  /** Its numbers, one signed byte each: the API orders the nearest by these. */
  numbers: bytes('numbers').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
}, table => [
  index('meaning_vector_item_idx').on(table.itemId),
  uniqueIndex('meaning_vector_passage_unique').on(table.passageId, table.part),
  check('meaning_vector_numbers', sql`octet_length(${table.numbers}) = 384`),
]);
