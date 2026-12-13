// ADR-0026 §11: saving chats from connected tools as they happen (migration 0024_capture.sql; renumbered when it is
// rebased behind the migrations planned before it). Changing this file is a gated change (data model). Expand only.
//
// - capture_connection: one row per tool a person connected (§5): a Claude Code hook with a capture token of its own, or
//   a connector connection (connector_grant) with saving switched on. Access data, like connector_grant: not in a backup
//   (a restore starts without any, and the person connects each tool again), and its foreign keys cascade with the
//   workspace and its actors. A hook connection's token is an owner_token row that names the connection
//   (owner_token.capture_connection_id, schema/identity.ts) and holds the scope `capture` and nothing else.
// - capture_chat: one row per saved chat (§2): one conversation in that tool, kept as one source of kind `import`.
//   Workspace data, in v2 backups (docs/backup-format.md), so a restore can still settle waiting messages and keeps the
//   keys that stop duplicates. `connection_id` therefore has no foreign key: the connection is not carried, and after a
//   restore the id leads nowhere, as an AI preview id does elsewhere. Unique per connection: the tool's chat id and
//   POII's own key for it.
// - capture_message: one row per message (§2, §8), saved when it arrives. Its text is held only while it waits to settle;
//   once it is in a revision of the chat's source the text is cleared (builder's resolution) and its key, role, hash,
//   times and place in the revision stay, so a resent message is still recognised. Unique per chat: its key and its
//   arrival number.
//
// Deleting the source (modules/sources) sets capture_chat.source_id to null. A trigger, hand-written in the migration
// (drizzle-kit does not model triggers), then marks the chat `deleted` and clears the text of every message still
// waiting, in the same statement: nothing of a deleted chat's words stays (§8, test 10). Its keys stay, so later messages
// of that chat are dropped and counted, never brought back.
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { connectorGrant } from './connector.js';
import { actor, source, sourceRevision, workspace } from './index.js';

const at = (name: string) => timestamp(name, { withTimezone: true });
const SHA256_HEX = '^[0-9a-f]{64}$';
/** POII's own key for a saved chat, returned to the tool (`C-4F2A90`): valid only for its connection. */
export const CAPTURE_CHAT_KEY_PATTERN = '^C-[0-9A-Z]{5,12}$';

/**
 * ADR-0026 §5: a connected tool. `tool` and `way` go together: Claude Code by POII's hook (with its own capture token),
 * Claude and ChatGPT through the connector (naming the connector connection). `ai_allowed` is the never-send choice for
 * the connection's new chats (§6; false unless the person chose otherwise when connecting); it can only be tightened
 * later. `saving` false: the capture route answers `403 capture_off` (a connector connection's reads go on). Stopped
 * ("Stop saving", §5) is for good: saving is off, a hook's token is revoked, and connecting again makes a new connection.
 * The assistant actor states the assistant's messages (§7): "Claude Code, through the POII hook" (one per hook
 * connection), or the connector connection's own "<client>, through the connector".
 */
export const captureConnection = pgTable('capture_connection', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  /** The person who connected it (ADR-0016 §1 creator); it works only while they hold manage_connectors. */
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  tool: text('tool').notNull(),
  way: text('way').notNull(),
  /** The connector connection it saves through (way `connector`); null for a hook. */
  connectorGrantId: uuid('connector_grant_id').references(() => connectorGrant.id, { onDelete: 'cascade' }),
  assistantActorId: uuid('assistant_actor_id').notNull().references(() => actor.id, { onDelete: 'cascade' }),
  /** The never-send choice for new chats: false = "Keep chats from this tool away from AI" (the API's default). */
  aiAllowed: boolean('ai_allowed').notNull().default(false),
  saving: boolean('saving').notNull().default(true),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
  stoppedAt: at('stopped_at'),
  stoppedByActorId: uuid('stopped_by_actor_id').references(() => actor.id, { onDelete: 'set null' }),
}, table => [
  index('capture_connection_workspace_idx').on(table.workspaceId, table.createdAt),
  index('capture_connection_creator_idx').on(table.createdByActorId),
  index('capture_connection_assistant_idx').on(table.assistantActorId),
  // At most one connection that has not stopped per connector connection.
  uniqueIndex('capture_connection_grant_active_unique').on(table.connectorGrantId).where(sql`${table.stoppedAt} IS NULL`),
  check('capture_connection_tool_check', sql`${table.tool} IN ('claude_code', 'claude', 'chatgpt')`),
  check('capture_connection_way_check', sql`(${table.way} = 'hook' AND ${table.tool} = 'claude_code' AND ${table.connectorGrantId} IS NULL)
    OR (${table.way} = 'connector' AND ${table.tool} IN ('claude', 'chatgpt') AND ${table.connectorGrantId} IS NOT NULL)`),
  check('capture_connection_stopped_check', sql`${table.stoppedAt} IS NULL OR NOT ${table.saving}`),
]);

