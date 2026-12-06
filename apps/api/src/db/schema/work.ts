// Background work (ADR-0017): jobs and resumable uploads. Operational tables, like ops.ts: they carry the workspace
// and the actor who asked (ADR-0016 §1) but no foreign keys to workspace data, because a restore replaces the
// bootstrap workspace and must never trip over them. Never part of a backup: a restore starts with no jobs and no
// uploads in progress.
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const jobStatus = pgEnum('job_status', ['queued', 'running', 'succeeded', 'failed', 'cancelled']);

/** One unit of background work: an import, an export, a backup, assembling an upload. */
export const job = pgTable('job', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  /** Who asked for it. The job runs with that actor's capabilities, checked again when it runs. */
  createdByActorId: uuid('created_by_actor_id').notNull(),
  kind: text('kind').notNull(),
  status: jobStatus('status').notNull().default('queued'),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  /** `{ done, total, message }`, updated while it runs. */
  progress: jsonb('progress').$type<Record<string, unknown>>().notNull().default({}),
  result: jsonb('result').$type<Record<string, unknown>>(),
  /** `{ code, message }` of the last failure, shown while a retry waits or runs and when the job fails; cleared (null) once it succeeds or is cancelled. */
  error: jsonb('error').$type<Record<string, unknown>>(),
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(3),
  /** Not before this time (backoff after a failure). */
  runAfter: timestamp('run_after', { withTimezone: true }).notNull().defaultNow(),
  /** Which runner holds it, and until when. A lapsed lease lets another runner take it over. */
  leaseOwner: text('lease_owner'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  cancelRequested: boolean('cancel_requested').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('job_claim_idx').on(table.status, table.runAfter),
  index('job_workspace_idx').on(table.workspaceId, table.createdAt),
  check('job_attempts_nonnegative', sql`${table.attempts} >= 0 AND ${table.maxAttempts} >= 1`),
]);

export const uploadStatus = pgEnum('upload_status', ['receiving', 'assembling', 'complete', 'failed', 'cancelled']);

/**
 * A file sent in parts (ADR-0017): each part is stored as it arrives, so a dropped connection costs one part, not
 * the file. Once complete, the bytes are stored once under their SHA-256 (`originals/<sha256>`).
 */
export const upload = pgTable('upload', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  createdByActorId: uuid('created_by_actor_id').notNull(),
  /** As the sender named it. Data, not instructions. */
  fileName: text('file_name').notNull(),
  mediaType: text('media_type').notNull(),
  byteLength: bigint('byte_length', { mode: 'number' }).notNull(),
  chunkSize: integer('chunk_size').notNull(),
  chunkCount: integer('chunk_count').notNull(),
  /** What the sender says the SHA-256 is; checked when the file is put together. */
  expectedSha256: text('expected_sha256'),
  sha256: text('sha256'),
  storageKey: text('storage_key'),
  status: uploadStatus('status').notNull().default('receiving'),
  jobId: uuid('job_id'),
  error: text('error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  /** An upload still receiving after this is removed with its parts. */
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, table => [
  index('upload_workspace_idx').on(table.workspaceId, table.createdAt),
  index('upload_sha_idx').on(table.workspaceId, table.sha256),
  check('upload_sizes', sql`${table.byteLength} > 0 AND ${table.chunkSize} > 0 AND ${table.chunkCount} > 0`),
]);

/** A received part of an upload. Stored at `uploads/<upload id>/part-<index>`. */
export const uploadPart = pgTable('upload_part', {
  uploadId: uuid('upload_id').notNull().references(() => upload.id, { onDelete: 'cascade' }),
  index: integer('index').notNull(),
  byteLength: integer('byte_length').notNull(),
  sha256: text('sha256').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.uploadId, table.index] })]);
