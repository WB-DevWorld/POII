// Labels (ADR-0015 §6): topics (one shared tree with synonyms, exportable as SKOS), tags (personal labels, mergeable,
// promotable to a topic) and mentions (people, apps, technologies, organisations, links, publications). One table
// with a kind column, so a tag can become a topic and a merge keeps stable ids (the merged label points to the one
// it went into). Assignments are their own rows: what a label is attached to (a source, a passage of a revision, or
// a record), who or what made it, and whether it is suggested, confirmed or rejected. A rejected suggestion stays,
// so it does not come back. Workspace data (backed up), every row with its workspace and creator (ADR-0016 §1).
import { sql } from 'drizzle-orm';
import { check, index, integer, pgEnum, pgTable, real, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { actor, record, source, sourceRevision, workspace } from './index.js';
import { organiseRule } from './organise.js';

export const labelKind = pgEnum('label_kind', ['topic', 'tag', 'mention']);
export const mentionType = pgEnum('mention_type', ['person', 'app', 'technology', 'organisation', 'link', 'publication']);
export const assignmentTarget = pgEnum('assignment_target', ['source', 'passage', 'record']);
export const assignmentState = pgEnum('assignment_state', ['suggested', 'confirmed', 'rejected']);
/** `agent`: an owner token (an agent working for the owner); its assignments are suggestions. */
export const assignmentMadeBy = pgEnum('assignment_made_by', ['person', 'agent', 'rule', 'ai']);

export const label = pgTable('label', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  kind: labelKind('kind').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** Topics only: the broader topic. */
  parentLabelId: uuid('parent_label_id').references((): AnyPgColumn => label.id, { onDelete: 'set null' }),
  synonyms: text('synonyms').array().notNull().default(sql`'{}'::text[]`),
  /** Mentions only: what is mentioned. */
  mentionType: mentionType('mention_type'),
  /** A link or publication's address, when it has one. */
  url: text('url'),
  /** Set when merged: the label it went into. Its id stays valid and leads there. */
  mergedIntoLabelId: uuid('merged_into_label_id').references((): AnyPgColumn => label.id),
  createdByActorId: uuid('created_by_actor_id').notNull().references(() => actor.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
}, table => [
  index('label_workspace_kind_idx').on(table.workspaceId, table.kind),
  uniqueIndex('label_name_unique').on(table.workspaceId, table.kind, sql`lower(${table.name})`)
    .where(sql`${table.mergedIntoLabelId} IS NULL AND ${table.archivedAt} IS NULL`),
  check('label_parent_is_topic', sql`${table.parentLabelId} IS NULL OR ${table.kind} = 'topic'`),
  check('label_not_own_parent', sql`${table.parentLabelId} IS NULL OR ${table.parentLabelId} <> ${table.id}`),
  check('label_mention_type', sql`(${table.kind} = 'mention') = (${table.mentionType} IS NOT NULL)`),
  check('label_not_merged_into_itself', sql`${table.mergedIntoLabelId} IS NULL OR ${table.mergedIntoLabelId} <> ${table.id}`),
]);

export const labelAssignment = pgTable('label_assignment', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id),
  labelId: uuid('label_id').notNull().references(() => label.id, { onDelete: 'cascade' }),
  target: assignmentTarget('target').notNull(),
  /** The source (also for a passage). */
  sourceId: uuid('source_id').references(() => source.id, { onDelete: 'cascade' }),
  /** A passage: the revision and the exact [start, end) characters. */
  revisionId: uuid('revision_id').references(() => sourceRevision.id, { onDelete: 'cascade' }),
  startChar: integer('start_char'),
  endChar: integer('end_char'),
  recordId: uuid('record_id').references(() => record.id, { onDelete: 'cascade' }),
  /** `source:<id>`, `passage:<revisionId>:<start>:<end>` or `record:<id>`: one assignment per label and target. */
  targetKey: text('target_key').notNull(),
  madeBy: assignmentMadeBy('made_by').notNull(),
  madeByActorId: uuid('made_by_actor_id').notNull().references(() => actor.id),
  ruleId: uuid('rule_id').references(() => organiseRule.id, { onDelete: 'set null' }),
  /** AI only (after release one's step 7): the model that suggested it. */
  aiModel: text('ai_model'),
  state: assignmentState('state').notNull(),
  confidence: real('confidence'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decidedByActorId: uuid('decided_by_actor_id').references(() => actor.id),
  // ADR-0021 §11 (migration 0020_organise): an AI suggestion's provenance. Empty on every other row. `made_by_actor_id`
  // is the AI assistant actor (who suggested it), `requested_by_actor_id` the person who asked, `decided_by_actor_id`
  // the person who confirmed or rejected it: three facts, kept apart.
  /** `anthropic` or `openai`, with `ai_model`. */
  aiProvider: text('ai_provider'),
  /** The preview whose answer made it. No foreign key, like `ai_usage.preview_id`: previews go, this stays. */
  aiPreviewId: uuid('ai_preview_id'),
  /** The reused result (ADR-0018 §6) it came from. No foreign key: entries expire. */
  aiResultId: uuid('ai_result_id'),
  requestedByActorId: uuid('requested_by_actor_id').references(() => actor.id),
  /** The evidence: [start, end) of an immutable revision of the source, equal to the quote when stored. */
  evidenceRevisionId: uuid('evidence_revision_id').references(() => sourceRevision.id, { onDelete: 'cascade' }),
  evidenceStartChar: integer('evidence_start_char'),
  evidenceEndChar: integer('evidence_end_char'),
  /** A passage target suggested by AI: the indexed passage's normalised hash, so a new revision cannot bring a rejection back. */
  passageSha256: text('passage_sha256'),
}, table => [
  uniqueIndex('label_assignment_unique').on(table.labelId, table.targetKey),
  index('label_assignment_source_idx').on(table.sourceId),
  index('label_assignment_record_idx').on(table.recordId),
  index('label_assignment_rule_idx').on(table.ruleId),
  /** ADR-0021 §7: "the same label on the same passage text of the same source", for the rejection check. */
  index('label_assignment_passage_hash_idx').on(table.labelId, table.sourceId, table.passageSha256),
  check('label_assignment_shape', sql`
    (${table.target} = 'source' AND ${table.sourceId} IS NOT NULL AND ${table.recordId} IS NULL AND ${table.revisionId} IS NULL)
    OR (${table.target} = 'passage' AND ${table.sourceId} IS NOT NULL AND ${table.revisionId} IS NOT NULL
        AND ${table.startChar} >= 0 AND ${table.endChar} > ${table.startChar} AND ${table.recordId} IS NULL)
    OR (${table.target} = 'record' AND ${table.recordId} IS NOT NULL AND ${table.sourceId} IS NULL AND ${table.revisionId} IS NULL)`),
  check('label_assignment_confidence', sql`${table.confidence} IS NULL OR (${table.confidence} >= 0 AND ${table.confidence} <= 1)`),
  check('label_assignment_ai_provider', sql`${table.aiProvider} IS NULL OR ${table.aiProvider} IN ('anthropic', 'openai')`),
  check('label_assignment_evidence', sql`
    (${table.evidenceRevisionId} IS NULL AND ${table.evidenceStartChar} IS NULL AND ${table.evidenceEndChar} IS NULL)
    OR (${table.evidenceRevisionId} IS NOT NULL AND ${table.evidenceStartChar} >= 0 AND ${table.evidenceEndChar} > ${table.evidenceStartChar})`),
  check('label_assignment_passage_sha256', sql`${table.passageSha256} IS NULL OR ${table.target} = 'passage'`),
  /** ADR-0021 §11: an AI row names its provider, model, confidence, evidence and the person who asked. */
  check('label_assignment_ai', sql`${table.madeBy} <> 'ai' OR (
    ${table.aiProvider} IS NOT NULL AND ${table.aiModel} IS NOT NULL AND ${table.confidence} IS NOT NULL
    AND ${table.evidenceRevisionId} IS NOT NULL AND ${table.requestedByActorId} IS NOT NULL
    AND (${table.target} <> 'passage' OR ${table.passageSha256} IS NOT NULL))`),
]);
