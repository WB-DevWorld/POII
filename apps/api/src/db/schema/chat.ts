// ADR-0020 Ask POII (migration 0021_chat.sql): a chat is a source of kind `chat`, and these tables hold what its text
// does not: the chat itself, its turns, the material each turn's request sent, the checked citations of each answer, and
// the candidates the AI drafted. Changing this file is a gated change (data model).
//
// Everything here goes with the chat's own source: `chat` cascades with it, the turns with the chat, and material,
// citations and proposals with their turn. The ledger (`ai_usage`) stays, as for every source. The ids of what a turn
// sent, cited or proposed from (another source, revision or record) carry no foreign key: like `ai_usage.preview_id` and
// `ai_preview.record_versions`, they say what was sent and outlive the deletion of what they name, so the chat can say
// "no longer available to this chat" and "What was sent" can answer `not_held`. They hold ids, characters and SHA-256
// hashes, never text. In v2 backups (docs/backup-format.md), so that never-send still reaches a restored chat's answers.
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { actor, source, sourceRevision, workspace } from './index.js';

/** An item key as POII writes it between item markers (`<<<POII-ITEM M3 …>>>`): a capital letter and a number. */
const ITEM_KEY = '^[A-Z][1-9][0-9]{0,3}$';
const SHA256_HEX = '^[0-9a-f]{64}$';

/**
 * ADR-0020 §1 and §10: one Ask POII chat. Its key is the id of its source (kind `chat`), which holds its text: a header,
 * then each message and answer appended as revisions. Title, never-send flag (as kept, §8), archiving and filing are the
 * source's. `scope_source_id` is set null when that source is deleted: the chat stays readable and cannot send
 * (`409 chat_scope_gone`). `provider` and `tier` are null for a chat started without AI (answered without AI, §2); they
 * are set together. `ai_allowed_requested` is the person's own never-send flag (§8): `source.ai_allowed` of a chat is kept
 * from it and from every answer's flag.
 */
