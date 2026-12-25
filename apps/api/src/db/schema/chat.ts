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
//
// ADR-0024 Ask POII "Work with a model" (§12, data model on paper; migration 0029_work_with_a_model.sql, renumbered when
// it is rebased): a chat has a mode, `records` ("From my records", everything above, unchanged) or `model` ("Work with a
// model"), fixed when it starts. The second mode adds eight tables below: the versions of the scope the person allows
// (`chat_scope`, `chat_scope_item`), the keys POII issued in the chat (`chat_key`), attachments (`chat_attachment`), the
// versions of "Your own instructions" (`chat_instruction`), one row per provider call of a turn (`chat_round`), the
// model's reply items as received (`chat_round_reply`, operational, never in a backup) and one row per read request,
// served or refused (`chat_read`). Expand only: new nullable columns, columns with defaults, and wider checks on
// `chat`, `chat_turn`, `chat_material` and `chat_citation`. Like the ADR-0020 tables, the ids of what a chat read, named
// or attached carry no foreign key: they outlive what they name, so the chat can say "no longer available" and "What was
// sent" can answer `not_held`. Everything goes with the chat's source.
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { actor, source, sourceRevision, workspace } from './index.js';

/** An item key as POII writes it between item markers (`<<<POII-ITEM M3 …>>>`): a capital letter and a number. */
const ITEM_KEY = '^[A-Z][1-9][0-9]{0,3}$';
const SHA256_HEX = '^[0-9a-f]{64}$';
/** ADR-0024 §2: a key POII issues in a chat of the second mode: `F4` a file, `G2` a folder or project, `C1` an earlier chat. */
const CHAT_KEY = '^[FGC][1-9][0-9]{0,3}$';
/** ADR-0024 §2: the key of one read, so an answer can cite it (`<<<POII-READ R3 …>>>`). */
const READ_KEY = '^R[1-9][0-9]{0,3}$';
/** ADR-0020 §4 and ADR-0024 §7: the labels of a citation that places a passage (of a source, or of an earlier chat). */
const PASSAGE_LABELS = sql.raw(`('source', 'earlier_answer', 'earlier_message')`);

