// #13 AI tables (ADR-0007). Changing this file is a gated change. Migration: drizzle/0002_ai_usage.sql.
// Previews keep no prompt text: execute rebuilds the prompt from the immutable revision and refuses unless
// its sha256 equals the previewed one. Usage rows are the cap ledger and survive source deletion.
// ADR-0015 §11 (migration 0015_ai_caps.sql): caps the owner stored, per workspace, and the index for the daily window.
// ADR-0018 §4 (migration 0017_ai_models_per_task.sql): previews and ledger rows record the price table's version, the
// task and the tier; ledger rows also the cache tokens. Nullable: rows made before it have none (one task, one model per
// provider, no cache split), and a preview without a price version is refused at execute as stale.
// ADR-0019 (migration 0018_ai_consent.sql): consents (`ai_consent`), and on previews and ledger rows the consent and the
// mode a call was sent under; previews also the instructions' version and each context record's version, from which
// GET /v1/ai/sent/:previewId rebuilds what was sent.
import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { actor, source, sourceRevision, workspace } from './index.js';

/** One preview: what would be sent, to whom, at what estimated cost, until when. Single use. */
export const aiPreview = pgTable('ai_preview', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  sourceId: uuid('source_id').notNull().references(() => source.id, { onDelete: 'cascade' }),
  revisionId: uuid('revision_id').notNull().references(() => sourceRevision.id, { onDelete: 'cascade' }),
  startChar: integer('start_char').notNull(),
  endChar: integer('end_char').notNull(),
  recordIds: jsonb('record_ids').$type<string[]>().notNull().default([]),
  promptSha256: text('prompt_sha256').notNull(),
  promptChars: integer('prompt_chars').notNull(),
  inputTokensEstimate: integer('input_tokens_estimate').notNull(),
  maxOutputTokens: integer('max_output_tokens').notNull(),
  estimatedCostMicroUsd: bigint('estimated_cost_micro_usd', { mode: 'number' }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  executedAt: timestamp('executed_at', { withTimezone: true }),
  /** ADR-0018 §4: the price table the estimate used (its date, YYYY-MM-DD); execute refuses any other. */
  priceVersion: text('price_version'),
  /** ADR-0018 §1: the task (`find_decisions`) and the tier its model belongs to (`small`, `mid` or `top`). */
  task: text('task'),
  tier: text('tier'),
  /**
   * ADR-0019 §5: how the person asked (`every_request`, `once` or `standing`; rows made before it `every_request`) and the
   * consent a `once` or `standing` preview was made under. No foreign key: the consent row stays as history either way.
   */
  consentId: uuid('consent_id'),
  consentMode: text('consent_mode').notNull().default('every_request'),
  /** ADR-0019 §6: the instructions' version (prompt.ts); null for previews made before versions (they used version 1). */
  instructionsVersion: integer('instructions_version'),
  /** ADR-0019 §6: each context record at the version sent, in the order sent; null for previews made before it. */
  recordVersions: jsonb('record_versions').$type<Array<{ id: string; versionNo: number }>>(),
}, table => [
  index('ai_preview_workspace_idx').on(table.workspaceId),
  check('ai_preview_provider_check', sql`${table.provider} IN ('anthropic', 'openai')`),
  check('ai_preview_tier_check', sql`${table.tier} IN ('small', 'mid', 'top')`),
  check('ai_preview_consent_mode_check', sql`${table.consentMode} IN ('every_request', 'once', 'standing')`),
  check('ai_preview_consent_check', sql`(${table.consentMode} = 'every_request') = (${table.consentId} IS NULL)`),
]);

/**
 * The cap ledger: one row per provider call. `reserved` rows count their reservation against the month's cap
 * until settled; `settled` rows count their actual cost (from the provider's reported usage). The daily cap
 * (ADR-0015 §11) counts the rows whose `created_at` (the moment of the reservation) falls on the UTC day.
 */
export const aiUsage = pgTable('ai_usage', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  actorId: uuid('actor_id').references(() => actor.id),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  /** Calendar month in UTC, YYYY-MM. */
  month: text('month').notNull(),
  /** The preview this call executed. No foreign key: previews go with their source, the ledger stays. */
  previewId: uuid('preview_id').notNull(),
  promptSha256: text('prompt_sha256').notNull(),
  state: text('state').notNull().default('reserved'),
  outcome: text('outcome'),
  reservedMicroUsd: bigint('reserved_micro_usd', { mode: 'number' }).notNull(),
  actualMicroUsd: bigint('actual_micro_usd', { mode: 'number' }),
  /** The whole input as reported, cached parts included. */
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  settledAt: timestamp('settled_at', { withTimezone: true }),
  /** ADR-0018 §4: the price table the call was reserved and settled with (its date, YYYY-MM-DD). */
  priceVersion: text('price_version'),
  /** ADR-0018 §1: the task and the tier. */
  task: text('task'),
  tier: text('tier'),
  /** ADR-0018 §4: the parts of `input_tokens` settled at the cache-read and the cache-write price. */
  cacheReadTokens: integer('cache_read_tokens'),
  cacheWriteTokens: integer('cache_write_tokens'),
  /**
   * ADR-0019 §9: the consent the call was sent under and how the person asked; rows made before it `every_request`, which
   * is how they were sent. No foreign key, like `preview_id`: the ledger outlives everything. The index serves ceilings.
   */
  consentId: uuid('consent_id'),
  consentMode: text('consent_mode').notNull().default('every_request'),
}, table => [
  index('ai_usage_provider_month_idx').on(table.provider, table.month),
  index('ai_usage_provider_created_idx').on(table.provider, table.createdAt),
  index('ai_usage_consent_idx').on(table.consentId),
  check('ai_usage_provider_check', sql`${table.provider} IN ('anthropic', 'openai')`),
  check('ai_usage_state_check', sql`${table.state} IN ('reserved', 'settled')`),
  check('ai_usage_tier_check', sql`${table.tier} IN ('small', 'mid', 'top')`),
  check('ai_usage_consent_mode_check', sql`${table.consentMode} IN ('every_request', 'once', 'standing')`),
  check('ai_usage_consent_check', sql`(${table.consentMode} = 'every_request') = (${table.consentId} IS NULL)`),
]);