export const chat = pgTable('chat', {
  sourceId: uuid('source_id').primaryKey().references(() => source.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  /** The person who started it, and the only one who sends its turns (default, owner to confirm). */
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
  scopeKind: text('scope_kind').notNull(),
  scopeSourceId: uuid('scope_source_id').references(() => source.id, { onDelete: 'set null' }),
  provider: text('provider'),
  tier: text('tier'),
  aiAllowedRequested: boolean('ai_allowed_requested').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('chat_workspace_created_idx').on(table.workspaceId, table.createdAt),
  index('chat_created_by_idx').on(table.createdByActorId),
  index('chat_scope_source_idx').on(table.scopeSourceId),
  check('chat_scope_kind_check', sql`${table.scopeKind} IN ('workspace', 'source')`),
  // A whole-workspace chat names no source; a one-source chat names it until that source is deleted (then null).
  check('chat_scope_check', sql`${table.scopeKind} = 'source' OR ${table.scopeSourceId} IS NULL`),
  check('chat_scope_self_check', sql`${table.scopeSourceId} IS NULL OR ${table.scopeSourceId} <> ${table.sourceId}`),
  check('chat_provider_check', sql`${table.provider} IN ('anthropic', 'openai')`),
  check('chat_tier_check', sql`${table.tier} IN ('small', 'mid', 'top')`),
  check('chat_provider_tier_check', sql`(${table.provider} IS NULL) = (${table.tier} IS NULL)`),
]);

export type ChatRow = typeof chat.$inferSelect;

/**
 * ADR-0020 §1, §4 and §10: one turn, the person's message and its answer, each a revision of the chat's source with one
 * author. The message is saved first (`unsent`), before any preview; `waiting` while its job runs (at most one per
 * chat); then `answered` (by the AI actor of the provider and model), `answered_without_ai` (by POII, the system actor)
 * or `failed` with its code. `preview_id` is the preview sent and `job_id` its job, with no foreign key, like the
 * ledger. The answer's revision holds the answer block and POII's block (their characters below). The counts say what
 * the citation check kept and removed and what retrieval found and sent per label; `never_send_left_out` counts matches
 * left out as never send to AI (a count, never a title). `search_words` are the words POII searched for, taken only from
 * the person's messages. `answer_ai_allowed` is false while anything in this turn's request, its history included, is
 * never send to AI (§8); POII keeps it whenever a source's or a record's flag changes.
 */
export const chatTurn = pgTable('chat_turn', {
  id: uuid('id').primaryKey(),
  chatId: uuid('chat_id').notNull().references(() => chat.sourceId, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  turnNo: integer('turn_no').notNull(),
  askedByActorId: uuid('asked_by_actor_id').notNull().references(() => actor.id),
  /** The revision that added the person's message, and the message's characters in it (UTF-16, like every locator). */
  messageRevisionId: uuid('message_revision_id').notNull().references(() => sourceRevision.id, { onDelete: 'cascade' }),
  messageStartChar: integer('message_start_char').notNull(),
  messageEndChar: integer('message_end_char').notNull(),
  state: text('state').notNull().default('unsent'),
  failureCode: text('failure_code'),
  previewId: uuid('preview_id'),
  jobId: uuid('job_id'),
  /** The AI actor of the provider and model that answered, or POII (the system actor) for an answer without AI. */
  answeredByActorId: uuid('answered_by_actor_id').references(() => actor.id),
  answerRevisionId: uuid('answer_revision_id').references(() => sourceRevision.id, { onDelete: 'cascade' }),
  answerStartChar: integer('answer_start_char'),
  answerEndChar: integer('answer_end_char'),
  poiiStartChar: integer('poii_start_char'),
  poiiEndChar: integer('poii_end_char'),
  coverage: text('coverage'),
  statementsKept: integer('statements_kept').notNull().default(0),
  statementsRemoved: integer('statements_removed').notNull().default(0),
  citationsKept: integer('citations_kept').notNull().default(0),
  citationsRemoved: integer('citations_removed').notNull().default(0),
  foundConfirmed: integer('found_confirmed').notNull().default(0),
  foundReplaced: integer('found_replaced').notNull().default(0),
  foundCandidate: integer('found_candidate').notNull().default(0),
  foundSource: integer('found_source').notNull().default(0),
  sentConfirmed: integer('sent_confirmed').notNull().default(0),
  sentReplaced: integer('sent_replaced').notNull().default(0),
  sentCandidate: integer('sent_candidate').notNull().default(0),
  sentSource: integer('sent_source').notNull().default(0),
  neverSendLeftOut: integer('never_send_left_out').notNull().default(0),
  searchWords: jsonb('search_words').$type<string[]>().notNull().default([]),
  answerAiAllowed: boolean('answer_ai_allowed').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  answeredAt: timestamp('answered_at', { withTimezone: true }),
}, table => [
  uniqueIndex('chat_turn_no_unique').on(table.chatId, table.turnNo),
  // ADR-0020 §6: one turn in flight per chat.
  uniqueIndex('chat_turn_waiting_unique').on(table.chatId).where(sql`${table.state} = 'waiting'`),
  index('chat_turn_workspace_idx').on(table.workspaceId),
  index('chat_turn_message_revision_idx').on(table.messageRevisionId),
  index('chat_turn_answer_revision_idx').on(table.answerRevisionId),
  // ADR-0020 §1 (default, owner to confirm): at most 50 turns; "Continue in a new chat" after that.
  check('chat_turn_no_check', sql`${table.turnNo} BETWEEN 1 AND 50`),
  check('chat_turn_message_span_check', sql`${table.messageStartChar} >= 0 AND ${table.messageEndChar} > ${table.messageStartChar}`),
  check('chat_turn_state_check', sql`${table.state} IN ('unsent', 'waiting', 'answered', 'answered_without_ai', 'failed')`),
  check('chat_turn_failure_check', sql`(${table.state} = 'failed') = (${table.failureCode} IS NOT NULL)`),
  check('chat_turn_waiting_check', sql`${table.state} <> 'waiting' OR ${table.jobId} IS NOT NULL`),
  // An answer from a provider was sent under a preview; an answer without AI sent nothing.
  check('chat_turn_answered_check', sql`${table.state} <> 'answered' OR ${table.previewId} IS NOT NULL`),
  check('chat_turn_answer_check', sql`(${table.state} IN ('answered', 'answered_without_ai')) = (${table.answerRevisionId} IS NOT NULL)`),
  check('chat_turn_answer_by_check', sql`(${table.answerRevisionId} IS NULL) = (${table.answeredByActorId} IS NULL)`),
  check('chat_turn_answer_at_check', sql`(${table.answerRevisionId} IS NULL) = (${table.answeredAt} IS NULL)`),
  check('chat_turn_answer_span_check', sql`(${table.answerStartChar} IS NULL) = (${table.answerEndChar} IS NULL) AND (${table.answerStartChar} IS NULL OR (${table.answerRevisionId} IS NOT NULL AND ${table.answerStartChar} >= 0 AND ${table.answerEndChar} > ${table.answerStartChar}))`),
  check('chat_turn_poii_span_check', sql`(${table.poiiStartChar} IS NULL) = (${table.poiiEndChar} IS NULL) AND (${table.poiiStartChar} IS NULL OR (${table.answerRevisionId} IS NOT NULL AND ${table.poiiStartChar} >= 0 AND ${table.poiiEndChar} > ${table.poiiStartChar}))`),
  check('chat_turn_coverage_check', sql`${table.coverage} IN ('answered', 'partly', 'not_covered')`),
  // A provider's answer always has a coverage; POII's own answer may; a turn without an answer has none.
  check('chat_turn_coverage_state_check', sql`(${table.state} <> 'answered' OR ${table.coverage} IS NOT NULL) AND (${table.coverage} IS NULL OR ${table.state} IN ('answered', 'answered_without_ai'))`),
  check('chat_turn_counts_check', sql`${table.statementsKept} >= 0 AND ${table.statementsRemoved} >= 0 AND ${table.citationsKept} >= 0 AND ${table.citationsRemoved} >= 0 AND ${table.foundConfirmed} >= 0 AND ${table.foundReplaced} >= 0 AND ${table.foundCandidate} >= 0 AND ${table.foundSource} >= 0 AND ${table.sentConfirmed} >= 0 AND ${table.sentReplaced} >= 0 AND ${table.sentCandidate} >= 0 AND ${table.sentSource} >= 0 AND ${table.neverSendLeftOut} >= 0`),
  check('chat_turn_search_words_check', sql`jsonb_typeof(${table.searchWords}) = 'array'`),
]);

export type ChatTurnRow = typeof chatTurn.$inferSelect;

/**
 * ADR-0020 §3 and §10: one new item of a turn's request, per preview (a turn previewed again gets its own rows): its key,
 * label and kind, and either the record at the version sent or the passage's source, revision and characters, with the
 * SHA-256 of the item's text as sent. The items of earlier turns are those of their own previews; with the immutable
 * revisions and record versions they rebuild the whole request ("What was sent"). A passage is always labelled `source`
 * ("From a source, not a record"); a record `confirmed`, `replaced` or `candidate`. The indexes on `record_id` and
 * `source_id` find the answers to recompute when a flag changes (§8).
 */
export const chatMaterial = pgTable('chat_material', {
  id: uuid('id').primaryKey(),
  chatTurnId: uuid('chat_turn_id').notNull().references(() => chatTurn.id, { onDelete: 'cascade' }),
  /** The preview whose request carried it. No foreign key, like the ledger. */
  previewId: uuid('preview_id').notNull(),
  itemKey: text('item_key').notNull(),
  itemKind: text('item_kind').notNull(),
  label: text('label').notNull(),
  recordId: uuid('record_id'),
  recordVersionNo: integer('record_version_no'),
  sourceId: uuid('source_id'),
  revisionId: uuid('revision_id'),
  startChar: integer('start_char'),
  endChar: integer('end_char'),
  textSha256: text('text_sha256').notNull(),
}, table => [
  uniqueIndex('chat_material_preview_key_unique').on(table.previewId, table.itemKey),
  index('chat_material_turn_idx').on(table.chatTurnId),
  index('chat_material_record_idx').on(table.recordId),
  index('chat_material_source_idx').on(table.sourceId),
  check('chat_material_item_key_check', sql`${table.itemKey} ~ ${sql.raw(`'${ITEM_KEY}'`)}`),
  check('chat_material_item_kind_check', sql`${table.itemKind} IN ('record', 'passage')`),
  check('chat_material_label_check', sql`${table.label} IN ('confirmed', 'replaced', 'candidate', 'source')`),
  check('chat_material_label_kind_check', sql`(${table.itemKind} = 'passage') = (${table.label} = 'source')`),
  check('chat_material_record_check', sql`${table.itemKind} <> 'record' OR (${table.recordId} IS NOT NULL AND ${table.recordVersionNo} IS NOT NULL AND ${table.recordVersionNo} >= 1 AND ${table.sourceId} IS NULL AND ${table.revisionId} IS NULL AND ${table.startChar} IS NULL AND ${table.endChar} IS NULL)`),
  check('chat_material_passage_check', sql`${table.itemKind} <> 'passage' OR (${table.sourceId} IS NOT NULL AND ${table.revisionId} IS NOT NULL AND ${table.startChar} IS NOT NULL AND ${table.endChar} IS NOT NULL AND ${table.startChar} >= 0 AND ${table.endChar} > ${table.startChar} AND ${table.recordId} IS NULL AND ${table.recordVersionNo} IS NULL)`),
  check('chat_material_text_sha256_check', sql`${table.textSha256} ~ ${sql.raw(`'${SHA256_HEX}'`)}`),
]);

export type ChatMaterialRow = typeof chatMaterial.$inferSelect;

/**
 * ADR-0020 §4 and §10: one checked citation of a kept statement (at most 20 statements of 5 citations each): the item
 * key, the place it resolved to (a passage: source, revision and characters; a record: its id and the version sent),
 * the item's label, and the SHA-256 of the quote. No quote text: the place and the stored text give it back.
 * `citation_no` orders the citations of one statement.
 */
export const chatCitation = pgTable('chat_citation', {
  id: uuid('id').primaryKey(),
  chatTurnId: uuid('chat_turn_id').notNull().references(() => chatTurn.id, { onDelete: 'cascade' }),
  statementNo: integer('statement_no').notNull(),
  citationNo: integer('citation_no').notNull(),
  itemKey: text('item_key').notNull(),
  label: text('label').notNull(),
  recordId: uuid('record_id'),
  recordVersionNo: integer('record_version_no'),
  sourceId: uuid('source_id'),
  revisionId: uuid('revision_id'),
  startChar: integer('start_char'),
  endChar: integer('end_char'),
  quoteSha256: text('quote_sha256').notNull(),
}, table => [
  uniqueIndex('chat_citation_unique').on(table.chatTurnId, table.statementNo, table.citationNo),
  check('chat_citation_statement_no_check', sql`${table.statementNo} BETWEEN 1 AND 20`),
  check('chat_citation_no_check', sql`${table.citationNo} BETWEEN 1 AND 5`),
  check('chat_citation_item_key_check', sql`${table.itemKey} ~ ${sql.raw(`'${ITEM_KEY}'`)}`),
  check('chat_citation_label_check', sql`${table.label} IN ('confirmed', 'replaced', 'candidate', 'source')`),
  check('chat_citation_record_check', sql`${table.label} = 'source' OR (${table.recordId} IS NOT NULL AND ${table.recordVersionNo} IS NOT NULL AND ${table.recordVersionNo} >= 1 AND ${table.sourceId} IS NULL AND ${table.revisionId} IS NULL AND ${table.startChar} IS NULL AND ${table.endChar} IS NULL)`),
  check('chat_citation_passage_check', sql`${table.label} <> 'source' OR (${table.sourceId} IS NOT NULL AND ${table.revisionId} IS NOT NULL AND ${table.startChar} IS NOT NULL AND ${table.endChar} IS NOT NULL AND ${table.startChar} >= 0 AND ${table.endChar} > ${table.startChar} AND ${table.recordId} IS NULL AND ${table.recordVersionNo} IS NULL)`),
  check('chat_citation_quote_sha256_check', sql`${table.quoteSha256} ~ ${sql.raw(`'${SHA256_HEX}'`)}`),
]);

export type ChatCitationRow = typeof chatCitation.$inferSelect;

/**
 * ADR-0020 §5 and §10: a candidate the AI drafted in an answer (at most 5), citing a passage item whose quote was
 * checked: its kind, title and body, the item key and the passage's place. Its text is AI output: shown only in its chat
 * and withheld with its answer. Nothing is saved as a record until a person presses "Propose as candidate"; then
 * `record_id` (the candidate, no foreign key: the proposal stays as history if it is deleted), `proposed_by_actor_id` and
 * `proposed_at` are set together. Never an approval: the candidate is confirmed, like any other, elsewhere.
 */
export const chatProposal = pgTable('chat_proposal', {
  id: uuid('id').primaryKey(),
  chatTurnId: uuid('chat_turn_id').notNull().references(() => chatTurn.id, { onDelete: 'cascade' }),
  proposalNo: integer('proposal_no').notNull(),
  /** A record kind; text with a check rather than the `record_kind` type, which this module cannot read while it loads. */
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull().default(''),
  itemKey: text('item_key').notNull(),
  sourceId: uuid('source_id').notNull(),
  revisionId: uuid('revision_id').notNull(),
  startChar: integer('start_char').notNull(),
  endChar: integer('end_char').notNull(),
  recordId: uuid('record_id'),
  proposedByActorId: uuid('proposed_by_actor_id').references(() => actor.id),
  proposedAt: timestamp('proposed_at', { withTimezone: true }),
}, table => [
  uniqueIndex('chat_proposal_unique').on(table.chatTurnId, table.proposalNo),
  check('chat_proposal_no_check', sql`${table.proposalNo} BETWEEN 1 AND 5`),
  check('chat_proposal_kind_check', sql`${table.kind} IN ('fact', 'requirement', 'decision', 'question')`),
  check('chat_proposal_title_check', sql`char_length(${table.title}) > 0`),
  check('chat_proposal_item_key_check', sql`${table.itemKey} ~ ${sql.raw(`'${ITEM_KEY}'`)}`),
  check('chat_proposal_span_check', sql`${table.startChar} >= 0 AND ${table.endChar} > ${table.startChar}`),
  check('chat_proposal_proposed_check', sql`(${table.recordId} IS NULL) = (${table.proposedAt} IS NULL) AND (${table.recordId} IS NULL) = (${table.proposedByActorId} IS NULL)`),
]);

export type ChatProposalRow = typeof chatProposal.$inferSelect;