/**
 * ADR-0020 §1 and §10: one Ask POII chat. Its key is the id of its source (kind `chat`), which holds its text: a header,
 * then each message and answer appended as revisions. Title, never-send flag (as kept, §8), archiving and filing are the
 * source's. `scope_source_id` is set null when that source is deleted: the chat stays readable and cannot send
 * (`409 chat_scope_gone`). `provider` and `tier` are null for a chat started without AI (answered without AI, §2); they
 * are set together. `ai_allowed_requested` is the person's own never-send flag (§8): `source.ai_allowed` of a chat is kept
 * from it and from every answer's flag.
 *
 * ADR-0024 §1: `mode`, `records` for every chat started before it and by default; `model` for "Work with a model". It
 * never changes inside a chat (default, owner to confirm): the API refuses (`409 chat_mode_fixed`). A chat of the second
 * mode keeps `scope_kind` `workspace` with no source (builder's resolution): what the model may ask to read is the
 * chat's newest `chat_scope` version, never these two columns. `turn_limit_micro_usd` (§4) is the most one turn of a
 * second-mode chat may cost, reserved whole before its first call; set for every such chat, null in the first mode.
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
  mode: text('mode').notNull().default('records'),
  turnLimitMicroUsd: bigint('turn_limit_micro_usd', { mode: 'number' }),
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
  check('chat_mode_check', sql`${table.mode} IN ('records', 'model')`),
  // ADR-0024 §3: the second mode's scope is its `chat_scope` versions; the first mode's two columns stay unused.
  check('chat_mode_scope_check', sql`${table.mode} = 'records' OR (${table.scopeKind} = 'workspace' AND ${table.scopeSourceId} IS NULL)`),
  // ADR-0024 §4: every chat of the second mode has a turn limit, above nothing; the first mode has none.
  check('chat_turn_limit_check', sql`(${table.mode} = 'model') = (${table.turnLimitMicroUsd} IS NOT NULL) AND (${table.turnLimitMicroUsd} IS NULL OR ${table.turnLimitMicroUsd} > 0)`),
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
 *
 * ADR-0024 (the second mode): `instruction_id`, the version of "Your own instructions" the turn's message carries (§10;
 * null when none is set). `history_plain_to`: the earlier turns 1 to this one were sent in their plain form (§11; null
 * when every earlier turn went as sent). Two more states: `to_check`, waiting for the person to check the next round
 * under "Ask every time" (§3), and `stopped`, ended at a limit without an answer (§4), with the limit as its code
 * (`work_round_limit`, `work_turn_limit`); its reads stay in the history. A turn waiting or to check is in flight: one per
 * chat. `statements_model`: of the kept statements, those whose basis is the model (§9), never more than are kept; 0 in
 * the first mode, where every kept statement is cited.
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
  // No action on delete: the versions go with the chat, like the turn.
  instructionId: uuid('instruction_id').references(() => chatInstruction.id),
  historyPlainTo: integer('history_plain_to'),
  statementsModel: integer('statements_model').notNull().default(0),
}, table => [
  uniqueIndex('chat_turn_no_unique').on(table.chatId, table.turnNo),
  // ADR-0020 §6: one turn in flight per chat.
  uniqueIndex('chat_turn_waiting_unique').on(table.chatId).where(sql`${table.state} = 'waiting'`),
  // ADR-0024 §3: a turn waiting for the person's check between two rounds is in flight too.
  uniqueIndex('chat_turn_in_flight_unique').on(table.chatId).where(sql`${table.state} IN ('waiting', 'to_check')`),
  index('chat_turn_workspace_idx').on(table.workspaceId),
  index('chat_turn_message_revision_idx').on(table.messageRevisionId),
  index('chat_turn_answer_revision_idx').on(table.answerRevisionId),
  index('chat_turn_instruction_idx').on(table.instructionId),
  // ADR-0020 §1 (default, owner to confirm): at most 50 turns; "Continue in a new chat" after that.
  check('chat_turn_no_check', sql`${table.turnNo} BETWEEN 1 AND 50`),
  check('chat_turn_message_span_check', sql`${table.messageStartChar} >= 0 AND ${table.messageEndChar} > ${table.messageStartChar}`),
  check('chat_turn_state_check', sql`${table.state} IN ('unsent', 'waiting', 'answered', 'answered_without_ai', 'failed', 'to_check', 'stopped')`),
  check('chat_turn_failure_check', sql`(${table.state} IN ('failed', 'stopped')) = (${table.failureCode} IS NOT NULL)`),
  // ADR-0024 §4: a turn stops at the round limit or at its own limit in money, and only after it was sent.
  check('chat_turn_stopped_check', sql`${table.state} <> 'stopped' OR ${table.failureCode} IN ('work_round_limit', 'work_turn_limit')`),
  check('chat_turn_work_preview_check', sql`${table.state} NOT IN ('to_check', 'stopped') OR ${table.previewId} IS NOT NULL`),
  check('chat_turn_history_plain_check', sql`${table.historyPlainTo} IS NULL OR (${table.historyPlainTo} >= 1 AND ${table.historyPlainTo} < ${table.turnNo})`),
  check('chat_turn_statements_model_check', sql`${table.statementsModel} >= 0 AND ${table.statementsModel} <= ${table.statementsKept}`),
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
 *
 * ADR-0024 §5 and §12: in a turn of the second mode a read's items are rows too, naming their read (`chat_read_id`) and
 * carrying the read's id as `preview_id`, so keys are unique per read: the items a `poii_search` returned (records and
 * passages, keyed `M…` as in the first mode), and the sources whose title, kind, length and date a `poii_list` page sent
 * (`listed`, keyed by the chat's own key `F…` or `C…`, with the source and nothing else). So one index still finds every
 * answer a source or a record touched.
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
  chatReadId: uuid('chat_read_id').references(() => chatRead.id, { onDelete: 'cascade' }),
}, table => [
  uniqueIndex('chat_material_preview_key_unique').on(table.previewId, table.itemKey),
  index('chat_material_turn_idx').on(table.chatTurnId),
  index('chat_material_record_idx').on(table.recordId),
  index('chat_material_source_idx').on(table.sourceId),
  index('chat_material_read_idx').on(table.chatReadId),
  check('chat_material_item_key_check', sql`${table.itemKey} ~ ${sql.raw(`'${ITEM_KEY}'`)}`),
  check('chat_material_item_kind_check', sql`${table.itemKind} IN ('record', 'passage', 'listed')`),
  check('chat_material_label_check', sql`${table.label} IN ('confirmed', 'replaced', 'candidate', 'source')`),
  check('chat_material_label_kind_check', sql`(${table.itemKind} IN ('passage', 'listed')) = (${table.label} = 'source')`),
  check('chat_material_listed_check', sql`${table.itemKind} <> 'listed' OR (${table.sourceId} IS NOT NULL AND ${table.chatReadId} IS NOT NULL AND ${table.itemKey} ~ ${sql.raw(`'${CHAT_KEY}'`)} AND ${table.revisionId} IS NULL AND ${table.startChar} IS NULL AND ${table.endChar} IS NULL AND ${table.recordId} IS NULL AND ${table.recordVersionNo} IS NULL)`),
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
 *
 * ADR-0024 §7 and §9: two more labels, for a quote from an earlier chat the model read, placed by the block it lies in:
 * `earlier_answer` (an answer, not a record) and `earlier_message` (the person wrote it in an earlier chat); both are a
 * passage of that chat's source. An answer of the second mode holds up to 40 statements (default, owner to confirm); the
 * first mode still keeps at most 20. A statement whose basis is the model has no citation, so it has no row here.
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
  check('chat_citation_statement_no_check', sql`${table.statementNo} BETWEEN 1 AND 40`),
  check('chat_citation_no_check', sql`${table.citationNo} BETWEEN 1 AND 5`),
  check('chat_citation_item_key_check', sql`${table.itemKey} ~ ${sql.raw(`'${ITEM_KEY}'`)}`),
  check('chat_citation_label_check', sql`${table.label} IN ('confirmed', 'replaced', 'candidate', 'source', 'earlier_answer', 'earlier_message')`),
  check('chat_citation_record_check', sql`${table.label} IN ${PASSAGE_LABELS} OR (${table.recordId} IS NOT NULL AND ${table.recordVersionNo} IS NOT NULL AND ${table.recordVersionNo} >= 1 AND ${table.sourceId} IS NULL AND ${table.revisionId} IS NULL AND ${table.startChar} IS NULL AND ${table.endChar} IS NULL)`),
  check('chat_citation_passage_check', sql`${table.label} NOT IN ${PASSAGE_LABELS} OR (${table.sourceId} IS NOT NULL AND ${table.revisionId} IS NOT NULL AND ${table.startChar} IS NOT NULL AND ${table.endChar} IS NOT NULL AND ${table.startChar} >= 0 AND ${table.endChar} > ${table.startChar} AND ${table.recordId} IS NULL AND ${table.recordVersionNo} IS NULL)`),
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

// ----- ADR-0024 Ask POII "Work with a model" (§12) ------------------------------------------------------------------

/**
 * ADR-0024 §3: one version of what the model may ask POII to read in a chat of the second mode. Append-only: a change is
 * a new version, and the newest is in force; a consent names the version it covered (`ai_consent.scope_version_no`).
 * Files and folders: `named` (only what the person attaches or names, up to 20 files; the default for a new chat, owner
 * to confirm), `folder` or `project` (one, and everything in it, read as it is at each read; default, owner to confirm)
 * or `workspace` (everything, minus never-send). Earlier chats: `none` (the default), `named` (up to 10) or `mine` (all the
 * chats the person started; never another person's). Attachments made in the chat are always in its scope, without a
 * row here. `scope_sha256` is the SHA-256 of the version's canonical form (the two kinds and the sorted items), which the
 * consent and the preview's envelope name. Ids and hashes, never titles.
 */
