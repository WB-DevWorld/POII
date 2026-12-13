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
// ADR-0018 §6 (migration 0019_ai_result.sql): reused results. `ai_result` keeps a complete answer for exactly the same
// text, model and instructions; `ai_result_input` links it to every source revision, passage and record whose text went
// into it, so that never-send and deletion remove it in the same transaction.
// ADR-0020 §3 (migration 0021_chat.sql): a preview of an Ask POII turn (task `ask`) names its turn, the first turn its
// request sends (`history_from`) and what it left out (`left_out`); previews of finding decisions leave all three null.
// ADR-0024 §11 and §12 (migration 0024_work_with_a_model.sql): a preview of a turn of "Work with a model" (task `work`)
// names its turn like one of task `ask`, and binds the envelope (`envelope_sha256`), the turn limit and the version of
// the canonical form; a consent of a chat of that mode names the scope version it covered and its SHA-256.
import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { chatTurn } from './chat.js';
import { actor, record, source, sourcePassage, sourceRevision, workspace } from './index.js';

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
  /**
   * ADR-0021 §11 (migration 0020_organise): what an `organise` request held, as ids and offsets, never text: the passage
   * spans sent in order, the vocabulary's ids in order, the ids already on the source, the part, the parts and the scope.
   * "What was sent" rebuilds from it. Null for other tasks.
   */
  taskInput: jsonb('task_input').$type<Record<string, unknown>>(),
  /**
   * ADR-0020 §3: for task `ask`, the chat turn (its source is the chat, its revision and span the person's message), the
   * first turn whose messages the request sends (earlier ones were trimmed at the length limit), and what the request
   * replaced by a fixed line because it is never send to AI now, by turn. The new items it sent are `chat_material` rows
   * naming this preview. Goes with its turn. Null, all three, for every other task.
   */
  chatTurnId: uuid('chat_turn_id').references(() => chatTurn.id, { onDelete: 'cascade' }),
  historyFrom: integer('history_from'),
  leftOut: jsonb('left_out').$type<AiPreviewLeftOut[]>(),
  /**
   * ADR-0024 §11: for task `work`, the turn's first request is `prompt_sha256` (of the canonical form of version
   * `canonical_version`; null on every other preview, which use ADR-0020's), and the envelope everything later in the turn
   * may be drawn from is bound by `envelope_sha256`: the chat and turn, the scope version and its hash, the versions of the
   * definitions and instructions, provider, tier, model, price version, the turn limit and the limits on rounds, reads and
   * characters. `turn_limit_micro_usd` is the turn's limit, reserved whole before its first call (§4). All three are set
   * together, only for `work`.
   */
  envelopeSha256: text('envelope_sha256'),
  turnLimitMicroUsd: bigint('turn_limit_micro_usd', { mode: 'number' }),
  canonicalVersion: integer('canonical_version'),
}, table => [
  index('ai_preview_workspace_idx').on(table.workspaceId),
  index('ai_preview_chat_turn_idx').on(table.chatTurnId),
  check('ai_preview_provider_check', sql`${table.provider} IN ('anthropic', 'openai')`),
  check('ai_preview_tier_check', sql`${table.tier} IN ('small', 'mid', 'top')`),
  check('ai_preview_consent_mode_check', sql`${table.consentMode} IN ('every_request', 'once', 'standing')`),
  check('ai_preview_consent_check', sql`(${table.consentMode} = 'every_request') = (${table.consentId} IS NULL)`),
  // ADR-0024 §12: a preview of either Ask POII mode names its turn; no other preview does.
  check('ai_preview_chat_check', sql`COALESCE(${table.task} IN ('ask', 'work'), false) = (${table.chatTurnId} IS NOT NULL)`),
  check('ai_preview_chat_fields_check', sql`(${table.chatTurnId} IS NULL) = (${table.historyFrom} IS NULL) AND (${table.chatTurnId} IS NULL) = (${table.leftOut} IS NULL)`),
  check('ai_preview_history_from_check', sql`${table.historyFrom} BETWEEN 1 AND 50`),
  check('ai_preview_left_out_check', sql`jsonb_typeof(${table.leftOut}) = 'array'`),
  check('ai_preview_work_check', sql`COALESCE(${table.task} = 'work', false) = (${table.envelopeSha256} IS NOT NULL) AND (${table.envelopeSha256} IS NULL) = (${table.turnLimitMicroUsd} IS NULL) AND (${table.envelopeSha256} IS NULL) = (${table.canonicalVersion} IS NULL)`),
  check('ai_preview_envelope_sha256_check', sql`${table.envelopeSha256} ~ '^[0-9a-f]{64}$'`),
  check('ai_preview_turn_limit_check', sql`${table.turnLimitMicroUsd} > 0`),
  check('ai_preview_canonical_version_check', sql`${table.canonicalVersion} >= 1`),
]);

