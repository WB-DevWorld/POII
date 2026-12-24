// Labels and assignments (ADR-0015 §6). Topics form one shared tree with synonyms and can be exported as SKOS; tags
// are personal labels that can be merged and promoted to a topic; mentions name people, apps, technologies,
// organisations, links and publications. Assignments attach a label to a source, a passage or a record: a person
// with authority attaches (confirmed), an owner token suggests, a rule attaches by rule. Only a person with authority
// (the owner or an approver) decides suggestions; merging and archiving labels are the owner's (`manage_organising`,
// ADR-0016). A rejected suggestion stays, so it does not come back. Nothing here changes a source, a revision or a
// record.
import { Inject, Injectable } from '@nestjs/common';
import type {
  AssignmentView, AssignmentWithTarget, CreateAssignmentRequest, CreateLabelRequest, DecideAssignmentRequest, LabelView, ListAssignmentsQuery, ListLabelsQuery,
  UpdateLabelRequest,
} from '@poii/contracts';
import { and, asc, count, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { can, requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { label, labelAssignment, organiseRule, record, source, sourceRevision } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { loadEvidence, toSummaries } from '../records/records.repository.js';

/** How many revisions (for passages' words) and records `include=targets` looks up. */
const TARGET_LOOKUPS = 100;

/** A passage's own words as a short excerpt: spaces folded, at most `max` characters, cut at a word (as the web did). */
export function excerptOf(text: string, start: number, end: number, max = 160): string {
  const flat = text.slice(Math.max(0, start), Math.max(start, end)).replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trim()}…`;
}

type LabelRow = typeof label.$inferSelect;
type AssignmentRow = typeof labelAssignment.$inferSelect;
type Target = z.output<typeof CreateAssignmentRequest>['target'];

/** Turtle string literal: backslash, quote and line breaks escaped. */
const turtle = (value: string) => `"${value.replace(/[\\"\n\r\t]/g, c => ({ '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t' })[c]!)}"`;