export const chatScope = pgTable('chat_scope', {
  id: uuid('id').primaryKey(),
  chatId: uuid('chat_id').notNull().references(() => chat.sourceId, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  versionNo: integer('version_no').notNull(),
  filesKind: text('files_kind').notNull(),
  chatsKind: text('chats_kind').notNull(),
  scopeSha256: text('scope_sha256').notNull(),
  /** The person who set it: only the person who started the chat changes its scope. */
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex('chat_scope_version_unique').on(table.chatId, table.versionNo),
  index('chat_scope_version_workspace_idx').on(table.workspaceId),
  check('chat_scope_version_no_check', sql`${table.versionNo} >= 1`),
  check('chat_scope_files_kind_check', sql`${table.filesKind} IN ('named', 'folder', 'project', 'workspace')`),
  check('chat_scope_chats_kind_check', sql`${table.chatsKind} IN ('none', 'named', 'mine')`),
  check('chat_scope_sha256_check', sql`${table.scopeSha256} ~ ${sql.raw(`'${SHA256_HEX}'`)}`),
]);

export type ChatScopeRow = typeof chatScope.$inferSelect;

/**
 * ADR-0024 §3: the things one scope version names: a source (a file named), the folder or project of a `folder` or
 * `project` scope, or a chat named. `target_id` carries no foreign key: a version is history, and a read checks that what
 * it names still exists and is still allowed (§2, check 3).
 */
export const chatScopeItem = pgTable('chat_scope_item', {
  id: uuid('id').primaryKey(),
  chatScopeId: uuid('chat_scope_id').notNull().references(() => chatScope.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  targetId: uuid('target_id').notNull(),
}, table => [
  uniqueIndex('chat_scope_item_unique').on(table.chatScopeId, table.kind, table.targetId),
  index('chat_scope_item_target_idx').on(table.targetId),
  check('chat_scope_item_kind_check', sql`${table.kind} IN ('source', 'folder', 'project', 'chat')`),
]);

export type ChatScopeItemRow = typeof chatScopeItem.$inferSelect;

/**
 * ADR-0024 §2: a key POII issued in a chat: `F…` for a file (a source that is not a chat), `G…` for a folder or project,
 * `C…` for an earlier chat. Issued when POII first lists, finds or attaches the thing, kept for the life of the chat, and
 * the only way the model can name anything: a key never issued in the chat is refused. One key per thing and chat.
 */
export const chatKey = pgTable('chat_key', {
  id: uuid('id').primaryKey(),
  chatId: uuid('chat_id').notNull().references(() => chat.sourceId, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  key: text('key').notNull(),
  kind: text('kind').notNull(),
  targetId: uuid('target_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex('chat_key_unique').on(table.chatId, table.key),
  uniqueIndex('chat_key_target_unique').on(table.chatId, table.kind, table.targetId),
  index('chat_key_workspace_idx').on(table.workspaceId),
  index('chat_key_target_idx').on(table.targetId),
  check('chat_key_kind_check', sql`${table.kind} IN ('file', 'folder', 'project', 'chat')`),
  check('chat_key_format_check', sql`${table.key} ~ ${sql.raw(`'${CHAT_KEY}'`)}`),
  check('chat_key_prefix_check', sql`(${table.kind} = 'file') = (left(${table.key}, 1) = 'F') AND (${table.kind} IN ('folder', 'project')) = (left(${table.key}, 1) = 'G') AND (${table.kind} = 'chat') = (left(${table.key}, 1) = 'C')`),
]);

export type ChatKeyRow = typeof chatKey.$inferSelect;

/**
 * ADR-0024 §6: a source attached in a chat, with the message of the turn it was attached to, by the person who attached
 * it. The source is an ordinary upload (default, owner to confirm), recognised by its content; this row only links it
 * to the chat and the turn, and goes with the chat. The source and revision ids carry no foreign key: deleting the chat
 * does not delete the source, and deleting the source leaves this row, so the chat can say "no longer available".
 */
export const chatAttachment = pgTable('chat_attachment', {
  id: uuid('id').primaryKey(),
  chatId: uuid('chat_id').notNull().references(() => chat.sourceId, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  chatTurnId: uuid('chat_turn_id').notNull().references(() => chatTurn.id, { onDelete: 'cascade' }),
  sourceId: uuid('source_id').notNull(),
  /** The revision attached: what the turn's first request sends from its beginning. */
  revisionId: uuid('revision_id').notNull(),
  attachedByActorId: uuid('attached_by_actor_id').notNull().references(() => actor.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex('chat_attachment_turn_source_unique').on(table.chatTurnId, table.sourceId),
  index('chat_attachment_chat_idx').on(table.chatId),
  index('chat_attachment_workspace_idx').on(table.workspaceId),
  index('chat_attachment_source_idx').on(table.sourceId),
]);

export type ChatAttachmentRow = typeof chatAttachment.$inferSelect;

/**
 * ADR-0024 §10: the versions of "Your own instructions" of a chat: the text (at most 2,000 characters; empty when the
 * person cleared them), its SHA-256, who wrote it and when. Append-only: each change is a new version, and a turn names
 * the version its message carried (`chat_turn.instruction_id`). Only the person who started the chat writes them; they
 * are the person's words and change no scope, model, limit or right.
 */
export const chatInstruction = pgTable('chat_instruction', {
  id: uuid('id').primaryKey(),
  chatId: uuid('chat_id').notNull().references(() => chat.sourceId, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  versionNo: integer('version_no').notNull(),
  text: text('text').notNull(),
  textSha256: text('text_sha256').notNull(),
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex('chat_instruction_version_unique').on(table.chatId, table.versionNo),
  index('chat_instruction_workspace_idx').on(table.workspaceId),
  check('chat_instruction_version_no_check', sql`${table.versionNo} >= 1`),
  check('chat_instruction_text_check', sql`char_length(${table.text}) <= 2000`),
  check('chat_instruction_text_sha256_check', sql`${table.textSha256} ~ ${sql.raw(`'${SHA256_HEX}'`)}`),
]);

export type ChatInstructionRow = typeof chatInstruction.$inferSelect;

/**
 * ADR-0024 §4 and §11: one provider call of a turn of the second mode (a round): its number, the SHA-256 of the request
 * (stored before it is sent; the bytes sent are the bytes hashed), the round's own upper bound (checked against the
 * turn's limit before it is sent), and once it has ended why (`reads`, `answer`, `limit` or `failed`), the SHA-256 of the
 * reply as received, and the ledger's figures for it: tokens in, read from and written to the cache, tokens out, the cost
 * and its basis. The turn's ledger row (`ai_usage`) is settled at the sum of its rounds.
 */
export const chatRound = pgTable('chat_round', {
  id: uuid('id').primaryKey(),
  chatTurnId: uuid('chat_turn_id').notNull().references(() => chatTurn.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  roundNo: integer('round_no').notNull(),
  requestSha256: text('request_sha256').notNull(),
  boundMicroUsd: bigint('bound_micro_usd', { mode: 'number' }).notNull(),
  endedAs: text('ended_as'),
  replySha256: text('reply_sha256'),
  inputTokens: integer('input_tokens'),
  cacheReadTokens: integer('cache_read_tokens'),
  cacheWriteTokens: integer('cache_write_tokens'),
  outputTokens: integer('output_tokens'),
  costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }),
  costBasis: text('cost_basis'),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
}, table => [
  uniqueIndex('chat_round_unique').on(table.chatTurnId, table.roundNo),
  index('chat_round_workspace_idx').on(table.workspaceId),
  // ADR-0024 §2 (default, owner to confirm): 5 rounds a turn (POII_AI_WORK_MAX_ROUNDS); the check leaves room for the setting.
  check('chat_round_no_check', sql`${table.roundNo} BETWEEN 1 AND 20`),
  check('chat_round_request_sha256_check', sql`${table.requestSha256} ~ ${sql.raw(`'${SHA256_HEX}'`)}`),
  check('chat_round_reply_sha256_check', sql`${table.replySha256} ~ ${sql.raw(`'${SHA256_HEX}'`)}`),
  check('chat_round_bound_check', sql`${table.boundMicroUsd} >= 0`),
  check('chat_round_ended_as_check', sql`${table.endedAs} IN ('reads', 'answer', 'limit', 'failed')`),
  check('chat_round_ended_check', sql`(${table.endedAs} IS NULL) = (${table.endedAt} IS NULL)`),
  // A round that asked for reads or answered has a reply; a failed call may have none.
  check('chat_round_reply_check', sql`${table.endedAs} NOT IN ('reads', 'answer') OR ${table.replySha256} IS NOT NULL`),
  check('chat_round_cost_basis_check', sql`${table.costBasis} IN ('reported', 'estimate', 'not_billed')`),
  check('chat_round_cost_check', sql`(${table.costMicroUsd} IS NULL) = (${table.costBasis} IS NULL) AND (${table.costMicroUsd} IS NULL OR ${table.costMicroUsd} >= 0)`),
  check('chat_round_tokens_check', sql`COALESCE(${table.inputTokens}, 0) >= 0 AND COALESCE(${table.cacheReadTokens}, 0) >= 0 AND COALESCE(${table.cacheWriteTokens}, 0) >= 0 AND COALESCE(${table.outputTokens}, 0) >= 0`),
]);

export type ChatRoundRow = typeof chatRound.$inferSelect;

/**
 * ADR-0024 §11: the model's reply items of a round, as received, opaque: reasoning items with their signatures and the
 * read requests, which the next round must send back unchanged. Kept as the exact text received (never re-encoded), so
 * the next request is built from the same bytes. POII never shows, searches or reads them. Operational: never in a
 * backup (a restored chat sends its history plain); deleted with the chat, and dropped when anything an earlier turn
 * held becomes never send to AI (§5).
 */
export const chatRoundReply = pgTable('chat_round_reply', {
  chatRoundId: uuid('chat_round_id').primaryKey().references(() => chatRound.id, { onDelete: 'cascade' }),
  itemsText: text('items_text').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type ChatRoundReplyRow = typeof chatRoundReply.$inferSelect;

/**
 * ADR-0024 §2, §5 and §11: one read request of a turn, served or refused, in the order asked. `round_no` is the round whose
 * reply asked for it (0 for an attachment, which the person made with the message and the first request carries);
 * `order_no` its place in that reply; `call_id` the provider's id for the request (none for an attachment). `kind` is the
 * read asked for (null when the request named none of the four, then refused as `not_understood`), and `arguments` the
 * arguments as asked. The outcome: `whole`, `part` (which characters), or `refused` with its reason; null while the
 * person has not yet chosen under "Ask every time". A served read of a file or a chat, and an attachment, has a key
 * (`R…`, unique in the chat) that an answer can cite. For a file: the source, the revision and the characters sent, of
 * how many; for an earlier chat: that chat and the turns sent; for a list page: its text as sent (titles have no versions,
 * so it is stored, ADR-0024 §11); for every served read: the characters sent and the SHA-256 of the text as sent. The
 * items a search returned and the sources a list named are `chat_material` rows of this read. Indexed by source and by
 * the chat read, so that never-send finds every answer to recompute (§5). Never-send titles are never stored here.
 */
export const chatRead = pgTable('chat_read', {
  id: uuid('id').primaryKey(),
  chatId: uuid('chat_id').notNull().references(() => chat.sourceId, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  chatTurnId: uuid('chat_turn_id').notNull().references(() => chatTurn.id, { onDelete: 'cascade' }),
  roundNo: integer('round_no').notNull(),
  orderNo: integer('order_no').notNull(),
  callId: text('call_id'),
  kind: text('kind'),
  arguments: jsonb('arguments').$type<Record<string, unknown>>().notNull().default({}),
  outcome: text('outcome'),
  reason: text('reason'),
  readKey: text('read_key'),
  sourceId: uuid('source_id'),
  revisionId: uuid('revision_id'),
  startChar: integer('start_char'),
  endChar: integer('end_char'),
  totalChars: integer('total_chars'),
  targetChatId: uuid('target_chat_id'),
  fromTurnNo: integer('from_turn_no'),
  toTurnNo: integer('to_turn_no'),
  charsSent: integer('chars_sent'),
  textSha256: text('text_sha256'),
  listText: text('list_text'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex('chat_read_order_unique').on(table.chatTurnId, table.roundNo, table.orderNo),
  uniqueIndex('chat_read_key_unique').on(table.chatId, table.readKey).where(sql`${table.readKey} IS NOT NULL`),
  index('chat_read_workspace_idx').on(table.workspaceId),
  index('chat_read_source_idx').on(table.sourceId),
  index('chat_read_target_chat_idx').on(table.targetChatId),
  check('chat_read_round_check', sql`${table.roundNo} BETWEEN 0 AND 20 AND ${table.orderNo} >= 1`),
  check('chat_read_kind_check', sql`${table.kind} IN ('attachment', 'list', 'read_file', 'search', 'read_chat')`),
  check('chat_read_kind_known_check', sql`${table.kind} IS NOT NULL OR ${table.reason} = 'not_understood'`),
  // An attachment is the person's, made with the message: no round asked for it and the provider gave it no id.
  check('chat_read_attachment_check', sql`COALESCE(${table.kind} = 'attachment', false) = (${table.roundNo} = 0) AND (${table.roundNo} = 0) = (${table.callId} IS NULL)`),
  check('chat_read_call_id_check', sql`char_length(${table.callId}) BETWEEN 1 AND 200`),
  check('chat_read_arguments_check', sql`jsonb_typeof(${table.arguments}) = 'object'`),
  check('chat_read_outcome_check', sql`${table.outcome} IN ('whole', 'part', 'refused')`),
  check('chat_read_reason_check', sql`${table.reason} IN ('out_of_scope', 'never_send', 'gone', 'no_text', 'limit', 'person_refused', 'not_understood')`),
  check('chat_read_refused_check', sql`COALESCE(${table.outcome} = 'refused', false) = (${table.reason} IS NOT NULL)`),
  check('chat_read_sent_check', sql`COALESCE(${table.outcome} IN ('whole', 'part'), false) = (${table.textSha256} IS NOT NULL) AND (${table.textSha256} IS NULL) = (${table.charsSent} IS NULL) AND (${table.charsSent} IS NULL OR ${table.charsSent} >= 0)`),
  check('chat_read_text_sha256_check', sql`${table.textSha256} ~ ${sql.raw(`'${SHA256_HEX}'`)}`),
  check('chat_read_key_check', sql`${table.readKey} IS NULL OR (${table.readKey} ~ ${sql.raw(`'${READ_KEY}'`)} AND ${table.kind} IN ('attachment', 'read_file', 'read_chat') AND ${table.outcome} IN ('whole', 'part'))`),
  // A file: the source and its revision, and the characters sent of how many; only a file read or an attachment names them.
  check('chat_read_file_check', sql`(${table.sourceId} IS NULL OR ${table.kind} IN ('attachment', 'read_file')) AND (${table.revisionId} IS NULL OR ${table.sourceId} IS NOT NULL) AND (${table.startChar} IS NULL) = (${table.endChar} IS NULL) AND (${table.startChar} IS NULL OR (${table.revisionId} IS NOT NULL AND ${table.totalChars} IS NOT NULL AND ${table.startChar} >= 0 AND ${table.endChar} > ${table.startChar} AND ${table.endChar} <= ${table.totalChars}))`),
  check('chat_read_file_served_check', sql`NOT COALESCE(${table.kind} IN ('attachment', 'read_file') AND ${table.outcome} IN ('whole', 'part'), false) OR ${table.startChar} IS NOT NULL`),
  // An earlier chat: the chat and the turns sent; only a chat read names them.
  check('chat_read_chat_check', sql`(${table.targetChatId} IS NULL OR ${table.kind} = 'read_chat') AND (${table.fromTurnNo} IS NULL) = (${table.toTurnNo} IS NULL) AND (${table.fromTurnNo} IS NULL OR (${table.targetChatId} IS NOT NULL AND ${table.fromTurnNo} BETWEEN 1 AND 50 AND ${table.toTurnNo} BETWEEN ${table.fromTurnNo} AND 50))`),
  check('chat_read_chat_served_check', sql`NOT COALESCE(${table.kind} = 'read_chat' AND ${table.outcome} IN ('whole', 'part'), false) OR ${table.fromTurnNo} IS NOT NULL`),
  // A list page: its text as sent, only for a list that was served, and always for one.
  check('chat_read_list_text_check', sql`COALESCE(${table.kind} = 'list' AND ${table.outcome} IN ('whole', 'part'), false) = (${table.listText} IS NOT NULL)`),
]);

export type ChatReadRow = typeof chatRead.$inferSelect;
