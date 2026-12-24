// Organising suggestions (ADR-0021 §6, §7): storing what AI suggested for one source, listing what waits, and a person
// deciding it, one by one or in bulk. "AI output is a candidate until I confirm it": storing only adds rows in state
// `suggested` (an assignment for an existing label; an `organise_suggestion` for a new tag or mention and for a filing)
// and never touches a label, project, folder, filing, source, revision or record. "Attribution stays separate from
// approval": the AI assistant actor suggested it, the person who asked is `requested_by`, the person who confirms or
// rejects it is `decided_by`. A decided suggestion stays, so the same suggestion (the same source, or the same passage
// text in it, and the same label by id, or by kind and name before it exists; merges and promotions followed) never
// comes back. Confirming a filing goes through the one filing path, so a never-send project tightens the source.
// This file makes no AI call: the organising request (ADR-0021 slice 3) calls `storeIn` with the checked answer.
import { Inject, Injectable } from '@nestjs/common';
import {
  ORGANISE_RUN_JOB_KIND, SUGGESTION_NEW_LABEL_MAX_CHARS, SUGGESTIONS_MAX_PER_ANSWER,
  type AiProvider, type DecideSuggestionsResponse, type ListSuggestionsQuery, type MentionType, type SuggestionDecision,
  type SuggestionDecisionResult, type SuggestionDropReason, type SuggestionKind, type SuggestionNotPossibleReason, type SuggestionView,
  type SuggestionsResponse,
} from '@poii/contracts';
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import {
  actor, folder, folderSource, label, labelAssignment, organiseSuggestion, project, source, sourcePassage, sourceProject, sourceRevision,
} from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { OrganiseService } from '../organise/organise.service.js';
import { LabelsService } from './labels.service.js';

type LabelRow = typeof label.$inferSelect;
type AssignmentRow = typeof labelAssignment.$inferSelect;
type SuggestionRow = typeof organiseSuggestion.$inferSelect;
type LabelKind = LabelRow['kind'];

/** One item of an AI answer, after the organising request mapped its references to ids (ADR-0021 §4, §6). */
export interface SuggestionItem {
  /** An existing label; a new tag or mention; or a project or folder for the whole source. */
  what:
    | { kind: 'label'; labelId: string }
    | { kind: 'new_label'; labelKind: string; name: string; mentionType: string | null }
    | { kind: 'filing'; projectId: string }
    | { kind: 'filing'; folderId: string };
  /** The whole source, or the passage that is also the evidence. */
  on: 'source' | 'passage';
  /** The evidence passage: a `source_passage` id of this source. */
  passageId: string;
  /** Words copied exactly from that passage; their first occurrence there is the evidence. */
  quote: string;
  /** The model's own estimate, from 0 to 1. */
  confidence: number;
}

export interface StoreSuggestionsInput {
  sourceId: string;
  provider: AiProvider;
  model: string;
  /** The AI assistant actor of the provider and model: who suggested them. The request's person is who asked. */
  suggestedByActorId: string;
  /** The preview whose answer this is, and the reused result (ADR-0018 §6) when one was applied. */
  previewId: string | null;
  resultId: string | null;
  items: SuggestionItem[];
}

export interface StoreSuggestionsResult {
  stored: Array<{ kind: SuggestionKind; id: string }>;
  /** ADR-0021 §6: how many items were dropped, per reason. */
  dropped: Partial<Record<SuggestionDropReason, number>>;
}

/** What a suggestion is about: the whole source, or the text of one passage of it. */
interface Subject {
  target: 'source' | 'passage';
  revisionId: string | null;
  startChar: number | null;
  endChar: number | null;
  passageSha256: string | null;
  /** `label_assignment.target_key`. */
  targetKey: string;
  /** "The same subject": `source:<id>`, or `passage:<sourceId>:<normalised sha256>` (any revision of the source). */
  subjectKey: string;
}

type Wanted =
  | { kind: 'label'; label: LabelRow }
  | { kind: 'new_label'; labelKind: 'tag' | 'mention'; name: string; mentionType: MentionType | null }
  | { kind: 'filing'; projectId: string | null; folderId: string | null };

interface Resolved {
  /** "The same suggestion" within one answer, and `organise_suggestion.match_key`. */
  key: string;
  what: Wanted;
  subject: Subject;
  evidence: { revisionId: string; startChar: number; endChar: number };
  confidence: number;
}