export type CaptureConnectionRow = typeof captureConnection.$inferSelect;

/**
 * ADR-0026 §2 and §8: one saved chat. `tool_chat_id` is the tool's own id for the conversation (Claude Code's
 * `session_id`, ChatGPT's conversation id) or, for a tool that has none (Claude), POII's `chat_key`. `fidelity` follows the
 * tool: `exact` for the hook, `retold` for an assistant's save tool. `source_id` is the chat's source (kind `import`),
 * made with the first message; it is null only once that source was deleted (state `deleted`, set by the trigger).
 * `last_message_no` is the last "### Message N" the source's text holds. The counts say what the connection screen shows:
 * messages held and their characters (the chat's limit counts these), prompts that never got an answer, and the messages
 * whose text POII did not keep, by reason (CaptureRefusedReason: `changed`, `too_large`, `deleted`, `alone`, `limit`).
 * `never_send_reason` says why saving made the chat never-send (§6), when it did: the connection's choice, the tool's
 * request, or a message copying a passage of a never-send source; the flag itself is the source's (`source.ai_allowed`).
 * `saves` is what the tool says it sends of this chat (CaptureSaves; the hook's `capture` setting, as its latest request
 * said): both, or the prompts or the answers only. With answers only, an answer is kept without its prompt (§3's rule
 * that drops a lone answer cannot apply); with prompts only, a prompt without an answer is no gap.
 */