@Injectable()
export class LabelsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  // ----- labels --------------------------------------------------------------------------------------

  private async views(exec: Exec, rows: LabelRow[]): Promise<LabelView[]> {
    if (!rows.length) return [];
    const tallies = await exec.select({
      id: labelAssignment.labelId,
      confirmed: sql<number>`count(*) filter (where ${labelAssignment.state} = 'confirmed')`,
      suggested: sql<number>`count(*) filter (where ${labelAssignment.state} = 'suggested')`,
    }).from(labelAssignment).where(inArray(labelAssignment.labelId, rows.map(r => r.id))).groupBy(labelAssignment.labelId);
    const by = new Map(tallies.map(t => [t.id, t]));
    return rows.map(r => ({
      id: r.id, kind: r.kind, name: r.name, description: r.description, parentLabelId: r.parentLabelId, synonyms: r.synonyms,
      mentionType: r.mentionType, url: r.url, mergedIntoLabelId: r.mergedIntoLabelId,
      assignmentCount: Number(by.get(r.id)?.confirmed ?? 0), suggestionCount: Number(by.get(r.id)?.suggested ?? 0),
      createdAt: iso(r.createdAt), archivedAt: iso(r.archivedAt),
    }));
  }

  private async find(exec: Exec, ctx: RequestContext, id: string, lock = false): Promise<LabelRow> {
    const query = exec.select().from(label).where(and(eq(label.id, id), eq(label.workspaceId, ctx.workspace.id)));
    const row = (await (lock ? query.for('update') : query))[0];
    if (!row) throw notFound('Label');
    return row;
  }

  /** A label that can take new assignments or children: not merged away, not archived. */
  private async usable(exec: Exec, ctx: RequestContext, id: string): Promise<LabelRow> {
    const row = await this.find(exec, ctx, id);
    if (row.mergedIntoLabelId) throw conflict('label_merged', 'This label was merged into another one', { into: row.mergedIntoLabelId });
    if (row.archivedAt) throw conflict('label_archived', 'This label is archived');
    return row;
  }

  /**
   * A name is taken by a label of the same kind that is not archived, merged ones included: a merged label keeps its
   * name (it is a synonym of the label it went into, which `details.labelId` names). So two labels that are not
   * archived never share a name, and a restore, which links merges last, never meets two at once.
   */
  private async assertNameFree(exec: Exec, ctx: RequestContext, kind: LabelRow['kind'], name: string, except?: string) {
    const clash = (await exec.select({ id: label.id, into: label.mergedIntoLabelId }).from(label).where(and(
      eq(label.workspaceId, ctx.workspace.id), eq(label.kind, kind), isNull(label.archivedAt),
      sql`lower(${label.name}) = lower(${name})`, except ? sql`${label.id} <> ${except}` : undefined,
    )))[0];
    if (clash?.into) {
      throw conflict('label_name_taken', `“${name}” was merged into another ${kind}; use that one`, { labelId: clash.into, mergedLabelId: clash.id });
    }
    if (clash) throw conflict('label_name_taken', `A ${kind} named “${name}” already exists`, { labelId: clash.id });
  }

  /** Walks up from `parentId`: meeting `id` means `id` would end up under itself. */
  private async assertNotUnder(exec: Exec, id: string, parentId: string) {
    for (let at: string | null = parentId, steps = 0; at; steps++) {
      if (at === id || steps > 10_000) throw conflict('label_cycle', 'A topic cannot sit under itself or under one of its own narrower topics');
      at = (await exec.select({ p: label.parentLabelId }).from(label).where(eq(label.id, at)))[0]?.p ?? null;
    }
  }

  async list(ctx: RequestContext, query: z.output<typeof ListLabelsQuery>): Promise<LabelView[]> {
    requireCapability(ctx.actor, 'read');
    if (query.ids) {
      // By id: as GET /v1/labels/:id gives each, archived and merged ones included.
      const rows = await this.db.orm.select().from(label).where(and(eq(label.workspaceId, ctx.workspace.id), inArray(label.id, query.ids)))
        .orderBy(asc(sql`lower(${label.name})`), asc(label.id));
      return this.views(this.db.orm, rows);
    }
    const conditions: Array<SQL | undefined> = [eq(label.workspaceId, ctx.workspace.id), isNull(label.mergedIntoLabelId)];
    if (query.archived !== 'true') conditions.push(isNull(label.archivedAt));
    if (query.kind) conditions.push(eq(label.kind, query.kind));
    if (query.q) {
      const like = `%${query.q.replace(/[\\%_]/g, c => `\\${c}`)}%`;
      conditions.push(sql`(${label.name} ILIKE ${like} OR EXISTS (SELECT 1 FROM unnest(${label.synonyms}) s WHERE s ILIKE ${like}))`);
    }
    const used = sql`(SELECT count(*) FROM ${labelAssignment} WHERE ${labelAssignment.labelId} = ${label.id} AND ${labelAssignment.state} = 'confirmed')`;
    const rows = await this.db.orm.select().from(label).where(and(...conditions))
      .orderBy(...(query.order === 'used' ? [sql`${used} DESC`] : []), asc(sql`lower(${label.name})`), asc(label.id)).limit(query.limit);
    const have = new Set(rows.map(r => r.id));
    if (query.include?.includes('rules')) {
      const named = await this.db.orm.select().from(label).where(and(eq(label.workspaceId, ctx.workspace.id),
        sql`${label.id}::text IN (SELECT ${organiseRule.action}->>'labelId' FROM ${organiseRule} WHERE ${organiseRule.workspaceId} = ${ctx.workspace.id})`))
        .orderBy(asc(sql`lower(${label.name})`), asc(label.id));
      for (const r of named) if (!have.has(r.id)) { have.add(r.id); rows.push(r); }
    }
    if (query.include?.includes('ancestors')) {
      // The broader topics not listed yet, a level at a time (a topic tree is shallow; at most 10 levels are followed).
      let wanted = [...new Set(rows.map(r => r.parentLabelId).filter((id): id is string => !!id && !have.has(id)))];
      for (let depth = 0; wanted.length && depth < 10; depth++) {
        const parents = await this.db.orm.select().from(label).where(and(eq(label.workspaceId, ctx.workspace.id), inArray(label.id, wanted)));
        for (const p of parents) if (!have.has(p.id)) { have.add(p.id); rows.push(p); }
        wanted = [...new Set(parents.map(r => r.parentLabelId).filter((id): id is string => !!id && !have.has(id)))];
      }
    }
    return this.views(this.db.orm, rows);
  }

  /** Also a merged label, whose `mergedIntoLabelId` leads to where it went. */
  async get(ctx: RequestContext, id: string): Promise<LabelView> {
    requireCapability(ctx.actor, 'read');
    return (await this.views(this.db.orm, [await this.find(this.db.orm, ctx, id)]))[0]!;
  }

  async create(ctx: RequestContext, input: z.output<typeof CreateLabelRequest>): Promise<LabelView> {
    requireCapability(ctx.actor, 'propose');
    const row = await this.db.orm.transaction(tx => this.createIn(tx, ctx, input));
    return (await this.views(this.db.orm, [row]))[0]!;
  }

  /**
   * Creates a label in the caller's transaction, as the request's actor. `cause` goes into the audit event, for example
   * `{ cause: 'ai_suggestion', suggestionId }` when confirming an AI suggestion creates it (ADR-0021 §7).
   */
  async createIn(
    tx: Exec, ctx: RequestContext, input: z.output<typeof CreateLabelRequest>, cause: Record<string, unknown> = {},
  ): Promise<LabelRow> {
    requireCapability(ctx.actor, 'propose');
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.labels:${ctx.workspace.id}`}))`);
    await this.assertNameFree(tx, ctx, input.kind, input.name);
    if (input.parentLabelId) {
      const parent = await this.usable(tx, ctx, input.parentLabelId);
      if (parent.kind !== 'topic') throw badRequest('parent_not_topic', 'A broader topic must be a topic');
    }
    const created = (await tx.insert(label).values({
      id: newId(), workspaceId: ctx.workspace.id, kind: input.kind, name: input.name, description: input.description,
      parentLabelId: input.parentLabelId, synonyms: input.synonyms, mentionType: input.mentionType ?? null, url: input.url ?? null,
      createdByActorId: ctx.actor.id,
    }).returning())[0]!;
    await audit(tx, ctx, 'label.created', 'label', created.id, { kind: input.kind, name: input.name, parentLabelId: input.parentLabelId, ...cause });
    return created;
  }

  /** Rename, describe, add synonyms, move a topic, promote a tag to a topic, archive. */
  async update(ctx: RequestContext, id: string, input: z.output<typeof UpdateLabelRequest>): Promise<LabelView> {
    requireCapability(ctx.actor, 'propose');
    // ADR-0016: archiving or restoring a label is the owner's (manage_organising), as merging is.
    if (input.archived !== undefined) requireCapability(ctx.actor, 'manage_organising');
    const row = await this.db.orm.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.labels:${ctx.workspace.id}`}))`);
      const before = await this.find(tx, ctx, id, true);
      if (before.mergedIntoLabelId) throw conflict('label_merged', 'This label was merged into another one', { into: before.mergedIntoLabelId });
      const kind = input.kind ?? before.kind;
      if (input.kind && before.kind !== 'tag' && before.kind !== 'topic') throw badRequest('label_not_promotable', 'Only a tag can become a topic');
      const name = input.name ?? before.name;
      if (name.toLowerCase() !== before.name.toLowerCase() || kind !== before.kind || (input.archived === false && before.archivedAt)) {
        await this.assertNameFree(tx, ctx, kind, name, id);
      }
      const patch: Partial<typeof label.$inferInsert> = { updatedAt: new Date(), name, kind };
      if (input.description !== undefined) patch.description = input.description;
      if (input.synonyms !== undefined) patch.synonyms = input.synonyms;
      if (input.url !== undefined) patch.url = input.url;
      if (input.archived !== undefined) patch.archivedAt = input.archived ? new Date() : null;
      if (input.parentLabelId !== undefined) {
        if (input.parentLabelId) {
          if (kind !== 'topic') throw badRequest('parent_not_topic', 'Only topics have a broader topic');
          const parent = await this.usable(tx, ctx, input.parentLabelId);
          if (parent.kind !== 'topic') throw badRequest('parent_not_topic', 'A broader topic must be a topic');
          await this.assertNotUnder(tx, id, parent.id);
        }
        patch.parentLabelId = input.parentLabelId;
      }
      const after = (await tx.update(label).set(patch).where(eq(label.id, id)).returning())[0]!;
      await audit(tx, ctx, kind !== before.kind ? 'label.promoted' : 'label.updated', 'label', id, { changes: input });
      return after;
    });
    return (await this.views(this.db.orm, [row]))[0]!;
  }

  /**
   * Merges `id` into `into` (same kind). Assignments move over (where both had one, the confirmed one wins), narrower
   * topics and rules follow, the old name becomes a synonym, and the old id stays valid, leading to the new label.
   */
  async merge(ctx: RequestContext, id: string, into: string): Promise<LabelView> {
    requireCapability(ctx.actor, 'manage_organising');
    if (id === into) throw badRequest('label_merge_self', 'A label cannot be merged into itself');
    const row = await this.db.orm.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.labels:${ctx.workspace.id}`}))`);
      const from = await this.usable(tx, ctx, id);
      const target = await this.usable(tx, ctx, into);
      if (from.kind !== target.kind) throw badRequest('label_kind_mismatch', 'Only labels of the same kind merge; promote the tag to a topic first');
      if (target.parentLabelId) await this.assertNotUnder(tx, from.id, target.parentLabelId);
      // Where both labels are on the same target, the stronger row stays (ADR-0021 §7): confirmed, then rejected, then
      // suggested, so a rejection is never lost to a waiting suggestion. On a tie the target's row stays.
      const strength = (alias: string) => sql.raw(`CASE ${alias}.state WHEN 'confirmed' THEN 3 WHEN 'rejected' THEN 2 ELSE 1 END`);
      await tx.execute(sql`DELETE FROM label_assignment t USING label_assignment f
        WHERE t.label_id = ${target.id} AND f.label_id = ${from.id} AND f.target_key = t.target_key AND ${strength('f')} > ${strength('t')}`);
      await tx.execute(sql`DELETE FROM label_assignment f USING label_assignment t
        WHERE f.label_id = ${from.id} AND t.label_id = ${target.id} AND t.target_key = f.target_key`);
      const moved = (await tx.update(labelAssignment).set({ labelId: target.id }).where(eq(labelAssignment.labelId, from.id)).returning({ id: labelAssignment.id })).length;
      await tx.update(label).set({ parentLabelId: target.id, updatedAt: new Date() }).where(eq(label.parentLabelId, from.id));
      await tx.update(organiseRule).set({ action: sql`jsonb_set(${organiseRule.action}, '{labelId}', to_jsonb(${target.id}::text))`, updatedAt: new Date() })
        .where(and(eq(organiseRule.workspaceId, ctx.workspace.id), sql`${organiseRule.action}->>'labelId' = ${from.id}`));
      const synonyms = [...target.synonyms];
      for (const name of [from.name, ...from.synonyms]) {
        if (name.toLowerCase() !== target.name.toLowerCase() && !synonyms.some(s => s.toLowerCase() === name.toLowerCase())) synonyms.push(name);
      }
      await tx.update(label).set({ mergedIntoLabelId: target.id, updatedAt: new Date() }).where(eq(label.id, from.id));
      const after = (await tx.update(label).set({ synonyms: synonyms.slice(0, 200), updatedAt: new Date() }).where(eq(label.id, target.id)).returning())[0]!;
      await audit(tx, ctx, 'label.merged', 'label', from.id, { into: target.id, assignmentsMoved: moved });
      return after;
    });
    return (await this.views(this.db.orm, [row]))[0]!;
  }

  /** The topic tree as SKOS (Turtle): one concept scheme, prefLabel, altLabel for synonyms, broader, definition. */
  async topicsSkos(ctx: RequestContext): Promise<string> {
    requireCapability(ctx.actor, 'read');
    const topics = await this.db.orm.select().from(label).where(and(
      eq(label.workspaceId, ctx.workspace.id), eq(label.kind, 'topic'), isNull(label.mergedIntoLabelId), isNull(label.archivedAt),
    )).orderBy(asc(sql`lower(${label.name})`));
    const live = new Set(topics.map(t => t.id));
    const scheme = `<urn:poii:workspace:${ctx.workspace.id}:topics>`;
    const lines = [
      '@prefix skos: <http://www.w3.org/2004/02/skos/core#> .',
      '@prefix dct: <http://purl.org/dc/terms/> .',
      '',
      `${scheme} a skos:ConceptScheme ;`,
      `  dct:title ${turtle('POII topics')} .`,
    ];
    for (const t of topics) {
      const parts = [`<urn:poii:topic:${t.id}> a skos:Concept`, `skos:inScheme ${scheme}`, `skos:prefLabel ${turtle(t.name)}`];
      for (const s of t.synonyms) parts.push(`skos:altLabel ${turtle(s)}`);
      if (t.description) parts.push(`skos:definition ${turtle(t.description)}`);
      if (t.parentLabelId && live.has(t.parentLabelId)) parts.push(`skos:broader <urn:poii:topic:${t.parentLabelId}>`);
      else parts.push(`skos:topConceptOf ${scheme}`);
      lines.push('', `${parts.join(' ;\n  ')} .`);
    }
    return `${lines.join('\n')}\n`;
  }

  // ----- assignments ---------------------------------------------------------------------------------

  private async assignmentViews(exec: Exec, rows: AssignmentRow[]): Promise<AssignmentView[]> {
    if (!rows.length) return [];
    const labels = new Map((await exec.select({ id: label.id, kind: label.kind, name: label.name }).from(label)
      .where(inArray(label.id, [...new Set(rows.map(r => r.labelId))]))).map(l => [l.id, l]));
    return rows.map(r => ({
      id: r.id, label: labels.get(r.labelId)!, target: r.target, sourceId: r.sourceId, revisionId: r.revisionId, startChar: r.startChar,
      endChar: r.endChar, recordId: r.recordId, madeBy: r.madeBy, madeByActorId: r.madeByActorId, ruleId: r.ruleId, aiModel: r.aiModel,
      state: r.state, confidence: r.confidence, createdAt: iso(r.createdAt), decidedAt: iso(r.decidedAt),
    }));
  }

  /** Checks the target exists in this workspace and returns its row shape and key. */
  private async resolveTarget(exec: Exec, ctx: RequestContext, target: Target) {
    if ('recordId' in target) {
      const found = (await exec.select({ id: record.id }).from(record).where(and(eq(record.id, target.recordId), eq(record.workspaceId, ctx.workspace.id))))[0];
      if (!found) throw notFound('Record');
      return { target: 'record' as const, recordId: target.recordId, targetKey: `record:${target.recordId}` };
    }
    const found = (await exec.select({ id: source.id }).from(source).where(and(eq(source.id, target.sourceId), eq(source.workspaceId, ctx.workspace.id))))[0];
    if (!found) throw notFound('Source');
    if (!('revisionId' in target)) return { target: 'source' as const, sourceId: target.sourceId, targetKey: `source:${target.sourceId}` };
    const revision = (await exec.select({ id: sourceRevision.id, length: sql<number>`char_length(${sourceRevision.contentText})` }).from(sourceRevision)
      .where(and(eq(sourceRevision.id, target.revisionId), eq(sourceRevision.sourceId, target.sourceId))))[0];
    if (!revision) throw notFound('Revision');
    if (target.endChar > Number(revision.length)) throw badRequest('passage_out_of_range', 'The passage ends after the end of the revision');
    return {
      target: 'passage' as const, sourceId: target.sourceId, revisionId: target.revisionId, startChar: target.startChar, endChar: target.endChar,
      targetKey: `passage:${target.revisionId}:${target.startChar}:${target.endChar}`,
    };
  }

  /**
   * Attaches a label. A person with authority attaches it (confirmed, or confirms a suggestion already there, or takes
   * back an earlier rejection); an owner token suggests it, and a suggestion that was rejected is refused.
   */
  async assign(ctx: RequestContext, input: z.output<typeof CreateAssignmentRequest>): Promise<{ view: AssignmentView; created: boolean }> {
    requireCapability(ctx.actor, 'propose');
    const decides = ctx.actor.kind === 'person' && can(ctx.actor, 'confirm');
    const result = await this.db.orm.transaction(async tx => {
      const lab = await this.usable(tx, ctx, input.labelId);
      const target = await this.resolveTarget(tx, ctx, input.target);
      const existing = (await tx.select().from(labelAssignment)
        .where(and(eq(labelAssignment.labelId, lab.id), eq(labelAssignment.targetKey, target.targetKey))).for('update'))[0];
      if (existing) {
        if (existing.state === 'confirmed' || (!decides && existing.state === 'suggested')) return { row: existing, created: false };
        if (!decides) throw conflict('suggestion_rejected', 'This label was rejected here before; it is not suggested again', { assignmentId: existing.id });
        const row = (await tx.update(labelAssignment).set({ state: 'confirmed', decidedAt: new Date(), decidedByActorId: ctx.actor.id })
          .where(eq(labelAssignment.id, existing.id)).returning())[0]!;
        await audit(tx, ctx, 'label.assignment_confirmed', 'label_assignment', row.id, { labelId: lab.id, targetKey: target.targetKey, was: existing.state });
        return { row, created: false };
      }
      const row = (await tx.insert(labelAssignment).values({
        id: newId(), workspaceId: ctx.workspace.id, labelId: lab.id, ...target, madeBy: decides ? 'person' : 'agent', madeByActorId: ctx.actor.id,
        state: decides ? 'confirmed' : 'suggested', ...(decides ? { decidedAt: new Date(), decidedByActorId: ctx.actor.id } : {}),
      }).returning())[0]!;
      await audit(tx, ctx, decides ? 'label.assigned' : 'label.suggested', 'label_assignment', row.id, { labelId: lab.id, targetKey: target.targetKey });
      return { row, created: true };
    });
    return { view: (await this.assignmentViews(this.db.orm, [result.row]))[0]!, created: result.created };
  }

  /** A person with authority confirms or rejects a suggestion (or rejects one confirmed before). */
  async decide(ctx: RequestContext, id: string, input: z.output<typeof DecideAssignmentRequest>): Promise<AssignmentView> {
    requireCapability(ctx.actor, 'confirm');
    const { after } = await this.db.orm.transaction(tx => this.decideIn(tx, ctx, id, input.state));
    return (await this.assignmentViews(this.db.orm, [after]))[0]!;
  }

  /**
   * Decides an assignment in the caller's transaction. Confirming one whose label was archived since is no longer
   * possible (`409 label_archived`): an archived label takes no new assignments. Rejecting always is.
   */
  async decideIn(tx: Exec, ctx: RequestContext, id: string, state: 'confirmed' | 'rejected'): Promise<{ before: AssignmentRow; after: AssignmentRow }> {
    requireCapability(ctx.actor, 'confirm');
    const before = (await tx.select().from(labelAssignment).where(and(eq(labelAssignment.id, id), eq(labelAssignment.workspaceId, ctx.workspace.id))).for('update'))[0];
    if (!before) throw notFound('Assignment');
    if (before.state === state) return { before, after: before };
    if (state === 'confirmed') {
      const lab = (await tx.select({ archivedAt: label.archivedAt }).from(label).where(eq(label.id, before.labelId)))[0];
      if (lab?.archivedAt) throw conflict('label_archived', 'This label is archived');
    }
    const after = (await tx.update(labelAssignment).set({ state, decidedAt: new Date(), decidedByActorId: ctx.actor.id })
      .where(eq(labelAssignment.id, id)).returning())[0]!;
    await audit(tx, ctx, state === 'confirmed' ? 'label.assignment_confirmed' : 'label.assignment_rejected', 'label_assignment', id, {
      labelId: before.labelId, targetKey: before.targetKey, was: before.state,
    });
    return { before, after };
  }

  /**
   * Takes a label off. A rejection is removed too, so the label may be suggested there again. A label that AI
   * suggested and a person confirmed is marked rejected instead (ADR-0021 §7, default, owner to confirm), so AI does
   * not suggest it there again; taking off that rejection afterwards removes it, as for any rejection.
   */
  async unassign(ctx: RequestContext, id: string): Promise<void> {
    requireCapability(ctx.actor, 'confirm');
    await this.db.orm.transaction(async tx => {
      const where = and(eq(labelAssignment.id, id), eq(labelAssignment.workspaceId, ctx.workspace.id));
      const found = (await tx.select().from(labelAssignment).where(where).for('update'))[0];
      if (!found) throw notFound('Assignment');
      if (found.madeBy === 'ai' && found.state === 'confirmed') {
        await tx.update(labelAssignment).set({ state: 'rejected', decidedAt: new Date(), decidedByActorId: ctx.actor.id }).where(eq(labelAssignment.id, id));
        await audit(tx, ctx, 'label.assignment_rejected', 'label_assignment', id, {
          labelId: found.labelId, targetKey: found.targetKey, was: found.state, cause: 'taken_off',
        });
        return;
      }
      await tx.delete(labelAssignment).where(where);
      await audit(tx, ctx, 'label.unassigned', 'label_assignment', id, { labelId: found.labelId, targetKey: found.targetKey, state: found.state });
    });
  }

  /**
   * Assignments, newest first. `ai` (#18): assignments on a never-send source or record are left out and counted;
   * their labels may name what the text says.
   */
  async assignments(ctx: RequestContext, query: z.output<typeof ListAssignmentsQuery>, ai = false): Promise<{ items: AssignmentView[]; withheld: number }> {
    requireCapability(ctx.actor, 'read');
    const base = and(
      eq(labelAssignment.workspaceId, ctx.workspace.id),
      query.labelId ? eq(labelAssignment.labelId, query.labelId) : undefined,
      query.sourceId ? eq(labelAssignment.sourceId, query.sourceId) : undefined,
      query.recordId ? eq(labelAssignment.recordId, query.recordId) : undefined,
      query.state ? eq(labelAssignment.state, query.state) : undefined,
    );
    const neverSend = sql`(
      EXISTS (SELECT 1 FROM source s WHERE s.id = ${labelAssignment.sourceId} AND NOT s.ai_allowed)
      OR EXISTS (SELECT 1 FROM record r WHERE r.id = ${labelAssignment.recordId} AND NOT r.ai_allowed))`;
    const rows = await this.db.orm.select().from(labelAssignment).where(ai ? and(base, sql`NOT ${neverSend}`) : base)
      .orderBy(sql`${labelAssignment.createdAt} DESC`, sql`${labelAssignment.id} DESC`).limit(query.limit);
    const withheld = ai ? Number((await this.db.orm.select({ n: count() }).from(labelAssignment).where(and(base, neverSend)))[0]?.n ?? 0) : 0;
    const items = await this.assignmentViews(this.db.orm, rows);
    return { items: query.include === 'targets' ? await this.withTargets(ctx.workspace.id, items) : items, withheld };
  }

  /**
   * What each assignment is on (`include=targets`), with a fixed number of batched queries whatever the number of
   * assignments: source titles, the revisions the passages are in (at most TARGET_LOOKUPS of them), and the records
   * (at most TARGET_LOOKUPS) with who said them and the passage they rest on. In AI context the assignments on
   * never-send material are already left out, so nothing here is of never-send material either.
   */
  private async withTargets(ws: string, items: AssignmentView[]): Promise<AssignmentWithTarget[]> {
    const distinct = (values: Array<string | null>) => [...new Set(values.filter((v): v is string => !!v))];
    const sourceIds = distinct(items.map(a => a.sourceId));
    const revisionIds = distinct(items.filter(a => a.target === 'passage').map(a => a.revisionId)).slice(0, TARGET_LOOKUPS);
    const recordIds = distinct(items.map(a => a.recordId)).slice(0, TARGET_LOOKUPS);
    const exec = this.db.orm;
    const [titles, texts, recordRows] = await Promise.all([
      sourceIds.length
        ? exec.select({ id: source.id, title: source.title }).from(source).where(and(eq(source.workspaceId, ws), inArray(source.id, sourceIds)))
        : [],
      revisionIds.length
        ? exec.select({ id: sourceRevision.id, text: sourceRevision.contentText }).from(sourceRevision)
          .innerJoin(source, eq(source.id, sourceRevision.sourceId)).where(and(eq(source.workspaceId, ws), inArray(sourceRevision.id, revisionIds)))
        : [],
      recordIds.length ? exec.select().from(record).where(and(eq(record.workspaceId, ws), inArray(record.id, recordIds))) : [],
    ]);
    const [summaries, evidence] = await Promise.all([toSummaries(exec, recordRows), loadEvidence(exec, recordRows.map(r => r.id))]);
    const titleOf = new Map(titles.map(t => [t.id, t.title]));
    const textOf = new Map(texts.map(t => [t.id, t.text]));
    const recordOf = new Map(summaries.map(r => {
      const ev = evidence.get(r.id);
      return [r.id, { ...r, primaryEvidence: ev?.find(e => e.role === 'primary') ?? ev?.[0] ?? null }];
    }));
    return items.map(a => {
      const text = a.target === 'passage' && a.revisionId ? textOf.get(a.revisionId) : undefined;
      return {
        ...a,
        on: {
          sourceTitle: a.sourceId ? titleOf.get(a.sourceId) ?? null : null,
          excerpt: text !== undefined && a.startChar !== null && a.endChar !== null ? excerptOf(text, a.startChar, a.endChar) : null,
          record: a.recordId ? recordOf.get(a.recordId) ?? null : null,
        },
      };
    });
  }

  /**
   * A rule attaches a label to sources (ADR-0015 §6): confirmed and marked by rule. Where the label was already
   * there, or was rejected there, nothing changes. Returns how many were attached.
   */
  async attachByRule(tx: Exec, ctx: RequestContext, labelId: string, sourceIds: string[], ruleId: string): Promise<number> {
    if (!sourceIds.length) return 0;
    const rows = sourceIds.map(sourceId => ({
      id: newId(), workspaceId: ctx.workspace.id, labelId, target: 'source' as const, sourceId, targetKey: `source:${sourceId}`,
      madeBy: 'rule' as const, madeByActorId: ctx.actor.id, ruleId, state: 'confirmed' as const,
    }));
    return (await tx.insert(labelAssignment).values(rows).onConflictDoNothing().returning({ id: labelAssignment.id })).length;
  }

  /** A label a rule can attach: in this workspace, not merged, not archived. */
  async assertUsable(exec: Exec, ctx: RequestContext, id: string): Promise<void> {
    await this.usable(exec, ctx, id);
  }
}