/**
 * ADR-0015 §11: a cap the owner set, per workspace, provider and period (`daily` or `monthly`), in micro-USD; 0 means
 * stopped. Without a row the setting applies (POII_AI_DAILY_CAP_USD_*, POII_AI_MONTHLY_CAP_USD_*). One row per
 * workspace, provider and period, changed in place; each change is in the audit log (`ai.cap_changed`, the old and the
 * new value). Not in a backup: a restore starts from the settings, so a backup can never raise this install's caps.
 * Foreign keys cascade with the workspace and its actors, as for share links, so that a restore (which replaces the
 * empty bootstrap workspace) also removes them.
 */
export const aiCap = pgTable('ai_cap', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  period: text('period').notNull(),
  capMicroUsd: bigint('cap_micro_usd', { mode: 'number' }).notNull(),
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedByActorId: uuid('updated_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex('ai_cap_workspace_provider_period_unique').on(table.workspaceId, table.provider, table.period),
  check('ai_cap_provider_check', sql`${table.provider} IN ('anthropic', 'openai')`),
  check('ai_cap_period_check', sql`${table.period} IN ('daily', 'monthly')`),
  check('ai_cap_amount_check', sql`${table.capMicroUsd} >= 0`),
]);

export type AiCapRow = typeof aiCap.$inferSelect;

/**
 * ADR-0019 §9: a person's consent to send to one provider and spend within a stated scope, without being asked again
 * each time: `once` for one source (or, from step 7, one chat), `standing` for the whole workspace. Only the person who
 * gave it can send under it. It never changes in place: a change is a new row that ends the old one (`replaced`) in the
 * same transaction. At most one is in force per person, provider and subject: two partial unique indexes, one for a
 * named subject and one for the workspace, whose subject id is null. Expiry needs no write: a row past `expires_at` is
 * no longer in force. Holds a scope and ids, never text. Kept with the workspace, ended ones included; not in a backup,
 * so a restore never gives permission to spend. No foreign key on the subject: the row outlives a deleted source, as
 * history. Other foreign keys cascade with the workspace and its actors, as for `ai_cap`.
 */
export const aiConsent = pgTable('ai_consent', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  grantedByActorId: uuid('granted_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  mode: text('mode').notNull(),
  subjectKind: text('subject_kind').notNull(),
  subjectId: uuid('subject_id'),
  provider: text('provider').notNull(),
  /** At least one; each task and tier once, with the model the tier had when it was given. */
  tasks: jsonb('tasks').$type<Array<{ task: string; tier: string; model: string }>>().notNull(),
  priceVersion: text('price_version').notNull(),
  ceilingMicroUsd: bigint('ceiling_micro_usd', { mode: 'number' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  /** Null when POII ended it (its source became never-send or was deleted). */
  endedByActorId: uuid('ended_by_actor_id').references(() => actor.id, { onDelete: 'cascade' }),
  endReason: text('end_reason'),
  replacesConsentId: uuid('replaces_consent_id'),
}, table => [
  uniqueIndex('ai_consent_in_force_subject_unique')
    .on(table.workspaceId, table.grantedByActorId, table.provider, table.subjectKind, table.subjectId)
    .where(sql`${table.endedAt} IS NULL AND ${table.subjectId} IS NOT NULL`),
  uniqueIndex('ai_consent_in_force_workspace_unique')
    .on(table.workspaceId, table.grantedByActorId, table.provider)
    .where(sql`${table.endedAt} IS NULL AND ${table.subjectKind} = 'workspace'`),
  index('ai_consent_subject_idx').on(table.subjectKind, table.subjectId),
  check('ai_consent_mode_check', sql`${table.mode} IN ('once', 'standing')`),
  check('ai_consent_subject_kind_check', sql`${table.subjectKind} IN ('source', 'chat', 'workspace')`),
  check('ai_consent_subject_check', sql`(${table.subjectKind} = 'workspace') = (${table.subjectId} IS NULL)`),
  check('ai_consent_mode_subject_check', sql`(${table.mode} = 'standing') = (${table.subjectKind} = 'workspace')`),
  check('ai_consent_provider_check', sql`${table.provider} IN ('anthropic', 'openai')`),
  check('ai_consent_ceiling_check', sql`${table.ceilingMicroUsd} IS NULL OR ${table.ceilingMicroUsd} >= 10000`),
  check('ai_consent_end_reason_check', sql`${table.endReason} IN ('withdrawn', 'replaced', 'never_send', 'subject_deleted')`),
  check('ai_consent_ended_check', sql`(${table.endedAt} IS NULL) = (${table.endReason} IS NULL)`),
]);

export type AiConsentRow = typeof aiConsent.$inferSelect;