/**
 * ADR-0020 §3: one earlier turn's parts that a chat request no longer sends because they are never send to AI now: the
 * keys of its items, its answer, its message. Each is replaced by a fixed line ("(This item is no longer available to
 * this chat.)" and the like), so the request stays in order and "What was sent" can rebuild it.
 */
export interface AiPreviewLeftOut {
  turnNo: number;
  itemKeys: string[];
  answer: boolean;
  message: boolean;
}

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
  /**
   * ADR-0024 §3: a consent for a chat of "Work with a model" names the scope version it was given for and that version's
   * SHA-256; a widened scope asks again (`consent_out_of_scope`, reason `scope`). Null for every other consent, a standing
   * one included (its chats each have their own scope). No foreign key, like the subject: the consent outlives the chat.
   */
  scopeVersionNo: integer('scope_version_no'),
  scopeSha256: text('scope_sha256'),
}, table => [
  uniqueIndex('ai_consent_in_force_subject_unique')
    .on(table.workspaceId, table.grantedByActorId, table.provider, table.subjectKind, table.subjectId)
    .where(sql`${table.endedAt} IS NULL AND ${table.subjectId} IS NOT NULL`),
  uniqueIndex('ai_consent_in_force_workspace_unique')
    .on(table.workspaceId, table.grantedByActorId, table.provider)
    .where(sql`${table.endedAt} IS NULL AND ${table.subjectKind} = 'workspace'`),
  index('ai_consent_subject_idx').on(table.subjectKind, table.subjectId),
  check('ai_consent_mode_check', sql`${table.mode} IN ('once', 'standing')`),
  // ADR-0021 §8 (migration 0020_organise): `run`, one organising run (mode `once`, the run's job id), ended `run_finished`.
  check('ai_consent_subject_kind_check', sql`${table.subjectKind} IN ('source', 'chat', 'workspace', 'run')`),
  check('ai_consent_subject_check', sql`(${table.subjectKind} = 'workspace') = (${table.subjectId} IS NULL)`),
  check('ai_consent_mode_subject_check', sql`(${table.mode} = 'standing') = (${table.subjectKind} = 'workspace')`),
  check('ai_consent_provider_check', sql`${table.provider} IN ('anthropic', 'openai')`),
  check('ai_consent_ceiling_check', sql`${table.ceilingMicroUsd} IS NULL OR ${table.ceilingMicroUsd} >= 10000`),
  check('ai_consent_end_reason_check', sql`${table.endReason} IN ('withdrawn', 'replaced', 'never_send', 'subject_deleted', 'run_finished')`),
  check('ai_consent_ended_check', sql`(${table.endedAt} IS NULL) = (${table.endReason} IS NULL)`),
  check('ai_consent_scope_check', sql`(${table.scopeVersionNo} IS NULL) = (${table.scopeSha256} IS NULL) AND (${table.scopeVersionNo} IS NULL OR (${table.scopeVersionNo} >= 1 AND ${table.subjectKind} = 'chat'))`),
  check('ai_consent_scope_sha256_check', sql`${table.scopeSha256} ~ '^[0-9a-f]{64}$'`),
]);

export type AiConsentRow = typeof aiConsent.$inferSelect;

/**
 * What `ai_result.result` holds: the provider's answer as returned and parsed, before it was anchored against any text.
 * Each candidate keeps the model's own quote and its offsets relative to the text sent (the span), so every use anchors
 * it again against the current text (ai/candidates.ts anchorCandidates).
 */
export interface StoredAiAnswer {
  candidates: Array<{ kind: 'fact' | 'requirement' | 'decision' | 'question'; title: string; body: string; quote: string; startChar: number; endChar: number }>;
  /** The readable problems the answer itself carried (a dropped candidate, say). Never prompt text. */
  errors: string[];
}