/** Codes a decision can end with that do not stop the others (ADR-0021 §7). */
const NOT_POSSIBLE: ReadonlySet<string> = new Set<SuggestionNotPossibleReason>(['not_found', 'label_archived', 'project_archived', 'suggestion_decided']);
const MENTION_TYPES: ReadonlySet<string> = new Set<MentionType>(['person', 'app', 'technology', 'organisation', 'link', 'publication']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINE_BREAK = /[\r\n\u2028\u2029]/;
/** ADR-0021 §4: a quote is at most 300 characters. */
const QUOTE_MAX_CHARS = 300;

/**
 * The kinds a name is looked up among. A tag can be promoted to a topic and keeps its id and name, so a new tag's name
 * is matched against topics too; mentions only against mentions.
 */
const kindsFor = (kind: LabelKind): LabelKind[] => (kind === 'mention' ? ['mention'] : ['tag', 'topic']);
const lower = (value: string) => value.toLowerCase();
const matchKeyOf = (what: Wanted, subject: Subject) => {
  if (what.kind === 'label') return `label:${what.label.id}@${subject.subjectKey}`;
  if (what.kind === 'new_label') return `new:${what.labelKind}:${lower(what.name)}@${subject.subjectKey}`;
  return what.folderId ? `folder:${what.folderId}@${subject.subjectKey}` : `project:${what.projectId}@${subject.subjectKey}`;
};

@Injectable()
export class SuggestionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(LabelsService) private readonly labels: LabelsService,
    @Inject(OrganiseService) private readonly organise: OrganiseService,
  ) {}

  // ----- storing -------------------------------------------------------------------------------------

  /** `storeIn` in its own transaction. */
  async store(ctx: RequestContext, input: StoreSuggestionsInput): Promise<StoreSuggestionsResult> {
    return this.db.orm.transaction(tx => this.storeIn(tx, ctx, input));
  }

  /**
   * Stores an AI answer's suggestions for one source, as `suggested` rows, in the caller's transaction (ADR-0021 §6).
   * `ctx.actor` is the person who asked. Each item is checked before anything is stored, and dropped with its reason:
   * - beyond the first SUGGESTIONS_MAX_PER_ANSWER: `over_limit`;
   * - a label that does not exist here (merges are followed) or is archived, a project or folder that does not exist or
   *   is archived: `unknown_ref`; a new label that is not a tag or a mention (with its type) named on one line with 1 to
   *   SUGGESTION_NEW_LABEL_MAX_CHARS characters: `bad_new_label`;
   * - a filing on a passage, or a passage that is not one of this source's: `not_allowed_here`;
   * - a quote that is empty, longer than 300 characters, or not in its passage's stored text: `quote_not_found`;
   * - the same subject and label twice in the answer: the higher confidence stays, the other is a `duplicate`;
   * - already there, or rejected there before, in any state (§7): `already_there`, `rejected_before`.
   * A new name that equals the name or a synonym of a label of the same kind (a tag's also a topic's; merges followed,
   * archived labels left out) becomes a suggestion of that label. Nothing else changes, and one audit event says what
   * was stored and what was dropped.
   */
  async storeIn(tx: Exec, ctx: RequestContext, input: StoreSuggestionsInput): Promise<StoreSuggestionsResult> {
    const dropped: Partial<Record<SuggestionDropReason, number>> = {};
    const drop = (reason: SuggestionDropReason) => { dropped[reason] = (dropped[reason] ?? 0) + 1; };
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.suggestions:${input.sourceId}`}))`);
    const src = (await tx.select({ id: source.id }).from(source).where(and(eq(source.id, input.sourceId), eq(source.workspaceId, ctx.workspace.id))))[0];
    if (!src) throw notFound('Source');
    const assistant = (await tx.select({ kind: actor.kind }).from(actor)
      .where(and(eq(actor.id, input.suggestedByActorId), eq(actor.workspaceId, ctx.workspace.id))))[0];
    if (assistant?.kind !== 'ai_assistant') throw badRequest('not_an_ai_assistant', 'AI suggestions are attributed to the AI assistant actor of their provider and model');

    const items = input.items.slice(0, SUGGESTIONS_MAX_PER_ANSWER);
    for (let i = items.length; i < input.items.length; i++) drop('over_limit');
    const passageIds = [...new Set(items.map(i => i.passageId).filter(id => UUID.test(id)))];
    const passages = new Map((passageIds.length
      ? await tx.select().from(sourcePassage).where(and(inArray(sourcePassage.id, passageIds), eq(sourcePassage.sourceId, src.id)))
      : []).map(p => [p.id, p]));
    const texts = new Map<string, string>();

    const resolved: Resolved[] = [];
    for (const item of items) {
      const outcome = await this.resolve(tx, ctx, src.id, item, passages, texts);
      if (typeof outcome === 'string') drop(outcome);
      else resolved.push(outcome);
    }
    // Two for the same subject and label: the higher confidence stays (the first one on a tie).
    const best = new Map<string, Resolved>();
    for (const r of resolved) {
      const held = best.get(r.key);
      if (!held) best.set(r.key, r);
      else {
        drop('duplicate');
        if (r.confidence > held.confidence) best.set(r.key, r);
      }
    }

    const stored: StoreSuggestionsResult['stored'] = [];
    for (const r of best.values()) {
      const seen = r.what.kind === 'label' ? await this.labelSeen(tx, ctx, src.id, r.what.label, r.subject)
        : r.what.kind === 'new_label' ? await this.statesOf(tx, ctx, r.key)
          : await this.filingSeen(tx, ctx, src.id, r);
      const verdict = seen.some(s => s !== 'rejected') ? 'already_there' : seen.length ? 'rejected_before' : null;
      if (verdict) {
        drop(verdict);
        continue;
      }
      const provenance = {
        aiProvider: input.provider, aiModel: input.model, aiPreviewId: input.previewId, aiResultId: input.resultId, confidence: r.confidence,
        evidenceRevisionId: r.evidence.revisionId, evidenceStartChar: r.evidence.startChar, evidenceEndChar: r.evidence.endChar,
      };
      const subject = {
        target: r.subject.target, revisionId: r.subject.revisionId, startChar: r.subject.startChar, endChar: r.subject.endChar,
        passageSha256: r.subject.passageSha256,
      };
      let id: string | undefined;
      if (r.what.kind === 'label') {
        id = (await tx.insert(labelAssignment).values({
          id: newId(), workspaceId: ctx.workspace.id, labelId: r.what.label.id, sourceId: src.id, targetKey: r.subject.targetKey, ...subject,
          madeBy: 'ai', madeByActorId: input.suggestedByActorId, requestedByActorId: ctx.actor.id, state: 'suggested', ...provenance,
        }).onConflictDoNothing().returning({ id: labelAssignment.id }))[0]?.id;
      } else {
        id = (await tx.insert(organiseSuggestion).values({
          id: newId(), workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, madeByActorId: input.suggestedByActorId, kind: r.what.kind,
          sourceId: src.id, ...subject, matchKey: r.key, state: 'suggested', ...provenance,
          ...(r.what.kind === 'new_label'
            ? { labelKind: r.what.labelKind, labelName: r.what.name, mentionType: r.what.mentionType }
            : { projectId: r.what.projectId, folderId: r.what.folderId }),
        }).onConflictDoNothing().returning({ id: organiseSuggestion.id }))[0]?.id;
      }
      if (id) stored.push({ kind: r.what.kind, id });
      else drop('already_there');
    }
    await audit(tx, ctx, 'suggestions.stored', 'source', src.id, {
      provider: input.provider, model: input.model, previewId: input.previewId, resultId: input.resultId, suggestedByActorId: input.suggestedByActorId,
      stored: stored.map(s => s.id), dropped,
    });
    return { stored, dropped };
  }

  /** Checks one item against the stored text and the workspace; a drop reason, or what to store. */
  private async resolve(
    tx: Exec, ctx: RequestContext, sourceId: string, item: SuggestionItem,
    passages: Map<string, typeof sourcePassage.$inferSelect>, texts: Map<string, string>,
  ): Promise<Resolved | SuggestionDropReason> {
    let what: Wanted;
    if (item.what.kind === 'label') {
      if (!UUID.test(item.what.labelId)) return 'unknown_ref';
      const found = await this.follow(tx, ctx, item.what.labelId);
      if (!found || found.archivedAt) return 'unknown_ref';
      what = { kind: 'label', label: found };
    } else if (item.what.kind === 'new_label') {
      const name = item.what.name.trim();
      const labelKind = item.what.labelKind;
      if (labelKind !== 'tag' && labelKind !== 'mention') return 'bad_new_label';
      if (!name || name.length > SUGGESTION_NEW_LABEL_MAX_CHARS || LINE_BREAK.test(name)) return 'bad_new_label';
      const mentionType = labelKind === 'mention' ? item.what.mentionType : null;
      if (labelKind === 'mention' && !(mentionType && MENTION_TYPES.has(mentionType))) return 'bad_new_label';
      // A name the vocabulary already has (or a synonym of one) is a suggestion of that label (§6).
      const existing = await this.byName(tx, ctx, labelKind, name);
      what = existing && !existing.archivedAt
        ? { kind: 'label', label: existing }
        : { kind: 'new_label', labelKind, name, mentionType: mentionType as MentionType | null };
    } else {
      if (item.on !== 'source') return 'not_allowed_here';
      if ('folderId' in item.what) {
        if (!UUID.test(item.what.folderId)) return 'unknown_ref';
        const row = (await tx.select({ id: folder.id, archivedAt: project.archivedAt }).from(folder).innerJoin(project, eq(project.id, folder.projectId))
          .where(and(eq(folder.id, item.what.folderId), eq(folder.workspaceId, ctx.workspace.id))))[0];
        if (!row || row.archivedAt) return 'unknown_ref';
        what = { kind: 'filing', projectId: null, folderId: row.id };
      } else {
        if (!UUID.test(item.what.projectId)) return 'unknown_ref';
        const row = (await tx.select({ id: project.id, archivedAt: project.archivedAt }).from(project)
          .where(and(eq(project.id, item.what.projectId), eq(project.workspaceId, ctx.workspace.id))))[0];
        if (!row || row.archivedAt) return 'unknown_ref';
        what = { kind: 'filing', projectId: row.id, folderId: null };
      }
    }
    const passage = passages.get(item.passageId);
    if (!passage) return 'not_allowed_here';
    if (item.on !== 'source' && item.on !== 'passage') return 'not_allowed_here';
    // The quote's first occurrence in the passage is the evidence; it must equal the revision's text there.
    const quote = item.quote;
    const at = quote && quote.length <= QUOTE_MAX_CHARS ? passage.contentText.indexOf(quote) : -1;
    if (at < 0) return 'quote_not_found';
    const evidence = { revisionId: passage.revisionId, startChar: passage.startChar + at, endChar: passage.startChar + at + quote.length };
    if (!texts.has(passage.revisionId)) {
      const revision = (await tx.select({ text: sourceRevision.contentText }).from(sourceRevision)
        .where(and(eq(sourceRevision.id, passage.revisionId), eq(sourceRevision.sourceId, sourceId))))[0];
      texts.set(passage.revisionId, revision?.text ?? '');
    }
    if (texts.get(passage.revisionId)!.slice(evidence.startChar, evidence.endChar) !== quote) return 'quote_not_found';
    const subject: Subject = item.on === 'passage'
      ? {
        target: 'passage', revisionId: passage.revisionId, startChar: passage.startChar, endChar: passage.endChar, passageSha256: passage.normalisedSha256,
        targetKey: `passage:${passage.revisionId}:${passage.startChar}:${passage.endChar}`, subjectKey: `passage:${sourceId}:${passage.normalisedSha256}`,
      }
      : { target: 'source', revisionId: null, startChar: null, endChar: null, passageSha256: null, targetKey: `source:${sourceId}`, subjectKey: `source:${sourceId}` };
    const confidence = Number.isFinite(item.confidence) ? Math.min(1, Math.max(0, item.confidence)) : 0;
    return { key: matchKeyOf(what, subject), what, subject, evidence, confidence };
  }

  /** A label by id in this workspace, followed through merges to the label it went into; null when unknown. */
  private async follow(exec: Exec, ctx: RequestContext, id: string): Promise<LabelRow | null> {
    let row = (await exec.select().from(label).where(and(eq(label.id, id), eq(label.workspaceId, ctx.workspace.id))))[0];
    for (let steps = 0; row?.mergedIntoLabelId && steps < 100; steps++) {
      row = (await exec.select().from(label).where(eq(label.id, row.mergedIntoLabelId)))[0];
    }
    return row ?? null;
  }

  /**
   * The label a name stands for (ADR-0021 §6, §7): among labels not archived of the kind (a tag's also topics, for
   * promotions), the one with that name, else the one with that synonym, ignoring case; the same kind first. Followed
   * through merges; the label it leads to may be archived (the caller decides). Null when none.
   */
  private async byName(exec: Exec, ctx: RequestContext, kind: LabelKind, name: string): Promise<LabelRow | null> {
    const rows = await exec.select().from(label).where(and(
      eq(label.workspaceId, ctx.workspace.id), inArray(label.kind, kindsFor(kind)), isNull(label.archivedAt),
      sql`(lower(${label.name}) = lower(${name}) OR EXISTS (SELECT 1 FROM unnest(${label.synonyms}) s WHERE lower(s) = lower(${name})))`,
    ));
    const score = (r: LabelRow) => (r.kind === kind ? 0 : 2) + (lower(r.name) === lower(name) ? 0 : 1) + (r.mergedIntoLabelId ? 4 : 0);
    rows.sort((a, b) => score(a) - score(b) || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    return rows[0] ? this.follow(exec, ctx, rows[0].id) : null;
  }

  /**
   * Every state "the same suggestion" of an existing label is in on this subject (§7): an assignment of the label on
   * the same target; on a passage, also on any passage of the source with the same text (by its normalised hash);
   * and a new-label suggestion on the same subject whose name, ignoring case, is the label's name or a synonym (a tag's
   * for a topic, promotions followed), or whose confirming led to this label.
   */
  private async labelSeen(tx: Exec, ctx: RequestContext, sourceId: string, lab: LabelRow, subject: Subject): Promise<string[]> {
    const states: string[] = [];
    const same = await tx.select({ state: labelAssignment.state }).from(labelAssignment)
      .where(and(eq(labelAssignment.labelId, lab.id), eq(labelAssignment.targetKey, subject.targetKey)));
    states.push(...same.map(r => r.state));
    if (subject.passageSha256) {
      const rows = await tx.execute<{ state: string }>(sql`SELECT la.state FROM label_assignment la
        WHERE la.label_id = ${lab.id} AND la.source_id = ${sourceId} AND la.target = 'passage'
          AND (la.passage_sha256 = ${subject.passageSha256} OR EXISTS (SELECT 1 FROM source_passage sp WHERE sp.revision_id = la.revision_id
            AND sp.start_char = la.start_char AND sp.end_char = la.end_char AND sp.normalised_sha256 = ${subject.passageSha256}))`);
      states.push(...rows.rows.map(r => r.state));
    }
    const names = [lab.name, ...lab.synonyms].map(lower);
    const newKinds = lab.kind === 'mention' ? ['mention'] : ['tag'];
    const rows = await tx.execute<{ state: string }>(sql`SELECT os.state FROM organise_suggestion os
      WHERE os.workspace_id = ${ctx.workspace.id} AND os.kind = 'new_label' AND os.source_id = ${sourceId} AND os.target = ${subject.target}
        AND ${subject.passageSha256 ? sql`os.passage_sha256 = ${subject.passageSha256}` : sql`true`}
        AND ((os.label_kind::text IN (${sql.join(newKinds.map(k => sql`${k}`), sql`, `)})
              AND lower(os.label_name) IN (${sql.join(names.map(n => sql`${n}`), sql`, `)}))
          OR os.result_label_id = ${lab.id})`);
    states.push(...rows.rows.map(r => r.state));
    return states;
  }

  /** The states of the suggestion with this match key (a new label or a filing on this subject), if any. */
  private async statesOf(tx: Exec, ctx: RequestContext, matchKey: string): Promise<string[]> {
    return (await tx.select({ state: organiseSuggestion.state }).from(organiseSuggestion)
      .where(and(eq(organiseSuggestion.workspaceId, ctx.workspace.id), eq(organiseSuggestion.matchKey, matchKey)))).map(r => r.state);
  }

  /** A filing suggested before in any state, or a source already filed there (a person, a rule or an earlier confirm). */
  private async filingSeen(tx: Exec, ctx: RequestContext, sourceId: string, r: Resolved): Promise<string[]> {
    const states = await this.statesOf(tx, ctx, r.key);
    if (r.what.kind !== 'filing') return states;
    const filed = r.what.folderId
      ? await tx.select({ id: folderSource.sourceId }).from(folderSource).where(and(eq(folderSource.folderId, r.what.folderId), eq(folderSource.sourceId, sourceId)))
      : await tx.select({ id: sourceProject.sourceId }).from(sourceProject).where(and(eq(sourceProject.projectId, r.what.projectId!), eq(sourceProject.sourceId, sourceId)));
    if (filed.length) states.push('confirmed');
    return states;
  }

  // ----- listing -------------------------------------------------------------------------------------

  /**
   * Suggestions of all three kinds, newest first (ADR-0021 §11). A `label` is an assignment an AI or an owner token
   * suggested (`made_by` `ai` or `agent`), in the state asked. `ai` (#18): suggestions on a never-send source or record
   * are left out and counted, as for assignments.
   */
  /** The names of who made, asked for and decided these suggestions (`include=actors`), in one query. */
  async namedActors(ctx: RequestContext, items: readonly SuggestionsResponse['items'][number][]): Promise<Array<{ id: string; displayName: string }>> {
    const named = new Set<string>();
    for (const s of items) for (const a of [s.madeByActorId, s.requestedByActorId, s.decidedByActorId]) if (a) named.add(a);
    if (!named.size) return [];
    return this.db.orm.select({ id: actor.id, displayName: actor.displayName }).from(actor)
      .where(and(eq(actor.workspaceId, ctx.workspace.id), inArray(actor.id, [...named])));
  }

  async list(ctx: RequestContext, query: z.output<typeof ListSuggestionsQuery>, ai = false): Promise<SuggestionsResponse & { withheld: number }> {
    requireCapability(ctx.actor, 'read');
    const ws = ctx.workspace.id;
    const labels: SQL[] = [sql`la.workspace_id = ${ws}`, sql`la.made_by IN ('ai', 'agent')`, sql`la.state = ${query.state}`];
    const others: SQL[] = [sql`os.workspace_id = ${ws}`, sql`os.state = ${query.state}`];
    if (query.kind && query.kind !== 'label') others.push(sql`os.kind = ${query.kind}`);
    if (query.sourceId) {
      labels.push(sql`la.source_id = ${query.sourceId}`);
      others.push(sql`os.source_id = ${query.sourceId}`);
    }
    if (query.folderId) {
      labels.push(sql`la.source_id IN (SELECT source_id FROM folder_source WHERE folder_id = ${query.folderId})`);
      others.push(sql`(os.source_id IN (SELECT source_id FROM folder_source WHERE folder_id = ${query.folderId}) OR os.folder_id = ${query.folderId})`);
    }
    if (query.projectId) {
      labels.push(sql`la.source_id IN (SELECT source_id FROM source_project WHERE project_id = ${query.projectId})`);
      others.push(sql`(os.source_id IN (SELECT source_id FROM source_project WHERE project_id = ${query.projectId}) OR os.project_id = ${query.projectId}
        OR os.folder_id IN (SELECT id FROM folder WHERE project_id = ${query.projectId}))`);
    }
    if (query.labelId) {
      labels.push(sql`la.label_id = ${query.labelId}`);
      others.push(sql`os.result_label_id = ${query.labelId}`);
    }
    if (query.jobId) {
      // ADR-0021 §9: an organising run keeps each request's preview id in its job's result; what those requests stored.
      const previews = sql`SELECT (r->>'previewId')::uuid FROM job j
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(j.result->'sources', '[]'::jsonb)) s
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(s->'requests', '[]'::jsonb)) r
        WHERE j.id = ${query.jobId} AND j.workspace_id = ${ws} AND j.kind = ${ORGANISE_RUN_JOB_KIND}`;
      labels.push(sql`la.ai_preview_id IN (${previews})`);
      others.push(sql`os.ai_preview_id IN (${previews})`);
    }
    const neverSendLabel = sql`(EXISTS (SELECT 1 FROM source s WHERE s.id = la.source_id AND NOT s.ai_allowed)
      OR EXISTS (SELECT 1 FROM record r WHERE r.id = la.record_id AND NOT r.ai_allowed))`;
    const neverSendOther = sql`EXISTS (SELECT 1 FROM source s WHERE s.id = os.source_id AND NOT s.ai_allowed)`;
    const union = (withheld: boolean) => {
      const parts: SQL[] = [];
      const pick = (never: SQL) => (!ai ? sql`true` : withheld ? never : sql`NOT ${never}`);
      if (!query.kind || query.kind === 'label') {
        parts.push(sql`SELECT 'label'::text AS kind, la.id, la.created_at FROM label_assignment la WHERE ${sql.join(labels, sql` AND `)} AND ${pick(neverSendLabel)}`);
      }
      if (query.kind !== 'label') {
        parts.push(sql`SELECT os.kind::text AS kind, os.id, os.created_at FROM organise_suggestion os WHERE ${sql.join(others, sql` AND `)} AND ${pick(neverSendOther)}`);
      }
      return sql.join(parts, sql` UNION ALL `);
    };
    const page = await this.db.orm.execute<{ kind: SuggestionKind; id: string }>(sql`SELECT u.kind, u.id FROM (${union(false)}) u
      ORDER BY u.created_at DESC, u.id DESC LIMIT ${query.limit} OFFSET ${query.offset}`);
    const total = await this.db.orm.execute<{ n: string }>(sql`SELECT count(*) AS n FROM (${union(false)}) u`);
    const withheld = ai ? Number((await this.db.orm.execute<{ n: string }>(sql`SELECT count(*) AS n FROM (${union(true)}) u`)).rows[0]?.n ?? 0) : 0;
    const items = await this.viewsOf(this.db.orm, page.rows.map(r => ({ kind: r.kind, id: r.id })));
    return { items, total: Number(total.rows[0]?.n ?? 0), withheld };
  }

  /**
   * How many suggestions wait for each of these sources (state `suggested`), counted as `list` counts them with
   * `sourceId`, for every source in one query (project API rules: no call per row). A source with none is left out.
   */
  async waitingBySource(ctx: RequestContext, sourceIds: readonly string[]): Promise<Map<string, number>> {
    requireCapability(ctx.actor, 'read');
    if (!sourceIds.length) return new Map();
    const ws = ctx.workspace.id;
    const ids = sql.join(sourceIds.map(id => sql`${id}::uuid`), sql`, `);
    const rows = await this.db.orm.execute<{ source_id: string; n: string }>(sql`SELECT u.source_id, count(*) AS n FROM (
        SELECT la.source_id FROM label_assignment la WHERE la.workspace_id = ${ws} AND la.made_by IN ('ai', 'agent') AND la.state = 'suggested' AND la.source_id IN (${ids})
        UNION ALL
        SELECT os.source_id FROM organise_suggestion os WHERE os.workspace_id = ${ws} AND os.state = 'suggested' AND os.source_id IN (${ids})
      ) u GROUP BY u.source_id`);
    return new Map(rows.rows.map(r => [r.source_id, Number(r.n)]));
  }

  /** Views in the order given; ids that no longer exist are left out. */
  private async viewsOf(exec: Exec, refs: Array<{ kind: SuggestionKind; id: string }>): Promise<SuggestionView[]> {
    const assignmentIds = refs.filter(r => r.kind === 'label').map(r => r.id);
    const suggestionIds = refs.filter(r => r.kind !== 'label').map(r => r.id);
    const assignments = assignmentIds.length ? await exec.select().from(labelAssignment).where(inArray(labelAssignment.id, assignmentIds)) : [];
    const suggestions = suggestionIds.length ? await exec.select().from(organiseSuggestion).where(inArray(organiseSuggestion.id, suggestionIds)) : [];
    const views = new Map((await this.views(exec, assignments, suggestions)).map(v => [`${v.kind === 'label' ? 'a' : 's'}:${v.id}`, v]));
    return refs.map(r => views.get(`${r.kind === 'label' ? 'a' : 's'}:${r.id}`)).filter((v): v is SuggestionView => !!v);
  }

  private async views(exec: Exec, assignments: AssignmentRow[], suggestions: SuggestionRow[]): Promise<SuggestionView[]> {
    const sourceIds = [...new Set([...assignments.map(a => a.sourceId), ...suggestions.map(s => s.sourceId)].filter((id): id is string => !!id))];
    const titles = new Map(sourceIds.length
      ? (await exec.select({ id: source.id, title: source.title }).from(source).where(inArray(source.id, sourceIds))).map(s => [s.id, s.title])
      : []);
    const labelIds = [...new Set([...assignments.map(a => a.labelId), ...suggestions.map(s => s.resultLabelId)].filter((id): id is string => !!id))];
    const labels = new Map(labelIds.length
      ? (await exec.select({ id: label.id, kind: label.kind, name: label.name }).from(label).where(inArray(label.id, labelIds))).map(l => [l.id, l])
      : []);
    const quotes = await this.quotes(exec, [...assignments, ...suggestions]);
    const filings = await this.filings(exec, suggestions);
    const ai = (r: AssignmentRow | SuggestionRow) => (r.aiProvider
      ? { provider: r.aiProvider as AiProvider, model: r.aiModel ?? '', previewId: r.aiPreviewId, resultId: r.aiResultId }
      : null);
    const evidence = (r: AssignmentRow | SuggestionRow) => (r.evidenceRevisionId
      ? { revisionId: r.evidenceRevisionId, startChar: r.evidenceStartChar!, endChar: r.evidenceEndChar!, quote: quotes.get(r.id) ?? null }
      : null);
    const of = (id: string | null) => (id ? { id, title: titles.get(id) ?? '' } : null);
    return [
      ...assignments.map((a): SuggestionView => ({
        kind: 'label', id: a.id, state: a.state, target: a.target, source: of(a.sourceId), recordId: a.recordId, revisionId: a.revisionId,
        startChar: a.startChar, endChar: a.endChar, passageSha256: a.passageSha256, label: labels.get(a.labelId) ?? null, newLabel: null, filing: null,
        madeBy: a.madeBy, madeByActorId: a.madeByActorId, requestedByActorId: a.requestedByActorId, ai: ai(a), confidence: a.confidence, evidence: evidence(a),
        resultAssignmentId: null, createdAt: iso(a.createdAt), decidedAt: iso(a.decidedAt), decidedByActorId: a.decidedByActorId,
      })),
      ...suggestions.map((s): SuggestionView => ({
        kind: s.kind, id: s.id, state: s.state, target: s.target, source: of(s.sourceId), recordId: null, revisionId: s.revisionId,
        startChar: s.startChar, endChar: s.endChar, passageSha256: s.passageSha256,
        label: s.resultLabelId ? labels.get(s.resultLabelId) ?? null : null,
        newLabel: s.kind === 'new_label' ? { kind: s.labelKind as 'tag' | 'mention', name: s.labelName ?? '', mentionType: s.mentionType } : null,
        filing: filings.get(s.id) ?? null, madeBy: 'ai', madeByActorId: s.madeByActorId, requestedByActorId: s.createdByActorId, ai: ai(s),
        confidence: s.confidence, evidence: evidence(s), resultAssignmentId: s.resultAssignmentId, createdAt: iso(s.createdAt), decidedAt: iso(s.decidedAt),
        decidedByActorId: s.decidedByActorId,
      })),
    ];
  }

  /**
   * The text of each evidence span, keyed by row id: from the indexed passage that holds it, else from the revision
   * (passages are rebuilt after a restore). Offsets are UTF-16 code units, so the text is cut here, not in SQL.
   */
  private async quotes(exec: Exec, rows: Array<AssignmentRow | SuggestionRow>): Promise<Map<string, string>> {
    const spans = rows.filter(r => r.evidenceRevisionId).map(r => ({ id: r.id, revisionId: r.evidenceRevisionId!, start: r.evidenceStartChar!, end: r.evidenceEndChar! }));
    const out = new Map<string, string>();
    if (!spans.length) return out;
    const values = sql.join(spans.map(s => sql`(${s.id}::uuid, ${s.revisionId}::uuid, ${s.start}::int, ${s.end}::int)`), sql`, `);
    const found = await exec.execute<{ id: string; start_char: number; content_text: string }>(sql`SELECT v.id, p.start_char, p.content_text
      FROM (VALUES ${values}) AS v(id, revision_id, s, e)
      JOIN LATERAL (SELECT sp.start_char, sp.content_text FROM source_passage sp
        WHERE sp.revision_id = v.revision_id AND sp.start_char <= v.s AND sp.end_char >= v.e ORDER BY sp.start_char LIMIT 1) p ON true`);
    const byId = new Map(spans.map(s => [s.id, s]));
    for (const row of found.rows) {
      const span = byId.get(row.id)!;
      out.set(row.id, row.content_text.slice(span.start - row.start_char, span.end - row.start_char));
    }
    const missing = spans.filter(s => !out.has(s.id));
    const revisionIds = [...new Set(missing.map(s => s.revisionId))];
    if (revisionIds.length) {
      const texts = new Map((await exec.select({ id: sourceRevision.id, text: sourceRevision.contentText }).from(sourceRevision)
        .where(inArray(sourceRevision.id, revisionIds))).map(r => [r.id, r.text]));
      for (const s of missing) {
        const text = texts.get(s.revisionId);
        if (text !== undefined) out.set(s.id, text.slice(s.start, s.end));
      }
    }
    return out;
  }

  /** Each filing suggestion's project, folder path and never-send setting. */
  private async filings(exec: Exec, rows: SuggestionRow[]): Promise<Map<string, NonNullable<SuggestionView['filing']>>> {
    const out = new Map<string, NonNullable<SuggestionView['filing']>>();
    const filing = rows.filter(r => r.kind === 'filing');
    if (!filing.length) return out;
    const workspaceId = filing[0]!.workspaceId;
    const folders = filing.some(r => r.folderId) ? await exec.select().from(folder).where(eq(folder.workspaceId, workspaceId)) : [];
    const folderById = new Map(folders.map(f => [f.id, f]));
    const projectIds = [...new Set(filing.map(r => r.projectId ?? folderById.get(r.folderId!)?.projectId).filter((id): id is string => !!id))];
    const projects = new Map(projectIds.length
      ? (await exec.select({ id: project.id, name: project.name, neverSend: project.neverSendDefault }).from(project).where(inArray(project.id, projectIds))).map(p => [p.id, p])
      : []);
    for (const r of filing) {
      const path: string[] = [];
      let projectId = r.projectId;
      if (r.folderId) {
        for (let at = folderById.get(r.folderId), steps = 0; at && steps < 1000; steps++) {
          path.unshift(at.name);
          projectId = at.projectId;
          at = at.parentFolderId ? folderById.get(at.parentFolderId) : undefined;
        }
      }
      const proj = projectId ? projects.get(projectId) : undefined;
      if (!proj) continue;
      out.set(r.id, { projectId: proj.id, folderId: r.folderId, path: [proj.name, ...path], neverSend: proj.neverSend });
    }
    return out;
  }

  // ----- deciding ------------------------------------------------------------------------------------

  /** `PATCH /v1/suggestions/:id`: a person with authority decides one new label or filing. */
  async decide(ctx: RequestContext, id: string, state: 'confirmed' | 'rejected'): Promise<SuggestionView> {
    requireCapability(ctx.actor, 'confirm');
    await this.db.orm.transaction(tx => this.decideSuggestionIn(tx, ctx, id, state));
    const [view] = await this.viewsOf(this.db.orm, [{ kind: 'new_label', id }]);
    if (!view) throw notFound('Suggestion');
    return view;
  }

  /**
   * `POST /v1/suggestions/decide`: up to SUGGESTIONS_MAX_DECISIONS decisions in one transaction, each in its own
   * savepoint, so one that is no longer possible (gone, archived, decided the other way) never stops the others.
   */
  async decideMany(ctx: RequestContext, decisions: SuggestionDecision[]): Promise<DecideSuggestionsResponse> {
    requireCapability(ctx.actor, 'confirm');
    const outcomes = await this.db.orm.transaction(async tx => {
      const out: Array<Omit<SuggestionDecisionResult, 'suggestion'>> = [];
      for (const d of decisions) {
        try {
          const done = await tx.transaction(sp => (d.kind === 'assignment'
            ? this.decideAssignmentIn(sp, ctx, d.id, d.state)
            : this.decideSuggestionIn(sp, ctx, d.id, d.state)));
          out.push({ kind: d.kind, id: d.id, outcome: done.changed ? d.state : 'unchanged', reason: null, tightened: done.tightened });
        } catch (error) {
          if (!(error instanceof AppError) || !NOT_POSSIBLE.has(error.code)) throw error;
          out.push({ kind: d.kind, id: d.id, outcome: 'not_possible', reason: error.code as SuggestionNotPossibleReason, tightened: 0 });
        }
      }
      return out;
    });
    const views = await this.viewsOf(this.db.orm, outcomes.map(o => ({ kind: o.kind === 'assignment' ? 'label' : 'new_label', id: o.id })));
    const byId = new Map(views.map(v => [`${v.kind === 'label' ? 'assignment' : 'suggestion'}:${v.id}`, v]));
    return { results: outcomes.map(o => ({ ...o, suggestion: byId.get(`${o.kind}:${o.id}`) ?? null })) };
  }

  private async decideAssignmentIn(tx: Exec, ctx: RequestContext, id: string, state: 'confirmed' | 'rejected') {
    const { before } = await this.labels.decideIn(tx, ctx, id, state);
    return { changed: before.state !== state, tightened: 0 };
  }

  /**
   * Decides one new label or filing (ADR-0021 §7). Rejecting marks it rejected. Confirming a filing files the source
   * through the one filing path (a never-send project tightens it); confirming a new label creates it as the person
   * (or uses the label of that kind and name that exists by then) and attaches it confirmed, still attributed to the
   * AI assistant actor that suggested it. A new label or filing is decided once.
   */
  private async decideSuggestionIn(tx: Exec, ctx: RequestContext, id: string, state: 'confirmed' | 'rejected'): Promise<{ changed: boolean; tightened: number }> {
    requireCapability(ctx.actor, 'confirm');
    const row = (await tx.select().from(organiseSuggestion)
      .where(and(eq(organiseSuggestion.id, id), eq(organiseSuggestion.workspaceId, ctx.workspace.id))).for('update'))[0];
    if (!row) throw notFound('Suggestion');
    if (row.state === state) return { changed: false, tightened: 0 };
    if (row.state !== 'suggested') {
      throw conflict('suggestion_decided', `This suggestion was already ${row.state}; a new label or a filing is decided once`, { state: row.state });
    }
    const decided = { state, decidedAt: new Date(), decidedByActorId: ctx.actor.id };
    const details = { kind: row.kind, sourceId: row.sourceId, suggestedByActorId: row.madeByActorId, requestedByActorId: row.createdByActorId };
    if (state === 'rejected') {
      await tx.update(organiseSuggestion).set(decided).where(eq(organiseSuggestion.id, id));
      await audit(tx, ctx, 'suggestion.rejected', 'organise_suggestion', id, details);
      return { changed: true, tightened: 0 };
    }
    if (row.kind === 'filing') {
      const { tightened } = await this.organise.fileIn(tx, ctx, {
        sourceIds: [row.sourceId], ...(row.folderId ? { folderId: row.folderId } : { projectId: row.projectId! }), home: false,
      });
      await tx.update(organiseSuggestion).set(decided).where(eq(organiseSuggestion.id, id));
      await audit(tx, ctx, 'suggestion.confirmed', 'organise_suggestion', id, { ...details, projectId: row.projectId, folderId: row.folderId, tightened });
      return { changed: true, tightened };
    }

    // A new tag or mention: the confirming person creates it, unless a label of that kind and name exists by then.
    requireCapability(ctx.actor, 'propose');
    const kind = row.labelKind as 'tag' | 'mention';
    const name = row.labelName ?? '';
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.labels:${ctx.workspace.id}`}))`);
    let lab = await this.byName(tx, ctx, kind, name);
    if (lab?.archivedAt) throw conflict('label_archived', `The ${lab.kind} “${lab.name}” this name leads to is archived`, { labelId: lab.id });
    const created = !lab;
    lab ??= await this.labels.createIn(tx, ctx, {
      kind, name, description: '', parentLabelId: null, synonyms: [], mentionType: row.mentionType ?? undefined, url: undefined,
    }, { cause: 'ai_suggestion', suggestionId: id });
    const targetKey = row.target === 'passage' ? `passage:${row.revisionId}:${row.startChar}:${row.endChar}` : `source:${row.sourceId}`;
    const existing = (await tx.select().from(labelAssignment)
      .where(and(eq(labelAssignment.labelId, lab.id), eq(labelAssignment.targetKey, targetKey))).for('update'))[0];
    let assignmentId: string;
    if (existing) {
      if (existing.state !== 'confirmed') await tx.update(labelAssignment).set(decided).where(eq(labelAssignment.id, existing.id));
      assignmentId = existing.id;
    } else {
      assignmentId = (await tx.insert(labelAssignment).values({
        id: newId(), workspaceId: ctx.workspace.id, labelId: lab.id, target: row.target, sourceId: row.sourceId, revisionId: row.revisionId,
        startChar: row.startChar, endChar: row.endChar, targetKey, passageSha256: row.passageSha256, madeBy: 'ai', madeByActorId: row.madeByActorId,
        requestedByActorId: row.createdByActorId, aiProvider: row.aiProvider, aiModel: row.aiModel, aiPreviewId: row.aiPreviewId, aiResultId: row.aiResultId,
        confidence: row.confidence, evidenceRevisionId: row.evidenceRevisionId, evidenceStartChar: row.evidenceStartChar, evidenceEndChar: row.evidenceEndChar,
        ...decided,
      }).returning({ id: labelAssignment.id }))[0]!.id;
    }
    await tx.update(organiseSuggestion).set({ ...decided, resultLabelId: lab.id, resultAssignmentId: assignmentId }).where(eq(organiseSuggestion.id, id));
    await audit(tx, ctx, 'suggestion.confirmed', 'organise_suggestion', id, { ...details, labelId: lab.id, labelCreated: created, assignmentId });
    return { changed: true, tightened: 0 };
  }
}
