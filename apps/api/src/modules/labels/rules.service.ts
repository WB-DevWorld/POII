// Organising rules without AI (ADR-0015 §6). A rule looks at a source (its export project, words in its title, its
// kind) and files it in a project or folder and/or attaches a label. It applies at once to what exists and then to
// every new source, marks what it did "by rule", and can be undone: undoing takes out exactly what it filed and
// attached and nothing a person did. Owner decisions: only the owner (`manage_organising`, ADR-0016) creates, changes,
// runs, undoes or removes a rule. Accepting an export project (`confirm`, so an approver may) makes and applies that
// project's rule through forExportProject and runWith.
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { CreateRuleRequest, RuleAction, RuleCondition, RuleRunResponse, RuleUndoResponse, RuleView, UpdateRuleRequest } from '@poii/contracts';
import { and, asc, count, eq, ilike, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { folder, folderSource, labelAssignment, organiseRule, project, source, sourceProject } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { OrganiseService } from '../organise/organise.service.js';
import { SourcesService } from '../sources/sources.service.js';
import { LabelsService } from './labels.service.js';

type RuleRow = typeof organiseRule.$inferSelect;
type SourceRow = typeof source.$inferSelect;
const CHUNK = 1000;

/** Does the rule's condition hold for this source? (The same test as `conditionSql`, for one source in hand.) */
export function ruleMatches(condition: RuleCondition, row: Pick<SourceRow, 'title' | 'kind' | 'origin'>): boolean {
  if (condition.titleContains && !row.title.toLowerCase().includes(condition.titleContains.toLowerCase())) return false;
  if (condition.sourceKind && row.kind !== condition.sourceKind) return false;
  if (condition.exportProject) {
    const origin = row.origin as { provider?: unknown; exportProjectId?: unknown };
    if (origin.provider !== condition.exportProject.provider || origin.exportProjectId !== condition.exportProject.id) return false;
  }
  return true;
}

function conditionSql(condition: RuleCondition): SQL {
  const parts: SQL[] = [];
  if (condition.titleContains) parts.push(ilike(source.title, `%${condition.titleContains.replace(/[\\%_]/g, c => `\\${c}`)}%`));
  if (condition.sourceKind) parts.push(eq(source.kind, condition.sourceKind));
  if (condition.exportProject) {
    parts.push(sql`${source.origin}->>'provider' = ${condition.exportProject.provider}`);
    parts.push(sql`${source.origin}->>'exportProjectId' = ${condition.exportProject.id}`);
  }
  return and(...parts)!;
}

@Injectable()
export class RulesService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(OrganiseService) private readonly organise: OrganiseService,
    @Inject(LabelsService) private readonly labels: LabelsService,
    @Inject(SourcesService) private readonly sources: SourcesService,
  ) {}

  onModuleInit() {
    this.sources.onCreated((ctx, sourceId) => this.applyToNewSource(ctx, sourceId));
  }

  private async views(exec: Exec, rows: RuleRow[]): Promise<RuleView[]> {
    if (!rows.length) return [];
    const ids = rows.map(r => r.id);
    const tally = async (table: typeof sourceProject | typeof folderSource) => new Map((await exec.select({ id: table.ruleId, n: count() }).from(table)
      .where(inArray(table.ruleId, ids)).groupBy(table.ruleId)).map(r => [r.id, Number(r.n)]));
    const [projects, folders] = [await tally(sourceProject), await tally(folderSource)];
    const labelled = new Map((await exec.select({ id: labelAssignment.ruleId, n: count() }).from(labelAssignment)
      .where(and(inArray(labelAssignment.ruleId, ids), eq(labelAssignment.madeBy, 'rule'), eq(labelAssignment.state, 'confirmed')))
      .groupBy(labelAssignment.ruleId)).map(r => [r.id, Number(r.n)]));
    return rows.map(r => ({
      id: r.id, name: r.name, condition: r.condition as RuleCondition, action: r.action as RuleAction, enabled: r.enabled,
      applied: { projects: projects.get(r.id) ?? 0, folders: folders.get(r.id) ?? 0, labels: labelled.get(r.id) ?? 0 },
      createdAt: iso(r.createdAt), lastAppliedAt: iso(r.lastAppliedAt),
    }));
  }

  private async find(exec: Exec, ctx: RequestContext, id: string): Promise<RuleRow> {
    const row = (await exec.select().from(organiseRule).where(and(eq(organiseRule.id, id), eq(organiseRule.workspaceId, ctx.workspace.id))))[0];
    if (!row) throw notFound('Rule');
    return row;
  }

  /** What the action points at must exist, in this workspace, and be usable; a folder given with a project sits in it. */
  private async assertAction(exec: Exec, ctx: RequestContext, action: RuleAction) {
    if (action.projectId) {
      const p = (await exec.select().from(project).where(and(eq(project.id, action.projectId), eq(project.workspaceId, ctx.workspace.id))))[0];
      if (!p) throw notFound('Project');
      if (p.archivedAt) throw conflict('project_archived', 'This project is archived');
    }
    if (action.folderId) {
      const f = (await exec.select().from(folder).where(and(eq(folder.id, action.folderId), eq(folder.workspaceId, ctx.workspace.id))))[0];
      if (!f) throw notFound('Folder');
      if (action.projectId && f.projectId !== action.projectId) throw badRequest('folder_other_project', 'The folder belongs to another project');
    }
    if (action.labelId) await this.labels.assertUsable(exec, ctx, action.labelId);
  }

  async list(ctx: RequestContext): Promise<RuleView[]> {
    requireCapability(ctx.actor, 'read');
    const rows = await this.db.orm.select().from(organiseRule).where(eq(organiseRule.workspaceId, ctx.workspace.id)).orderBy(asc(organiseRule.createdAt));
    return this.views(this.db.orm, rows);
  }

  async get(ctx: RequestContext, id: string): Promise<RuleView> {
    requireCapability(ctx.actor, 'read');
    return (await this.views(this.db.orm, [await this.find(this.db.orm, ctx, id)]))[0]!;
  }

  /** Creates a rule and applies it at once to every source it matches. */
  async create(ctx: RequestContext, input: z.output<typeof CreateRuleRequest>): Promise<RuleRunResponse> {
    requireCapability(ctx.actor, 'manage_organising');
    const row = await this.db.orm.transaction(async tx => {
      await this.assertAction(tx, ctx, input.action);
      const created = (await tx.insert(organiseRule).values({
        id: newId(), workspaceId: ctx.workspace.id, name: input.name, condition: input.condition, action: input.action, createdByActorId: ctx.actor.id,
      }).returning())[0]!;
      await audit(tx, ctx, 'rule.created', 'organise_rule', created.id, { name: input.name, condition: input.condition, action: input.action });
      return created;
    });
    return this.runRow(ctx, row);
  }

  /**
   * The rule for an export project that files into `projectId`, made once (ADR-0015 §5: accepting an export project).
   * `confirm`, not `manage_organising`: accepting export projects stays open to approvers (ADR-0016 slice 1).
   */
  async forExportProject(ctx: RequestContext, ref: { provider: 'chatgpt' | 'claude'; id: string }, projectRow: { id: string; name: string }, exportName: string): Promise<RuleRow> {
    requireCapability(ctx.actor, 'confirm');
    const existing = (await this.db.orm.select().from(organiseRule).where(and(
      eq(organiseRule.workspaceId, ctx.workspace.id),
      sql`${organiseRule.condition} = ${JSON.stringify({ exportProject: ref })}::jsonb`,
      sql`${organiseRule.action} = ${JSON.stringify({ projectId: projectRow.id })}::jsonb`,
    )))[0];
    if (existing) {
      if (!existing.enabled) await this.db.orm.update(organiseRule).set({ enabled: true, updatedAt: new Date() }).where(eq(organiseRule.id, existing.id));
      return { ...existing, enabled: true };
    }
    return this.db.orm.transaction(async tx => {
      const created = (await tx.insert(organiseRule).values({
        id: newId(), workspaceId: ctx.workspace.id, name: `Export project “${exportName}” goes to ${projectRow.name}`.slice(0, 200),
        condition: { exportProject: ref }, action: { projectId: projectRow.id }, createdByActorId: ctx.actor.id,
      }).returning())[0]!;
      await audit(tx, ctx, 'rule.created', 'organise_rule', created.id, { name: created.name, condition: created.condition, action: created.action, cause: 'export_project' });
      return created;
    });
  }

  async update(ctx: RequestContext, id: string, input: z.output<typeof UpdateRuleRequest>): Promise<RuleView> {
    requireCapability(ctx.actor, 'manage_organising');
    const row = await this.db.orm.transaction(async tx => {
      await this.find(tx, ctx, id);
      const after = (await tx.update(organiseRule).set({ ...input, updatedAt: new Date() }).where(eq(organiseRule.id, id)).returning())[0]!;
      await audit(tx, ctx, 'rule.updated', 'organise_rule', id, { changes: input });
      return after;
    });
    return (await this.views(this.db.orm, [row]))[0]!;
  }

  /** Applies the rule now to every source it matches (and turns it on). What it already did stays as it is. */
  async run(ctx: RequestContext, id: string): Promise<RuleRunResponse> {
    requireCapability(ctx.actor, 'manage_organising');
    const row = await this.find(this.db.orm, ctx, id);
    if (!row.enabled) await this.db.orm.update(organiseRule).set({ enabled: true, updatedAt: new Date() }).where(eq(organiseRule.id, id));
    return this.runRow(ctx, { ...row, enabled: true });
  }

  /** Runs the rule over what it matches and over `extra` sources known to belong (an export batch's items). */
  async runWith(ctx: RequestContext, row: RuleRow, extra: string[]): Promise<RuleRunResponse> {
    // Accepting an export project as a POII project (import library) is `confirm`, so an approver may do it; the rule it
    // makes for that export project is applied here. Every other rule change is `manage_organising` (ADR-0016).
    requireCapability(ctx.actor, 'confirm');
    return this.runRow(ctx, row, extra);
  }

  /** Rules that are on for this export project, applied to one source (an export item imported, even unchanged). */
  async applyForExportProject(ctx: RequestContext, ref: { provider: 'chatgpt' | 'claude'; id: string }, sourceId: string): Promise<void> {
    const rules = await this.db.orm.select().from(organiseRule).where(and(
      eq(organiseRule.workspaceId, ctx.workspace.id), eq(organiseRule.enabled, true),
      sql`${organiseRule.condition} = ${JSON.stringify({ exportProject: ref })}::jsonb`,
    )).orderBy(asc(organiseRule.createdAt));
    for (const rule of rules) await this.apply(ctx, rule, [sourceId]);
  }

  private async runRow(ctx: RequestContext, row: RuleRow, extra: string[] = []): Promise<RuleRunResponse> {
    const matches = await this.db.orm.select({ id: source.id }).from(source)
      .where(and(eq(source.workspaceId, ctx.workspace.id), conditionSql(row.condition as RuleCondition))).orderBy(asc(source.createdAt));
    const ids = [...new Set([...matches.map(m => m.id), ...extra])];
    const done = await this.apply(ctx, row, ids);
    await this.db.orm.transaction(async tx => {
      await tx.update(organiseRule).set({ lastAppliedAt: new Date() }).where(eq(organiseRule.id, row.id));
      await audit(tx, ctx, 'rule.applied', 'organise_rule', row.id, { matched: ids.length, ...done });
    });
    return { rule: await this.get(ctx, row.id), matched: ids.length, ...done };
  }

  /** Does what the rule says for these sources, marked by the rule. */
  async apply(ctx: RequestContext, row: RuleRow, sourceIds: string[]): Promise<{ filed: number; labelled: number }> {
    const action = row.action as RuleAction;
    let filed = 0;
    let labelled = 0;
    for (let i = 0; i < sourceIds.length; i += CHUNK) {
      const part = sourceIds.slice(i, i + CHUNK);
      if (action.projectId) filed += (await this.organise.file(ctx, { sourceIds: part, projectId: action.projectId, home: false }, { id: row.id })).filed;
      if (action.folderId) filed += (await this.organise.file(ctx, { sourceIds: part, folderId: action.folderId, home: false }, { id: row.id })).filed;
      if (action.labelId) {
        const labelId = action.labelId;
        labelled += await this.db.orm.transaction(tx => this.labels.attachByRule(tx, ctx, labelId, part, row.id));
      }
    }
    return { filed, labelled };
  }

  /** Every rule that is on, for one new source (SourcesService.onCreated). */
  private async applyToNewSource(ctx: RequestContext, sourceId: string): Promise<void> {
    const rules = await this.db.orm.select().from(organiseRule)
      .where(and(eq(organiseRule.workspaceId, ctx.workspace.id), eq(organiseRule.enabled, true))).orderBy(asc(organiseRule.createdAt));
    if (!rules.length) return;
    const row = (await this.db.orm.select().from(source).where(eq(source.id, sourceId)))[0];
    if (!row) return;
    for (const rule of rules) {
      if (ruleMatches(rule.condition as RuleCondition, row)) await this.apply(ctx, rule, [sourceId]);
    }
  }

  /**
   * Takes out exactly what the rule filed and attached (not what a person filed, took over or decided) and turns the
   * rule off. Sources left without a home project get their earliest remaining project as home.
   */
  async undo(ctx: RequestContext, id: string): Promise<RuleUndoResponse> {
    requireCapability(ctx.actor, 'manage_organising');
    const removed = await this.db.orm.transaction(async tx => {
      await this.find(tx, ctx, id);
      const projects = await tx.delete(sourceProject).where(eq(sourceProject.ruleId, id)).returning({ sourceId: sourceProject.sourceId });
      const folders = await tx.delete(folderSource).where(eq(folderSource.ruleId, id)).returning({ sourceId: folderSource.sourceId });
      const labels = await tx.delete(labelAssignment).where(and(
        eq(labelAssignment.ruleId, id), eq(labelAssignment.madeBy, 'rule'), isNull(labelAssignment.decidedByActorId),
      )).returning({ id: labelAssignment.id });
      await this.organise.rehome(tx, projects.map(p => p.sourceId));
      await tx.update(organiseRule).set({ enabled: false, updatedAt: new Date() }).where(eq(organiseRule.id, id));
      const counts = { projects: projects.length, folders: folders.length, labels: labels.length };
      await audit(tx, ctx, 'rule.undone', 'organise_rule', id, counts);
      return counts;
    });
    return { rule: await this.get(ctx, id), removed };
  }

  /** Undoes the rule, then removes it. */
  async remove(ctx: RequestContext, id: string): Promise<void> {
    await this.undo(ctx, id);
    await this.db.orm.transaction(async tx => {
      await tx.delete(organiseRule).where(eq(organiseRule.id, id));
      await audit(tx, ctx, 'rule.removed', 'organise_rule', id, {});
    });
  }
}