/**
 * ADR-0018 §6: a reused result. One complete answer (outcome `ok`, not stopped early) for exactly the same text, model
 * and instructions, offered instead of calling the provider again. `key` is the sha256 of the task, the provider, the
 * model, the output limit, the instructions' version, the fixed answer format and the sha256 of the exact text sent
 * (ai/result-cache.ts resultKey); there is no normalisation, because the stored offsets must fit the text. At most one
 * per workspace and key: "Run again" replaces it. Entries never cross workspaces; within one they serve everyone allowed
 * to use AI there (default, owner to confirm). Removed 90 days after `created_at` (AI_RESULT_KEEP_DAYS, default, owner to
 * confirm), with every source, revision, passage or record it was derived from (ai_result_input), and when any of them
 * becomes never send to AI. Not in a backup (default, owner to confirm): a restore can never bring back a result derived
 * from something deleted since. Foreign keys cascade with the workspace and its actors, as for `ai_consent`.
 */
export const aiResult = pgTable('ai_result', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  /** Who caused it: the person whose call made it. */
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  task: text('task').notNull(),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  /** The tier its model belonged to when it answered; not part of the key (the model is). */
  tier: text('tier').notNull(),
  instructionsVersion: integer('instructions_version').notNull(),
  maxOutputTokens: integer('max_output_tokens').notNull(),
  promptSha256: text('prompt_sha256').notNull(),
  /** The price table the call was settled at, and what it cost then: reported usage, or the upper estimate without it. */
  priceVersion: text('price_version').notNull(),
  costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }).notNull(),
  costBasis: text('cost_basis').notNull(),
  /** The preview of the call that made it ("what was sent" then). No foreign key, like ai_usage.preview_id. */
  previewId: uuid('preview_id').notNull(),
  result: jsonb('result').$type<StoredAiAnswer>().notNull(),
  /** When the provider answered. */
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
}, table => [
  uniqueIndex('ai_result_workspace_key_unique').on(table.workspaceId, table.key),
  index('ai_result_created_idx').on(table.createdAt),
  check('ai_result_provider_check', sql`${table.provider} IN ('anthropic', 'openai')`),
  check('ai_result_tier_check', sql`${table.tier} IN ('small', 'mid', 'top')`),
  check('ai_result_cost_basis_check', sql`${table.costBasis} IN ('reported', 'estimate')`),
]);

export type AiResultRow = typeof aiResult.$inferSelect;

/**
 * ADR-0018 §6: what went into a stored result, one row per input: a source revision with the span sent (`revision`), a
 * passage (`passage`, for organising; finding decisions sends a span), or a context record at the version sent
 * (`record`). The call that made it links its material, and each use links the material it was used for, so the
 * strictest setting wins: when any of them becomes never send to AI the entry is deleted in that transaction
 * (sources.service.ts, records.repository.ts). Each reference cascades, and the trigger `ai_result_input_gone`
 * (migration 0019) deletes the entry whenever one of its input rows goes, so an entry never outlives a deleted source,
 * revision, passage or record, whatever path deletes it.
 */
export const aiResultInput = pgTable('ai_result_input', {
  id: uuid('id').primaryKey(),
  resultId: uuid('result_id').notNull().references(() => aiResult.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  sourceId: uuid('source_id').references(() => source.id, { onDelete: 'cascade' }),
  revisionId: uuid('revision_id').references(() => sourceRevision.id, { onDelete: 'cascade' }),
  /** The span of the revision that was sent, in UTF-16 code units like every locator. */
  startChar: integer('start_char'),
  endChar: integer('end_char'),
  passageId: uuid('passage_id').references(() => sourcePassage.id, { onDelete: 'cascade' }),
  recordId: uuid('record_id').references(() => record.id, { onDelete: 'cascade' }),
  recordVersionNo: integer('record_version_no'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('ai_result_input_result_idx').on(table.resultId),
  index('ai_result_input_source_idx').on(table.sourceId),
  index('ai_result_input_revision_idx').on(table.revisionId),
  index('ai_result_input_passage_idx').on(table.passageId),
  index('ai_result_input_record_idx').on(table.recordId),
  check('ai_result_input_kind_check', sql`${table.kind} IN ('revision', 'passage', 'record')`),
  check('ai_result_input_revision_check', sql`${table.kind} <> 'revision' OR (${table.sourceId} IS NOT NULL AND ${table.revisionId} IS NOT NULL AND ${table.startChar} IS NOT NULL AND ${table.endChar} IS NOT NULL)`),
  check('ai_result_input_passage_check', sql`${table.kind} <> 'passage' OR (${table.passageId} IS NOT NULL AND ${table.sourceId} IS NOT NULL AND ${table.revisionId} IS NOT NULL)`),
  check('ai_result_input_record_check', sql`${table.kind} <> 'record' OR (${table.recordId} IS NOT NULL AND ${table.recordVersionNo} IS NOT NULL)`),
]);

export type AiResultInputRow = typeof aiResultInput.$inferSelect;
