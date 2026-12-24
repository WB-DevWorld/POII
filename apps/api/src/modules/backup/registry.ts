// The one list of what a backup carries (poii.backup v2, docs/backup-format.md): every table of workspace data, in
// the order a restore inserts them, with every stored column. Columns come from the Drizzle schema, so a column added
// to a backed-up table is carried without touching this file. A table is either here or in NOT_BACKED_UP with the
// reason; test/backup-registry.test.ts fails for a table that carries a workspace id (or points at a backed-up table)
// and is in neither, so a new table can never go missing from backups unnoticed.
import { eq, getTableColumns, inArray, sql, type SQL } from 'drizzle-orm';
import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import {
  actor, aiUsage, approval, auditEvent, exportRun, folder, folderSource, label, labelAssignment, organisePassageDone, organiseRule, organiseSuggestion,
  personSetting, project, record, recordEvidence, recordPoll, recordPollVote, recordReview, recordVersion, source, sourceArrival, sourceLink, sourceProject, sourceRevision, sourceTombstone,
} from '../../db/schema/index.js';
import { sourceRevisionPart } from '../../db/schema/index.js'; // ADR-0025 files that are not text
import { chat, chatCitation, chatMaterial, chatProposal, chatTurn } from '../../db/schema/index.js'; // ADR-0020 Ask POII
import { captureChat, captureMessage } from '../../db/schema/index.js'; // ADR-0026 saving chats from connected tools
import { chatAttachment, chatInstruction, chatKey, chatRead, chatRound, chatScope, chatScopeItem } from '../../db/schema/index.js'; // ADR-0024
import type { Exec } from '../../db/types.js';
import { originalStorageKey } from '../sources/originals.service.js'; // ADR-0023 §8

/** The `restored` counts of v1 (RestoreResponse), so v1 and v2 restores report the same way. */
export type V1CountKey =
  | 'actors' | 'sources' | 'revisions' | 'tombstones' | 'sourceArrivals' | 'records' | 'versions' | 'evidence' | 'approvals'
  | 'auditEvents' | 'exportRuns';

export interface BackupTable {
  /** The SQL table name; the `t` of each row line. */
  name: string;
  table: PgTable;
  /** Plain words for progress messages (ADR-0014). */
  label: string;
  /** Rows of one workspace: the table's own workspace_id, or its parent's. */
  scope: (exec: Exec, workspaceId: string) => SQL;
  /** Key of the v1 document / RestoreResponse count, when v1 carried this table. */
  v1Key: V1CountKey | null;
  /** True when rows hold a column whose workspace must equal the backed-up workspace. */
  hasWorkspaceId: boolean;
  /**
   * Columns pointing at another row of the same table (a record it supersedes; later a parent folder or label, or the
   * label it was merged into): inserted as null, linked once every row of the backup exists.
   */
  selfReferences?: readonly string[];
  /** Tables without an id column: the columns that together identify a row, in the order rows are read. */
  keyColumns?: readonly string[];
  /** The column holding a storage key of original bytes (written once per SHA-256 in the backup). */
  originalKey?: string;
  /**
   * The column that, when a row fills it, names the SHA-256 its original must have: a held original the text was made
   * from (ADR-0023 §8, a conversation's raw export). Its bytes are carried only when they are in storage and hash to
   * it; otherwise the row goes without an original, as it stands. A row that leaves the column empty is its own
   * original: when its stored bytes are missing, the row's text is carried in their place, as before.
   */
  originalSha256?: string;
  /**
   * Where a row's held original must be kept: its content address, from the row's own values (for a revision,
   * `sources/<its source>/originals/<originalSha256>`). A restore refuses a held original named under any other key,
   * and refuses a row without one that would write into that folder, so a content address always holds its content.
   */
  heldOriginalKey?: (row: Record<string, unknown>) => string;
  /** Rows can be large (a source's whole text): fetched in batches of about this many bytes, measured by this SQL. */
  rowBytes?: SQL;
}