export const captureChat = pgTable('capture_chat', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  /** The capture_connection it arrived through. No foreign key: connections are not in backups (see above). */
  connectionId: uuid('connection_id').notNull(),
  tool: text('tool').notNull(),
  fidelity: text('fidelity').notNull(),
  toolChatId: text('tool_chat_id').notNull(),
  chatKey: text('chat_key').notNull(),
  sourceId: uuid('source_id').references(() => source.id, { onDelete: 'set null' }),
  /** The actor that states the assistant's messages (the connection's, kept here so a restored chat still names it). */
  assistantActorId: uuid('assistant_actor_id').notNull().references(() => actor.id),
  /** The actor whose request started it: a hook's capture token, or the connector connection's assistant. */
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
  state: text('state').notNull().default('saving'),
  neverSendReason: text('never_send_reason'),
  saves: text('saves').array().notNull().default(sql`ARRAY['prompts', 'answers']::text[]`),
  messageCount: integer('message_count').notNull().default(0),
  charCount: integer('char_count').notNull().default(0),
  lastMessageNo: integer('last_message_no').notNull().default(0),
  promptsWithoutAnswer: integer('prompts_without_answer').notNull().default(0),
  notSavedChanged: integer('not_saved_changed').notNull().default(0),
  notSavedTooLarge: integer('not_saved_too_large').notNull().default(0),
  notSavedDeleted: integer('not_saved_deleted').notNull().default(0),
  notSavedAlone: integer('not_saved_alone').notNull().default(0),
  notSavedLimit: integer('not_saved_limit').notNull().default(0),
  firstMessageAt: at('first_message_at'),
  lastMessageAt: at('last_message_at'),
  lastSettledRevisionId: uuid('last_settled_revision_id').references(() => sourceRevision.id, { onDelete: 'set null' }),
  lastSettledAt: at('last_settled_at'),
  endedAt: at('ended_at'),
  deletedAt: at('deleted_at'),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
}, table => [
  uniqueIndex('capture_chat_tool_chat_unique').on(table.connectionId, table.toolChatId),
  uniqueIndex('capture_chat_key_unique').on(table.connectionId, table.chatKey),
  uniqueIndex('capture_chat_source_unique').on(table.sourceId),
  index('capture_chat_workspace_idx').on(table.workspaceId, table.createdAt),
  index('capture_chat_assistant_idx').on(table.assistantActorId),
  index('capture_chat_creator_idx').on(table.createdByActorId),
  index('capture_chat_settled_revision_idx').on(table.lastSettledRevisionId),
  check('capture_chat_tool_check', sql`${table.tool} IN ('claude_code', 'claude', 'chatgpt')`),
  check('capture_chat_fidelity_check', sql`(${table.fidelity} = 'exact') = (${table.tool} = 'claude_code') AND ${table.fidelity} IN ('exact', 'retold')`),
  check('capture_chat_state_check', sql`${table.state} IN ('saving', 'ended', 'stopped', 'limit', 'deleted')`),
  check('capture_chat_deleted_check', sql`(${table.state} = 'deleted') = (${table.sourceId} IS NULL)
    AND (${table.state} = 'deleted') = (${table.deletedAt} IS NOT NULL)`),
  check('capture_chat_never_send_reason_check', sql`${table.neverSendReason} IN ('connection', 'tool', 'passage')`),
  check('capture_chat_saves_check', sql`cardinality(${table.saves}) BETWEEN 1 AND 2 AND ${table.saves} <@ ARRAY['prompts', 'answers']::text[]`),
  check('capture_chat_tool_chat_id_check', sql`char_length(${table.toolChatId}) BETWEEN 1 AND 200`),
  check('capture_chat_key_check', sql`${table.chatKey} ~ ${sql.raw(`'${CAPTURE_CHAT_KEY_PATTERN}'`)}`),
  check('capture_chat_counts_check', sql`${table.messageCount} >= 0 AND ${table.charCount} >= 0 AND ${table.lastMessageNo} >= 0
    AND ${table.promptsWithoutAnswer} >= 0 AND ${table.notSavedChanged} >= 0 AND ${table.notSavedTooLarge} >= 0
    AND ${table.notSavedDeleted} >= 0 AND ${table.notSavedAlone} >= 0 AND ${table.notSavedLimit} >= 0`),
]);

export type CaptureChatRow = typeof captureChat.$inferSelect;

/**
 * ADR-0026 §2 and §8: one message of a saved chat. `seq` is its arrival number in the chat; `message_key` the tool's key
 * (the hook's `<prompt_id>/prompt` and `<prompt_id>/answer/<12 hex>`, or a save's position). `role` is `person` or
 * `assistant`. `state`: `waiting` (held, its text kept until the chat settles), `settled` (in a revision: its text is
 * cleared, `message_no`, `revision_id` and the block's characters say where), or `dropped` (never shown: an answer still
 * without its prompt when the chat settled, or a waiting message of a chat whose source was deleted; `dropped_reason`).
 * `text_sha256` and `char_count` are of the text as it arrived, kept for the duplicate checks (§8). An `over_limit`
 * message is held without its text and shown as POII's note of its size (§9). `prompt_key` names the prompt an answer
 * belongs to (by the hook's keys, or by order in a catch-up), for the "answers without their prompt" rule (§3).
 * `catch_up_turn` is the catch-up's own turn (`transcript/<n>`) whose prompt matched this message by role and text (§8):
 * the catch-up message is nothing new, and an answer of that turn, in the same or a later request, pairs with this one.
 * The redaction columns are what the tool's own redaction reported (§3): a count and pattern names, never a value.
 */
