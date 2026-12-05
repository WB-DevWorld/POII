// AI organising suggestions (ADR-0021 §6, §7, §11; migration 0020_organise). A suggestion of an existing label is a
// `label_assignment` row (`made_by = 'ai'`, state `suggested`). The two kinds that touch nothing until a person accepts
// them live here: a new tag or mention, which no label row holds yet, and a filing of a source in a project or a
// folder, which has no suggested state of its own (a `source_project` or `folder_source` row is a filing). Decided
// rows stay as history, so that a rejected or accepted suggestion never comes back. `organise_passage_done` records
// which passage texts of a source an organising request has covered, so that only new ones are sent (§3).
// Workspace data (ADR-0016 §1), carried in v2 backups (default, owner to confirm); neither table holds source text.
import { sql } from 'drizzle-orm';
import { check, index, integer, pgEnum, pgTable, primaryKey, real, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { actor, source, sourceRevision, workspace } from './index.js';
import { assignmentState, assignmentTarget, label, labelAssignment, labelKind, mentionType } from './labels.js';
import { folder, project } from './organise.js';

/** `new_label`: a new tag or mention; `filing`: a source in a project or a folder. */
export const organiseSuggestionKind = pgEnum('organise_suggestion_kind', ['new_label', 'filing']);

export const organiseSuggestion = pgTable('organise_suggestion', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  /** The person who asked for the suggestions: the row's creator. */
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
  /** The AI assistant actor of the provider and model: who suggested it. */
  madeByActorId: uuid('made_by_actor_id').notNull().references(() => actor.id),
  kind: organiseSuggestionKind('kind').notNull(),
  /** The subject source. */
  sourceId: uuid('source_id').notNull().references(() => source.id, { onDelete: 'cascade' }),
  /** `source` or `passage` (new labels only); never `record`. */
  target: assignmentTarget('target').notNull(),
  /** A passage target: the indexed passage's revision, offsets and normalised hash. */
  revisionId: uuid('revision_id').references(() => sourceRevision.id, { onDelete: 'cascade' }),
  startChar: integer('start_char'),
  endChar: integer('end_char'),
  passageSha256: text('passage_sha256'),
  /** A new label: `tag` or `mention`, its name as suggested, and a mention's type. */
  labelKind: labelKind('label_kind'),
  labelName: text('label_name'),
  mentionType: mentionType('mention_type'),
  /** A filing: exactly one of them. */
  projectId: uuid('project_id').references(() => project.id, { onDelete: 'cascade' }),
  folderId: uuid('folder_id').references(() => folder.id, { onDelete: 'cascade' }),
  /**
   * What "the same suggestion" means (§7), unique per workspace: `new:<kind>:<name, lower case>@source:<sourceId>` or
   * `…@passage:<sourceId>:<passage sha256>`, `project:<id>@source:<sourceId>`, `folder:<id>@source:<sourceId>`.
   */
  matchKey: text('match_key').notNull(),
  aiProvider: text('ai_provider').notNull(),
  aiModel: text('ai_model').notNull(),
  /** No foreign key, like `label_assignment.ai_preview_id`; after a restore it leads nowhere. */
  aiPreviewId: uuid('ai_preview_id'),
  aiResultId: uuid('ai_result_id'),
  /** The model's own estimate, from 0 to 1. */
  confidence: real('confidence').notNull(),
  /** The evidence: [start, end) of an immutable revision of the source, equal to the quote when stored. */
  evidenceRevisionId: uuid('evidence_revision_id').notNull().references(() => sourceRevision.id, { onDelete: 'cascade' }),
  evidenceStartChar: integer('evidence_start_char').notNull(),
  evidenceEndChar: integer('evidence_end_char').notNull(),
  state: assignmentState('state').notNull().default('suggested'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decidedByActorId: uuid('decided_by_actor_id').references(() => actor.id),
  /** What confirming a new label made: the label (created or found) and its assignment. Empty again when they go. */
  resultLabelId: uuid('result_label_id').references(() => label.id, { onDelete: 'set null' }),
  resultAssignmentId: uuid('result_assignment_id').references(() => labelAssignment.id, { onDelete: 'set null' }),
}, table => [
  uniqueIndex('organise_suggestion_match_unique').on(table.workspaceId, table.matchKey),
  index('organise_suggestion_source_idx').on(table.sourceId),
  index('organise_suggestion_workspace_state_idx').on(table.workspaceId, table.state, table.createdAt),
  index('organise_suggestion_project_idx').on(table.projectId),
  index('organise_suggestion_folder_idx').on(table.folderId),
  index('organise_suggestion_result_label_idx').on(table.resultLabelId),
  index('organise_suggestion_result_assignment_idx').on(table.resultAssignmentId),
  check('organise_suggestion_target', sql`
    (${table.target} = 'source' AND ${table.revisionId} IS NULL AND ${table.startChar} IS NULL AND ${table.endChar} IS NULL
      AND ${table.passageSha256} IS NULL)
    OR (${table.target} = 'passage' AND ${table.kind} = 'new_label' AND ${table.revisionId} IS NOT NULL AND ${table.startChar} >= 0
      AND ${table.endChar} > ${table.startChar} AND ${table.passageSha256} IS NOT NULL)`),
  check('organise_suggestion_shape', sql`
    (${table.kind} = 'new_label' AND ${table.labelKind} IN ('tag', 'mention') AND ${table.labelName} IS NOT NULL
      AND (${table.labelKind} = 'mention') = (${table.mentionType} IS NOT NULL) AND ${table.projectId} IS NULL AND ${table.folderId} IS NULL)
    OR (${table.kind} = 'filing' AND ${table.labelKind} IS NULL AND ${table.labelName} IS NULL AND ${table.mentionType} IS NULL
      AND (${table.projectId} IS NULL) <> (${table.folderId} IS NULL) AND ${table.resultLabelId} IS NULL AND ${table.resultAssignmentId} IS NULL)`),
  check('organise_suggestion_provider', sql`${table.aiProvider} IN ('anthropic', 'openai')`),
  check('organise_suggestion_confidence', sql`${table.confidence} >= 0 AND ${table.confidence} <= 1`),
  check('organise_suggestion_evidence', sql`${table.evidenceStartChar} >= 0 AND ${table.evidenceEndChar} > ${table.evidenceStartChar}`),
  check('organise_suggestion_decided', sql`(${table.state} = 'suggested') = (${table.decidedAt} IS NULL)`),
]);

/**
 * ADR-0021 §3: a passage text of a source that an organising request covered, by its normalised hash, in any revision.
 * Covered means a complete answer came back for a request that held it, or a reused result was applied for it; a
 * malformed, truncated, refused or failed answer covers nothing. Per source, not per workspace. Holds no text.
 */
export const organisePassageDone = pgTable('organise_passage_done', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  sourceId: uuid('source_id').notNull().references(() => source.id, { onDelete: 'cascade' }),
  /** `source_passage.normalised_sha256`. */
  passageSha256: text('passage_sha256').notNull(),
  /** The person who asked. */
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
  /** The preview of the request, and the reused result when one was applied. No foreign keys. */
  aiPreviewId: uuid('ai_preview_id'),
  aiResultId: uuid('ai_result_id'),
  doneAt: timestamp('done_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.sourceId, table.passageSha256] }),
  check('organise_passage_done_by', sql`${table.aiPreviewId} IS NOT NULL OR ${table.aiResultId} IS NOT NULL`),
]);