/**
 * Columns computed from others and rebuilt after a restore (ADR-0015 §8), never carried: a revision's normalised
 * hash is written with its passages, and both are rebuilt together (backfillPassages).
 */
const DERIVED_COLUMNS: Readonly<Record<string, readonly string[]>> = { source_revision: ['normalisedSha256'] };

/** The columns a backup carries (property name → column): stored ones, without generated or derived ones. */
export function storedColumns(table: PgTable): Record<string, PgColumn> {
  const out: Record<string, PgColumn> = {};
  const derived = DERIVED_COLUMNS[getTableConfig(table).name] ?? [];
  for (const [key, column] of Object.entries(getTableColumns(table))) {
    if (!(column as PgColumn & { generated?: unknown }).generated && !derived.includes(key)) out[key] = column as PgColumn;
  }
  return out;
}

/** Property names of the timestamp columns: ISO strings in the backup, Dates in the database. */
export function timeColumns(table: PgTable): Set<string> {
  return new Set(Object.entries(storedColumns(table)).filter(([, c]) => c.dataType === 'date').map(([key]) => key));
}

export const tableName = (table: PgTable) => getTableConfig(table).name;

const ofWorkspace = (column: PgColumn) => (_exec: Exec, ws: string) => eq(column, ws);
const sourcesOf = (exec: Exec, ws: string) => exec.select({ id: source.id }).from(source).where(eq(source.workspaceId, ws));
const recordsOf = (exec: Exec, ws: string) => exec.select({ id: record.id }).from(record).where(eq(record.workspaceId, ws));
const chatTurnsOf = (exec: Exec, ws: string) => exec.select({ id: chatTurn.id }).from(chatTurn).where(eq(chatTurn.workspaceId, ws));
const chatScopesOf = (exec: Exec, ws: string) => exec.select({ id: chatScope.id }).from(chatScope).where(eq(chatScope.workspaceId, ws));

