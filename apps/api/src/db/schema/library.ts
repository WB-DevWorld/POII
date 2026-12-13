// ADR-0015 §4, the import library: a batch of uploads (a ChatGPT or Claude export, files, a folder of documents)
// read into one item per conversation or document, each readable before anything is imported, each marked
// "bring in", "skip" or "later", then imported by a job and walked through in the review queue. A staging area,
// like jobs and uploads (work.ts): workspace and actor ids without foreign keys to workspace data, never part of a
// backup. What it imports becomes ordinary sources, which are.
import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const importBatchStatus = pgEnum('import_batch_status', ['reading', 'ready', 'failed']);
export const importItemKind = pgEnum('import_item_kind', ['conversation', 'document']);
export const importDecision = pgEnum('import_decision', ['undecided', 'bring_in', 'skip', 'later']);
export const importItemStatus = pgEnum('import_item_status', ['not_imported', 'queued', 'imported', 'failed']);

export const importBatch = pgTable('import_batch', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  createdByActorId: uuid('created_by_actor_id').notNull(),
  /** The uploads read into this batch: `[{ uploadId, fileName, sha256, byteLength }]`. */
  uploads: jsonb('uploads').$type<Array<Record<string, unknown>>>().notNull(),
  status: importBatchStatus('status').notNull().default('reading'),
  readJobId: uuid('read_job_id'),
  /** `{ conversations, documents, unreadable }`. */
  counts: jsonb('counts').$type<Record<string, number>>().notNull().default({}),
  /** What was not read, in plain groups: `[{ kind, count, examples }]`. */
  notRead: jsonb('not_read').$type<Array<Record<string, unknown>>>().notNull().default([]),
  /** Conversations that could not be read: `[{ position, reason }]`, the first 50. */
  problems: jsonb('problems').$type<Array<Record<string, unknown>>>().notNull().default([]),
  /** Project names the export carries (Claude's projects.json): `{ id: name }`. */
  projects: jsonb('projects').$type<Record<string, string>>().notNull().default({}),
  error: text('error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp('read_at', { withTimezone: true }),
}, table => [index('import_batch_workspace_idx').on(table.workspaceId, table.createdAt)]);

export const importItem = pgTable('import_item', {
  id: uuid('id').primaryKey(),
  batchId: uuid('batch_id').notNull().references(() => importBatch.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull(),
  /** Order in the export (0-based), across the batch's uploads. */
  position: integer('position').notNull(),
  kind: importItemKind('kind').notNull(),
  /** `chatgpt` or `claude` for a conversation; null for a document. */
  provider: text('provider'),
  externalId: text('external_id'),
  originKey: text('origin_key'),
  title: text('title').notNull(),
  fileName: text('file_name'),
  sourceCreatedAt: timestamp('source_created_at', { withTimezone: true }),
  sourceUpdatedAt: timestamp('source_updated_at', { withTimezone: true }),
  projectId: text('project_id'),
  messageCount: integer('message_count'),
  charLength: integer('char_length').notNull(),
  preview: text('preview').notNull(),
  /**
   * The raw conversation (JSON), the document text, or a file's own bytes (ADR-0025 §9), kept unchanged in storage until
   * the batch is removed.
   */
  storageKey: text('storage_key').notNull(),
  /**
   * ADR-0023 §8, a conversation, and ADR-0025 §9, a file that is not text: where its bytes sat in the upload it was read
   * from, so the import can say so on the original it keeps. The upload's SHA-256, the archive member (null when the
   * upload is the file itself) and, for a conversation, the byte range inside that member or file, uncompressed. Null
   * for items read before this was recorded.
   */
  uploadSha256: text('upload_sha256'),
  uploadMember: text('upload_member'),
  rawByteStart: bigint('raw_byte_start', { mode: 'number' }),
  rawByteEnd: bigint('raw_byte_end', { mode: 'number' }),
  /**
   * ADR-0025 §9, a document item that is a file that is not text (a PDF; Word, PowerPoint and Excel once their
   * extractors are registered), read for the library by the same extractor, in the reading child, as a file brought in
   * is. Its own bytes are under `storage_key`; their SHA-256 and size, and the type recognised from them, are here.
   * What reading gave (the text layer and its map) is kept beside them in storage, `imports/<batch>/<item>.reading.json`.
   * `read_state` and `read_reason` are the file's codes (`read`, `read_in_part`, `not_read`; `no_text`, `locked`, ...).
   * Null on every other item. Importing it brings the file in as `POST /v1/sources/files` does: identified by its bytes.
   */
  mediaType: text('media_type'),
  originalSha256: text('original_sha256'),
  originalByteLength: bigint('original_byte_length', { mode: 'number' }),
  readState: text('read_state'),
  readReason: text('read_reason'),
  /** How it relates to what the workspace held when the batch was read: new, unchanged, changed, older, deleted. */
  existingState: text('existing_state').notNull(),
  existingSourceId: uuid('existing_source_id'),
  decision: importDecision('decision').notNull().default('undecided'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decidedByActorId: uuid('decided_by_actor_id'),
  importStatus: importItemStatus('import_status').notNull().default('not_imported'),
  importJobId: uuid('import_job_id'),
  sourceId: uuid('source_id'),
  /** The importer's outcome: created, unchanged, revised, duplicate_content, older_revision, deleted_skipped. */
  importOutcome: text('import_outcome'),
  importError: text('import_error'),
  importedAt: timestamp('imported_at', { withTimezone: true }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
}, table => [
  index('import_item_batch_idx').on(table.batchId, table.position),
  index('import_item_decision_idx').on(table.batchId, table.decision),
  index('import_item_origin_idx').on(table.workspaceId, table.originKey),
  check('import_item_position', sql`${table.position} >= 0`),
  // ADR-0025 §9: a file item has all of its file columns or none, is a document, and has a reason exactly when not read.
  check('import_item_file', sql`(${table.originalSha256} IS NULL) = (${table.mediaType} IS NULL)
    AND (${table.originalSha256} IS NULL) = (${table.originalByteLength} IS NULL)
    AND (${table.originalSha256} IS NULL) = (${table.readState} IS NULL)
    AND (${table.originalSha256} IS NULL OR (${table.kind} = 'document' AND ${table.originalByteLength} > 0))`),
  check('import_item_read_state', sql`${table.readState} IS NULL OR ${table.readState} IN ('read', 'read_in_part', 'not_read')`),
  check('import_item_read_reason', sql`(${table.readState} IS NOT DISTINCT FROM 'not_read') = (${table.readReason} IS NOT NULL)
    AND (${table.readReason} IS NULL OR ${table.readReason} IN ('no_text', 'locked', 'damaged', 'too_large', 'type_not_read', 'stopped'))`),
]);