export const captureMessage = pgTable('capture_message', {
  id: uuid('id').primaryKey(),
  chatId: uuid('chat_id').notNull().references(() => captureChat.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  /** The actor whose request brought it (a hook's capture token, or the connector connection's assistant). */
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
  seq: integer('seq').notNull(),
  messageKey: text('message_key').notNull(),
  role: text('role').notNull(),
  state: text('state').notNull().default('waiting'),
  text: text('text'),
  textSha256: text('text_sha256').notNull(),
  charCount: integer('char_count').notNull(),
  overLimit: boolean('over_limit').notNull().default(false),
  promptKey: text('prompt_key'),
  catchUpTurn: text('catch_up_turn'),
  withheldLines: integer('withheld_lines').notNull().default(0),
  redactionPatterns: text('redaction_patterns').array().notNull().default(sql`'{}'::text[]`),
  /** The time the tool stated (the hook: when it ran); null when it stated none. */
  statedAt: at('stated_at'),
  arrivedAt: at('arrived_at').notNull().defaultNow(),
  /** Appended after a settled message whose stated time is later (§8, "arrived late"). */
  arrivedLate: boolean('arrived_late').notNull().default(false),
  messageNo: integer('message_no'),
  revisionId: uuid('revision_id').references(() => sourceRevision.id, { onDelete: 'set null' }),
  startChar: integer('start_char'),
  endChar: integer('end_char'),
  settledAt: at('settled_at'),
  droppedReason: text('dropped_reason'),
}, table => [
  uniqueIndex('capture_message_key_unique').on(table.chatId, table.messageKey),
  uniqueIndex('capture_message_seq_unique').on(table.chatId, table.seq),
  index('capture_message_waiting_idx').on(table.chatId, table.statedAt, table.seq).where(sql`${table.state} = 'waiting'`),
  index('capture_message_hash_idx').on(table.chatId, table.role, table.textSha256),
  index('capture_message_catch_up_idx').on(table.chatId, table.catchUpTurn).where(sql`${table.catchUpTurn} IS NOT NULL`),
  index('capture_message_workspace_idx').on(table.workspaceId),
  index('capture_message_creator_idx').on(table.createdByActorId),
  index('capture_message_revision_idx').on(table.revisionId),
  check('capture_message_role_check', sql`${table.role} IN ('person', 'assistant')`),
  check('capture_message_state_check', sql`${table.state} IN ('waiting', 'settled', 'dropped')`),
  // Text only while it waits; a message over the limit never holds it.
  check('capture_message_text_check', sql`(${table.text} IS NULL OR (${table.state} = 'waiting' AND NOT ${table.overLimit}))`),
  check('capture_message_settled_check', sql`(${table.state} = 'settled') = (${table.settledAt} IS NOT NULL)
    AND (${table.state} = 'settled') = (${table.messageNo} IS NOT NULL)
    AND (${table.startChar} IS NULL) = (${table.endChar} IS NULL)
    AND (${table.startChar} IS NULL OR (${table.state} = 'settled' AND ${table.startChar} >= 0 AND ${table.endChar} > ${table.startChar}))
    AND (${table.revisionId} IS NULL OR ${table.state} = 'settled')`),
  check('capture_message_dropped_check', sql`(${table.state} = 'dropped') = (${table.droppedReason} IS NOT NULL)
    AND (${table.droppedReason} IS NULL OR ${table.droppedReason} IN ('deleted', 'alone'))`),
  check('capture_message_key_check', sql`char_length(${table.messageKey}) BETWEEN 1 AND 200
    AND (${table.promptKey} IS NULL OR char_length(${table.promptKey}) BETWEEN 1 AND 200)
    AND (${table.catchUpTurn} IS NULL OR char_length(${table.catchUpTurn}) BETWEEN 1 AND 200)`),
  check('capture_message_sha_check', sql`${table.textSha256} ~ ${sql.raw(`'${SHA256_HEX}'`)}`),
  check('capture_message_counts_check', sql`${table.seq} >= 1 AND ${table.charCount} >= 0 AND ${table.withheldLines} >= 0
    AND (${table.messageNo} IS NULL OR ${table.messageNo} >= 1) AND cardinality(${table.redactionPatterns}) <= 50`),
]);

export type CaptureMessageRow = typeof captureMessage.$inferSelect;