/** In restore order: every foreign key points at a table earlier in the list (or at the same table, linked last). */
export const BACKUP_TABLES: readonly BackupTable[] = [
  { name: 'actor', table: actor, label: 'people, assistants and tokens', scope: ofWorkspace(actor.workspaceId), v1Key: 'actors', hasWorkspaceId: true },
  { name: 'source', table: source, label: 'sources', scope: ofWorkspace(source.workspaceId), v1Key: 'sources', hasWorkspaceId: true },
  {
    name: 'source_revision', table: sourceRevision, label: 'source texts and originals', v1Key: 'revisions', hasWorkspaceId: false,
    scope: (exec, ws) => inArray(sourceRevision.sourceId, sourcesOf(exec, ws)), originalKey: 'storageKey', originalSha256: 'originalSha256',
    heldOriginalKey: row => originalStorageKey(String(row.sourceId), String(row.originalSha256)),
    rowBytes: sourceRevisionBytes(),
  },
  // ADR-0025 §3 and §9: the map of a file's text layer (where each page, sheet, slide, notes block and heading sits).
  // Carried because it cannot always be made again: the extractor that made it may be gone, and a restore reads no file
  // again. A read sheet's cell map can be large, so rows are fetched by size.
  {
    name: 'source_revision_part', table: sourceRevisionPart, label: 'pages, sheets and slides of files', v1Key: null, hasWorkspaceId: true,
    scope: ofWorkspace(sourceRevisionPart.workspaceId), rowBytes: sourceRevisionPartBytes(),
  },
  { name: 'source_tombstone', table: sourceTombstone, label: 'notes of deleted sources', scope: ofWorkspace(sourceTombstone.workspaceId), v1Key: 'tombstones', hasWorkspaceId: true },
  { name: 'source_arrival', table: sourceArrival, label: 'arrivals', scope: ofWorkspace(sourceArrival.workspaceId), v1Key: 'sourceArrivals', hasWorkspaceId: true },
  {
    name: 'record', table: record, label: 'records', scope: ofWorkspace(record.workspaceId), v1Key: 'records', hasWorkspaceId: true,
    selfReferences: ['supersedesRecordId'],
  },
  { name: 'record_version', table: recordVersion, label: 'record history', scope: (exec, ws) => inArray(recordVersion.recordId, recordsOf(exec, ws)), v1Key: 'versions', hasWorkspaceId: false },
  { name: 'record_evidence', table: recordEvidence, label: 'evidence', scope: (exec, ws) => inArray(recordEvidence.recordId, recordsOf(exec, ws)), v1Key: 'evidence', hasWorkspaceId: false },
  { name: 'approval', table: approval, label: 'confirmations', scope: (exec, ws) => inArray(approval.recordId, recordsOf(exec, ws)), v1Key: 'approvals', hasWorkspaceId: false },
  // Checks of a decision (migration 0024): how it held up and when to look again.
  { name: 'record_review', table: recordReview, label: 'checks of records', scope: ofWorkspace(recordReview.workspaceId), v1Key: null, hasWorkspaceId: true },
  // Group proposals and votes (migration 0029): a vote on a record, then each person's vote in it.
  { name: 'record_poll', table: recordPoll, label: 'votes on records', scope: ofWorkspace(recordPoll.workspaceId), v1Key: null, hasWorkspaceId: true },
  { name: 'record_poll_vote', table: recordPollVote, label: "people's votes", scope: ofWorkspace(recordPollVote.workspaceId), v1Key: null, hasWorkspaceId: true },
  { name: 'audit_event', table: auditEvent, label: 'the audit log', scope: ofWorkspace(auditEvent.workspaceId), v1Key: 'auditEvents', hasWorkspaceId: true },
  { name: 'export_run', table: exportRun, label: 'earlier exports and backups', scope: ofWorkspace(exportRun.workspaceId), v1Key: 'exportRuns', hasWorkspaceId: true },
  // The AI cap ledger: a restore mid-month keeps counting what was already spent.
  { name: 'ai_usage', table: aiUsage, label: 'AI spending', scope: ofWorkspace(aiUsage.workspaceId), v1Key: null, hasWorkspaceId: true },
  // Files and folders (ADR-0015 §5, migration 0009): a navigation view over the sources, and each person's settings.
  { name: 'project', table: project, label: 'projects', scope: ofWorkspace(project.workspaceId), v1Key: null, hasWorkspaceId: true },
  {
    name: 'folder', table: folder, label: 'folders', scope: ofWorkspace(folder.workspaceId), v1Key: null, hasWorkspaceId: true,
    selfReferences: ['parentFolderId'],
  },
  // Labels and rules (ADR-0015 §6, migration 0010). A rule's condition and action are JSON (no foreign keys), and the
  // filings below point at the rule that made them, so rules come first. Labels link to their broader topic and to the
  // label they were merged into once every label exists.
  { name: 'organise_rule', table: organiseRule, label: 'organising rules', scope: ofWorkspace(organiseRule.workspaceId), v1Key: null, hasWorkspaceId: true },
  {
    name: 'label', table: label, label: 'topics, tags and mentions', scope: ofWorkspace(label.workspaceId), v1Key: null, hasWorkspaceId: true,
    selfReferences: ['parentLabelId', 'mergedIntoLabelId'],
  },
  {
    name: 'source_project', table: sourceProject, label: 'sources filed in projects', scope: ofWorkspace(sourceProject.workspaceId), v1Key: null,
    hasWorkspaceId: true, keyColumns: ['sourceId', 'projectId'],
  },
  {
    name: 'folder_source', table: folderSource, label: 'sources filed in folders', scope: ofWorkspace(folderSource.workspaceId), v1Key: null,
    hasWorkspaceId: true, keyColumns: ['folderId', 'sourceId'],
  },
  {
    name: 'person_setting', table: personSetting, label: 'personal settings', scope: ofWorkspace(personSetting.workspaceId), v1Key: null,
    hasWorkspaceId: true, keyColumns: ['workspaceId', 'actorId', 'key'],
  },
  {
    name: 'label_assignment', table: labelAssignment, label: 'labels on sources, passages and records',
    scope: ofWorkspace(labelAssignment.workspaceId), v1Key: null, hasWorkspaceId: true,
  },
  // Typed links between sources (ADR-0015 §6, recognition level 7). Passages and identifiers are derived and stay out
  // (NOT_BACKED_UP); the restore job rebuilds them (backfillPassages).
  { name: 'source_link', table: sourceLink, label: 'links between sources', scope: ofWorkspace(sourceLink.workspaceId), v1Key: null, hasWorkspaceId: true },
  // AI organising suggestions (ADR-0021 §11, migration 0020; default, owner to confirm): new labels and filings waiting
  // or decided, and which passage texts were organised, so that rejections and coverage survive a restore. A
  // suggestion points at the label and assignment confirming it made, so it comes after labels and assignments. Their
  // preview and reused-result ids lead nowhere after a restore (neither is backed up); provider, model and dates stay.
  {
    name: 'organise_suggestion', table: organiseSuggestion, label: 'organising suggestions', scope: ofWorkspace(organiseSuggestion.workspaceId),
    v1Key: null, hasWorkspaceId: true,
  },
  {
    name: 'organise_passage_done', table: organisePassageDone, label: 'passages already organised', scope: ofWorkspace(organisePassageDone.workspaceId),
    v1Key: null, hasWorkspaceId: true, keyColumns: ['sourceId', 'passageSha256'],
  },
  // Ask POII (ADR-0020 §10, migration 0021): a chat is a source (above); its turns, the material each request sent, the
  // checked citations and the AI-drafted proposals. Carried so that never-send still reaches a restored chat's answers
  // (chat_turn.answer_ai_allowed, chat.ai_allowed_requested). The previews they name are not (ai_preview), so "What was
  // sent" answers not_held after a restore; the ledger rows are (ai_usage).
  //
  // ADR-0024 §12 ("Work with a model", migration 0029): a chat's own instructions come before its turns (a turn names the
  // version its message carried), and a turn's reads before its material (a search item or a listed source names its
  // read). The scope versions, keys, attachments and rounds follow. Carried so that never-send still reaches a restored
  // chat's answers and its list of reads is still there; the reply items of each round are not (chat_round_reply), so a
  // restored chat sends its history plain, and neither are the previews and consents, so "What was sent" answers
  // not_held and a restored workspace starts with no consent.
  { name: 'chat', table: chat, label: 'Ask POII chats', scope: ofWorkspace(chat.workspaceId), v1Key: null, hasWorkspaceId: true, keyColumns: ['sourceId'] },
  {
    name: 'chat_instruction', table: chatInstruction, label: 'your own instructions for Ask POII chats', scope: ofWorkspace(chatInstruction.workspaceId),
    v1Key: null, hasWorkspaceId: true,
  },
  { name: 'chat_turn', table: chatTurn, label: 'Ask POII questions and answers', scope: ofWorkspace(chatTurn.workspaceId), v1Key: null, hasWorkspaceId: true },
  { name: 'chat_read', table: chatRead, label: 'what the model asked to read', scope: ofWorkspace(chatRead.workspaceId), v1Key: null, hasWorkspaceId: true },
  {
    name: 'chat_material', table: chatMaterial, label: 'what Ask POII sent', v1Key: null, hasWorkspaceId: false,
    scope: (exec, ws) => inArray(chatMaterial.chatTurnId, chatTurnsOf(exec, ws)),
  },
  {
    name: 'chat_citation', table: chatCitation, label: 'Ask POII citations', v1Key: null, hasWorkspaceId: false,
    scope: (exec, ws) => inArray(chatCitation.chatTurnId, chatTurnsOf(exec, ws)),
  },
  {
    name: 'chat_proposal', table: chatProposal, label: 'Ask POII proposals', v1Key: null, hasWorkspaceId: false,
    scope: (exec, ws) => inArray(chatProposal.chatTurnId, chatTurnsOf(exec, ws)),
  },
  { name: 'chat_scope', table: chatScope, label: 'what Ask POII chats may read', scope: ofWorkspace(chatScope.workspaceId), v1Key: null, hasWorkspaceId: true },
  {
    name: 'chat_scope_item', table: chatScopeItem, label: 'what each Ask POII chat names to read', v1Key: null, hasWorkspaceId: false,
    scope: (exec, ws) => inArray(chatScopeItem.chatScopeId, chatScopesOf(exec, ws)),
  },
  { name: 'chat_key', table: chatKey, label: 'the keys of Ask POII chats', scope: ofWorkspace(chatKey.workspaceId), v1Key: null, hasWorkspaceId: true },
  { name: 'chat_attachment', table: chatAttachment, label: 'files attached in Ask POII chats', scope: ofWorkspace(chatAttachment.workspaceId), v1Key: null, hasWorkspaceId: true },
  { name: 'chat_round', table: chatRound, label: 'the steps of Ask POII answers', scope: ofWorkspace(chatRound.workspaceId), v1Key: null, hasWorkspaceId: true },
  // Saving chats from connected tools (ADR-0026 §11, without a change of format version): a saved chat is a source
  // (above); its row and its messages are carried, so that a restore can still settle the messages waiting to settle
  // (their text is held only until then) and keeps the keys that stop duplicates. Their connection is not (access data,
  // NOT_BACKED_UP): `connection_id` has no foreign key and leads nowhere after a restore, and each tool is connected again.
  { name: 'capture_chat', table: captureChat, label: 'saved chats from connected tools', scope: ofWorkspace(captureChat.workspaceId), v1Key: null, hasWorkspaceId: true },
  {
    name: 'capture_message', table: captureMessage, label: 'messages of saved chats', scope: ofWorkspace(captureMessage.workspaceId), v1Key: null,
    hasWorkspaceId: true, rowBytes: sql`coalesce(octet_length(${captureMessage.text}), 0)`,
  },
];

/** The bulk of a revision row: its text. */
function sourceRevisionBytes(): SQL {
  return sql`octet_length(${sourceRevision.contentText})`;
}

/** The bulk of a part of a file's map: a sheet's cell map, and a sheet's name or a heading's words. */
function sourceRevisionPartBytes(): SQL {
  return sql`256 + coalesce(octet_length(${sourceRevisionPart.lineRuns}::text), 0) + coalesce(octet_length(${sourceRevisionPart.name}), 0)`;
}

/**
 * Tables deliberately not in a backup, with the reason. A restore starts without them. Names that do not exist yet on
 * this branch are listed so that the branches adding them need no change here.
 */
export const NOT_BACKED_UP: Readonly<Record<string, string>> = {
  // Operational (ADR-0017, #16): work in progress and run history, never workspace data.
  job: 'operational: background jobs',
  upload: 'operational: resumable uploads in progress',
  upload_part: 'operational: parts of an upload',
  ops_backup_run: 'operational: backup runner history',
  idempotency_key: 'operational: stored replies of retried requests',
  ai_preview: 'operational: a single-use preview that expires within minutes',
  // ADR-0024 §11: the model's reply items of each round (reasoning items with their signatures), opaque to POII and needed
  // only to send a chat's history as it was sent; a restored chat sends its history plain instead.
  chat_round_reply: 'operational: the reply items of the model as received, opaque, needed only to send the history of a chat as it was sent',
  // ADR-0015 §11: a cap is this install's spending limit, changed only by the owner with the password entered again; a
  // backup must not raise it. A restore starts from the settings (POII_AI_*_CAP_USD_*); the changes stay in the audit log.
  ai_cap: 'spending: AI caps stored on this install (a restore starts from the settings)',
  // ADR-0019 §9 (default, owner to confirm): a consent is permission to spend without asking; a restore must never give
  // it. The ledger rows sent under one keep its id and mode (ai_usage, above); the grants and ends stay in the audit log.
  ai_consent: 'spending: AI consents (a restore never gives permission to spend; a restored workspace starts with none)',
  // ADR-0018 §6 (default, owner to confirm): stored AI results are a cache of provider answers that expires after 90 days.
  // A restore starts with none: the next request calls the provider again, and a never-send change made after the backup
  // can never bring back an answer made from that text.
  ai_result: 'cache: stored AI results for reuse (expire after 90 days; a restored workspace starts with none)',
  ai_result_input: 'cache: what each stored AI result was made from and used for (goes with ai_result)',
  // ADR-0022 (default, owner to confirm): an approver's AI allowance and own daily caps are permission to spend, and the
  // people they belong to are not restored either; the changes stay in the audit log.
  member_ai_allowance: 'spending: AI allowances of approvers (a restore never gives anyone permission to spend)',
  member_ai_cap: 'spending: the own daily AI caps of approvers (a restore starts with none)',
  // Sign-in and access configuration (secrets and sessions): a restored install keeps its own.
  owner_token: 'sign-in: owner tokens (only secret hashes, tied to this install)',
  auth_user: 'sign-in: Better Auth users',
  auth_session: 'sign-in: sessions',
  auth_account: 'sign-in: password hashes and provider accounts',
  auth_verification: 'sign-in: verification values',
  identity_link: 'sign-in: AccessLobby identity links',
  accesslobby_session: 'sign-in: AccessLobby sessions',
  // ADR-0016 slice 1. Carrying members in the backup format is a later, gated change; a restore makes the restored
  // workspace's owner its only member, and the owner invites the others again.
  workspace_member: 'sign-in: people and their roles (the restored owner becomes the only member)',
  invitation: 'sign-in: invitations (only secret hashes, tied to this install)',
  // ADR-0016 slice 2: a share link is access to one item, like an invitation; a restore starts without any.
  share_link: 'access: share links (only secret hashes, tied to this install)',
  share_link_view: 'access: the view log of share links',
  // ADR-0015 §13 connector: connections, registered clients, consents and token digests are access tied to this
  // install, like sign-in; a restore starts without any connection and each connector is connected again.
  connector_grant: 'access: connector connections (the restored workspace has none until connected again)',
  auth_oauth_client: 'access: connector clients registered with this install',
  auth_oauth_resource: 'access: the connector resource of this install',
  auth_oauth_client_resource: 'access: connector clients linked to the resource',
  auth_oauth_access_token: 'access: connector access tokens (only digests)',
  auth_oauth_refresh_token: 'access: connector refresh tokens (only digests)',
  auth_oauth_consent: 'access: connector consents',
  auth_oauth_client_assertion: 'access: replay protection for client assertions',
  // ADR-0026 §11: a connected tool is access, like a connector connection (its capture token is an owner_token row, also
  // left out); a restore starts without any, and the person connects each tool again. Its saved chats are carried.
  capture_connection: 'access: tools connected to save chats (the restored workspace has none until connected again)',
  // ADR-0027: a work app's connection holds an encrypted key of this install. What it brought in is sources, backed up.
  connector_app: 'access: work app connections (a restored workspace has none until connected again)',
  // A staging area (ADR-0015 §4): an export being read into items before anything is imported.
  import_batch: 'staging area: import library batches',
  import_item: 'staging area: import library items',
  // Derived and rebuilt from the source texts (ADR-0015 §8).
  source_passage: 'derived: rebuilt from source revisions',
  source_identifier: 'derived: rebuilt from source revisions with their passages',
  // Derived too, and read again in the background after a restore while search by meaning is on (ADR-0028).
  meaning_item: 'derived: what search by meaning has read',
  meaning_vector: 'derived: rebuilt from passages and records',
  // Not workspace data.
  instance_info: 'install metadata, not workspace data',
  poii_migrations: "the migration runner's list of applied files (apps/api/src/migrate.ts), not workspace data",
  workspace: 'carried in the header line, not as rows',
};

export const backupTable = (name: string): BackupTable | undefined => BACKUP_TABLES.find(t => t.name === name);
