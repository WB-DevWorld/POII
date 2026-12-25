// Files and folders (ADR-0015 §5): projects, folders, filing, browsing and saved views, and a person's settings.
// A navigation view only: filing, moving or removing never changes a source, its revisions or its records, and is
// audited. A project marked never-send tightens the sources filed in it (the strictest setting wins, ADR-0015 §6);
// nothing here ever loosens one. Everything is per workspace; settings are per person too (ADR-0016 §1).
import { Inject, Injectable } from '@nestjs/common';
import type {
  BrowseQuery, BrowseResponse, BrowseView, CreateFolderRequest, CreateProjectRequest, FilingRequest, FolderListResponse, FolderView, ListFoldersQuery,
  OpenedItem, PersonSettings, ProjectPageResponse, ProjectTimeline, ProjectView, RecentItem, RecentQuery, RecentResponse, SourceFiling, UnfilingRequest, UpdateFolderRequest,
  UpdatePersonSettings, UpdateProjectRequest, VisitRequest, VisitResponse,
} from '@poii/contracts';
import { IsoTime, OpenedKind, OpenedPosition, RECENT_ITEMS_KEPT, VISIT_GAP_MINUTES } from '@poii/contracts';
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, notExists, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { aiNotAllowed } from '../../ai/disclosure.js';
import { can, requireCapability, roleOf } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { chat, folder, folderSource, personSetting, project, record, source, sourceProject } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { SourcesService } from '../sources/sources.service.js';
import { toSourceViews } from '../sources/sources.repository.js';
import { currentRecordRows } from '../views/views.service.js';
import { projectActivity, projectCounts } from './project-activity.js';
import { projectTimeline } from './project-timeline.js';
import { extentKey, extentsOf } from './recent-extent.js';

type ProjectRow = typeof project.$inferSelect;
type FolderRow = typeof folder.$inferSelect;

const DEFAULT_SETTINGS: PersonSettings = { openingScreen: 'start' };
/** The person_setting key of a person's visits; not a setting, so `settings` never returns it. */
const VISIT_KEY = 'visit';
/**
 * The person_setting key of what a person opened last (ADR-0023 §9 item 2): `{ items: [{ kind, id, openedAt,
 * position? }] }`, newest first, each id once, at most RECENT_ITEMS_KEPT. Not a setting either.
 */
const RECENT_KEY = 'recent';

/** One kept entry as stored; read leniently, so one bad entry (a hand-edited backup) never hides the rest. */
const StoredOpened = z.object({ kind: OpenedKind, id: z.uuid(), openedAt: IsoTime, position: OpenedPosition.optional() });
type StoredOpened = z.infer<typeof StoredOpened>;

function storedRecent(value: unknown): StoredOpened[] {
  const items = (value as { items?: unknown } | null | undefined)?.items;
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: StoredOpened[] = [];
  for (const item of items) {
    const parsed = StoredOpened.safeParse(item);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    out.push(parsed.data);
    if (out.length === RECENT_ITEMS_KEPT) break;
  }
  return out;
}

/**
 * What a person opened is theirs alone: only a signed-in person with a role in the workspace notes it, reads it back or
 * clears it. A token or an assistant acting through the connector gets 403 `person_required`, as for page timing.
 */
function requireOwnPerson(ctx: RequestContext): void {
  if (!can(ctx.actor, 'read') || roleOf(ctx.actor) === null) {
    throw new AppError(403, 'person_required', 'Only a signed-in person keeps a list of what they opened, and only they read it');
  }
}

@Injectable()
export class OrganiseService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SourcesService) private readonly sources: SourcesService,
  ) {}

  // ----- projects ------------------------------------------------------------------------------------

  private async projectViews(exec: Exec, rows: ProjectRow[]): Promise<ProjectView[]> {
    if (!rows.length) return [];
    const ids = rows.map(r => r.id);
    const sourcesBy = new Map((await exec.select({ id: sourceProject.projectId, n: count() }).from(sourceProject)
      .where(inArray(sourceProject.projectId, ids)).groupBy(sourceProject.projectId)).map(r => [r.id, Number(r.n)]));
    const foldersBy = new Map((await exec.select({ id: folder.projectId, n: count() }).from(folder)
      .where(inArray(folder.projectId, ids)).groupBy(folder.projectId)).map(r => [r.id, Number(r.n)]));
    return rows.map(r => ({
      id: r.id, name: r.name, description: r.description, neverSendDefault: r.neverSendDefault,
      externalRefs: r.externalRefs as ProjectView['externalRefs'], sourceCount: sourcesBy.get(r.id) ?? 0, folderCount: foldersBy.get(r.id) ?? 0,
      createdAt: iso(r.createdAt), archivedAt: iso(r.archivedAt),
    }));
  }

  private async findProject(exec: Exec, ctx: RequestContext, id: string, lock = false): Promise<ProjectRow> {
    const query = exec.select().from(project).where(and(eq(project.id, id), eq(project.workspaceId, ctx.workspace.id)));
    const row = (await (lock ? query.for('update') : query))[0];
    if (!row) throw notFound('Project');
    return row;
  }

  async listProjects(ctx: RequestContext, includeArchived = false): Promise<ProjectView[]> {
    requireCapability(ctx.actor, 'read');
    const rows = await this.db.orm.select().from(project)
      .where(and(eq(project.workspaceId, ctx.workspace.id), includeArchived ? undefined : isNull(project.archivedAt)))
      .orderBy(asc(sql`lower(${project.name})`));
    return this.projectViews(this.db.orm, rows);
  }

  /** One project, archived or not, as `listProjects` gives it (404 when it is not in this workspace). */
  async getProject(ctx: RequestContext, id: string): Promise<ProjectView> {
    requireCapability(ctx.actor, 'read');
    const row = await this.findProject(this.db.orm, ctx, id);
    return (await this.projectViews(this.db.orm, [row]))[0]!;
  }

  /** A page of a project's Timeline: its chats, files and confirmed decisions by date, newest first (project-timeline.ts). */
  async timeline(ctx: RequestContext, projectId: string, page: { limit: number; offset: number }): Promise<ProjectTimeline> {
    requireCapability(ctx.actor, 'read');
    return projectTimeline(this.db.orm, ctx.workspace.id, projectId, page);
  }

  /** A project's page: the counts on its tabs, and for its Overview (`withActivity`) the days of its chart. */
  async projectPageFigures(ctx: RequestContext, view: ProjectView, withActivity: boolean): Promise<Pick<ProjectPageResponse, 'counts' | 'activity'>> {
    requireCapability(ctx.actor, 'read');
    const [counts, activity] = await Promise.all([
      projectCounts(this.db.orm, ctx.workspace.id, view.id, view.archivedAt !== null),
      withActivity ? projectActivity(this.db.orm, ctx.workspace.id, view.id) : null,
    ]);
    return { counts, activity };
  }

  /**
   * The menu's projects (`POST /v1/frame`): the first `limit` in use by name, with how many are in use in all, in one
   * query and with nothing but id and name.
   */
  async menuProjects(ctx: RequestContext, limit: number): Promise<{ items: { id: string; name: string }[]; total: number }> {
    requireCapability(ctx.actor, 'read');
    const rows = await this.db.orm.select({ id: project.id, name: project.name, total: sql<number>`count(*) over ()` }).from(project)
      .where(and(eq(project.workspaceId, ctx.workspace.id), isNull(project.archivedAt)))
      .orderBy(asc(sql`lower(${project.name})`), asc(project.id)).limit(limit);
    return { items: rows.map(r => ({ id: r.id, name: r.name })), total: Number(rows[0]?.total ?? 0) };
  }

  async createProject(ctx: RequestContext, input: z.output<typeof CreateProjectRequest>): Promise<ProjectView> {
    requireCapability(ctx.actor, 'propose');
    const row = await this.db.orm.transaction(async tx => {
      const clash = (await tx.select({ id: project.id }).from(project).where(and(
        eq(project.workspaceId, ctx.workspace.id), isNull(project.archivedAt), sql`lower(${project.name}) = lower(${input.name})`,
      )))[0];
      if (clash) throw conflict('project_name_taken', `A project named “${input.name}” already exists`, { projectId: clash.id });
      const created = (await tx.insert(project).values({
        id: newId(), workspaceId: ctx.workspace.id, name: input.name, description: input.description, neverSendDefault: input.neverSendDefault,
        externalRefs: input.externalRefs, createdByActorId: ctx.actor.id,
      }).returning())[0]!;
      await audit(tx, ctx, 'project.created', 'project', created.id, { name: input.name, neverSendDefault: input.neverSendDefault, externalRefs: input.externalRefs });
      return created;
    });
    return (await this.projectViews(this.db.orm, [row]))[0]!;
  }

  /** Projects, not archived, that stand for an export project (ADR-0015 §5), oldest first. */
  async projectsForExternal(exec: Exec, workspaceId: string): Promise<ProjectRow[]> {
    return exec.select().from(project).where(and(
      eq(project.workspaceId, workspaceId), isNull(project.archivedAt), sql`jsonb_array_length(${project.externalRefs}) > 0`,
    )).orderBy(asc(project.createdAt));
  }

  /**
   * Makes a project stand for an export project: `target` when given, else the one that already does, else the one with
   * the same name, else a new one named after it. Audited.
   */
  async adoptExternal(
    ctx: RequestContext, ref: { provider: 'chatgpt' | 'claude'; id: string }, name: string, target?: string,
  ): Promise<{ project: ProjectRow; created: boolean }> {
    requireCapability(ctx.actor, 'propose');
    return this.db.orm.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.projects:${ctx.workspace.id}`}))`);
      const holds = (row: ProjectRow) => (row.externalRefs as Array<{ provider: string; id: string }>).some(r => r.provider === ref.provider && r.id === ref.id);
      let row: ProjectRow | undefined;
      if (target) {
        row = await this.findProject(tx, ctx, target, true);
        if (row.archivedAt) throw conflict('project_archived', 'This project is archived');
      } else {
        row = (await this.projectsForExternal(tx, ctx.workspace.id)).find(holds)
          ?? (await tx.select().from(project).where(and(
            eq(project.workspaceId, ctx.workspace.id), isNull(project.archivedAt), sql`lower(${project.name}) = lower(${name})`,
          )))[0];
      }
      if (!row) {
        row = (await tx.insert(project).values({
          id: newId(), workspaceId: ctx.workspace.id, name, externalRefs: [ref], createdByActorId: ctx.actor.id,
        }).returning())[0]!;
        await audit(tx, ctx, 'project.created', 'project', row.id, { name, neverSendDefault: false, externalRefs: [ref], cause: 'export_project' });
        return { project: row, created: true };
      }
      if (!holds(row)) {
        const refs = [...(row.externalRefs as Array<{ provider: string; id: string }>), ref];
        row = (await tx.update(project).set({ externalRefs: refs, updatedAt: new Date() }).where(eq(project.id, row.id)).returning())[0]!;
        await audit(tx, ctx, 'project.updated', 'project', row.id, { changes: { externalRefs: refs }, cause: 'export_project' });
      }
      return { project: row, created: false };
    });
  }

  async updateProject(ctx: RequestContext, id: string, input: z.output<typeof UpdateProjectRequest>): Promise<ProjectView> {
    requireCapability(ctx.actor, 'propose');
    // Turning the never-send default off loosens what later filings get (nothing already tightened). Like changing a
    // source's aiAllowed, that is the `delete` capability (the owner): an approver confirms records, not disclosure.
    if (input.neverSendDefault === false) requireCapability(ctx.actor, 'delete');
    const row = await this.db.orm.transaction(async tx => {
      const before = await this.findProject(tx, ctx, id, true);
      const patch: Partial<typeof project.$inferInsert> = { updatedAt: new Date() };
      if (input.name !== undefined && input.name !== before.name) {
        const clash = (await tx.select({ id: project.id }).from(project).where(and(
          eq(project.workspaceId, ctx.workspace.id), isNull(project.archivedAt), sql`lower(${project.name}) = lower(${input.name})`, sql`${project.id} <> ${id}`,
        )))[0];
        if (clash) throw conflict('project_name_taken', `A project named “${input.name}” already exists`, { projectId: clash.id });
        patch.name = input.name;
      }
      if (input.description !== undefined) patch.description = input.description;
      if (input.neverSendDefault !== undefined) patch.neverSendDefault = input.neverSendDefault;
      if (input.archived !== undefined) patch.archivedAt = input.archived ? new Date() : null;
      const after = (await tx.update(project).set(patch).where(eq(project.id, id)).returning())[0]!;
      let tightened = 0;
      if (input.neverSendDefault && !before.neverSendDefault) {
        const filed = await tx.select({ id: sourceProject.sourceId }).from(sourceProject).where(eq(sourceProject.projectId, id));
        tightened = await this.sources.tightenForPolicy(tx, ctx, filed.map(f => f.id), { cause: 'project_never_send', projectId: id });
      }
      await audit(tx, ctx, 'project.updated', 'project', id, { changes: { ...input }, tightenedSources: tightened });
      return after;
    });
    return (await this.projectViews(this.db.orm, [row]))[0]!;
  }

  // ----- folders -------------------------------------------------------------------------------------

  private async findFolder(exec: Exec, ctx: RequestContext, id: string): Promise<FolderRow> {
    const row = (await exec.select().from(folder).where(and(eq(folder.id, id), eq(folder.workspaceId, ctx.workspace.id))))[0];
    if (!row) throw notFound('Folder');
    return row;
  }

  private async folderViews(exec: Exec, rows: FolderRow[]): Promise<FolderView[]> {
    if (!rows.length) return [];
    const counts = new Map((await exec.select({ id: folderSource.folderId, n: count() }).from(folderSource)
      .where(inArray(folderSource.folderId, rows.map(r => r.id))).groupBy(folderSource.folderId)).map(r => [r.id, Number(r.n)]));
    return rows.map(r => ({ id: r.id, projectId: r.projectId, parentFolderId: r.parentFolderId, name: r.name, sourceCount: counts.get(r.id) ?? 0, createdAt: iso(r.createdAt) }));
  }

  /** Every folder of a project, by name; the page builds the tree from parentFolderId. */
  async listFolders(ctx: RequestContext, projectId: string): Promise<FolderView[]> {
    requireCapability(ctx.actor, 'read');
    await this.findProject(this.db.orm, ctx, projectId);
    const rows = await this.db.orm.select().from(folder).where(eq(folder.projectId, projectId)).orderBy(asc(sql`lower(${folder.name})`));
    return this.folderViews(this.db.orm, rows);
  }

  /**
   * Every folder of the workspace, a page at a time, by project name and then folder name (`GET /v1/folders`): one call
   * for pages that need the folders of several projects. Folders of archived projects only with `archived`.
   */
  async listAllFolders(ctx: RequestContext, query: z.output<typeof ListFoldersQuery>): Promise<FolderListResponse> {
    requireCapability(ctx.actor, 'read');
    const where = and(
      eq(folder.workspaceId, ctx.workspace.id),
      query.archived === 'true' ? undefined : sql`${folder.projectId} IN (SELECT id FROM project WHERE workspace_id = ${ctx.workspace.id} AND archived_at IS NULL)`,
    );
    const [rows, total] = await Promise.all([
      this.db.orm.select({ f: folder }).from(folder).innerJoin(project, eq(project.id, folder.projectId)).where(where)
        .orderBy(asc(sql`lower(${project.name})`), asc(project.id), asc(sql`lower(${folder.name})`), asc(folder.id))
        .limit(query.limit).offset(query.offset),
      this.db.orm.select({ n: count() }).from(folder).where(where),
    ]);
    return { items: await this.folderViews(this.db.orm, rows.map(r => r.f)), total: Number(total[0]?.n ?? 0), limit: query.limit, offset: query.offset };
  }

  async createFolder(ctx: RequestContext, input: z.output<typeof CreateFolderRequest>): Promise<FolderView> {
    requireCapability(ctx.actor, 'propose');
    const row = await this.db.orm.transaction(async tx => {
      await this.findProject(tx, ctx, input.projectId);
      if (input.parentFolderId) {
        const parent = await this.findFolder(tx, ctx, input.parentFolderId);
        if (parent.projectId !== input.projectId) throw badRequest('folder_other_project', 'The parent folder belongs to another project');
      }
      const created = (await tx.insert(folder).values({
        id: newId(), workspaceId: ctx.workspace.id, projectId: input.projectId, parentFolderId: input.parentFolderId, name: input.name, createdByActorId: ctx.actor.id,
      }).returning())[0]!;
      await audit(tx, ctx, 'folder.created', 'folder', created.id, { projectId: input.projectId, parentFolderId: input.parentFolderId, name: input.name });
      return created;
    });
    return (await this.folderViews(this.db.orm, [row]))[0]!;
  }

  /** Renames or moves a folder. Moving it into itself or into one of its own subfolders is refused. */
  async updateFolder(ctx: RequestContext, id: string, input: z.output<typeof UpdateFolderRequest>): Promise<FolderView> {
    requireCapability(ctx.actor, 'propose');
    const row = await this.db.orm.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.folders:${ctx.workspace.id}`}))`);
      const before = await this.findFolder(tx, ctx, id);
      const patch: Partial<typeof folder.$inferInsert> = { updatedAt: new Date() };
      if (input.name !== undefined) patch.name = input.name;
      if (input.parentFolderId !== undefined && input.parentFolderId !== before.parentFolderId) {
        if (input.parentFolderId) {
          const parent = await this.findFolder(tx, ctx, input.parentFolderId);
          if (parent.projectId !== before.projectId) throw badRequest('folder_other_project', 'A folder moves within its project');
          // Walk up from the new parent: meeting this folder means it would end up inside itself.
          for (let at: string | null = parent.id, steps = 0; at; steps++) {
            if (at === id || steps > 10_000) throw conflict('folder_cycle', 'A folder cannot be moved into itself or into one of its own folders');
            at = (await tx.select({ p: folder.parentFolderId }).from(folder).where(eq(folder.id, at)))[0]?.p ?? null;
          }
        }
        patch.parentFolderId = input.parentFolderId;
      }
      const after = (await tx.update(folder).set(patch).where(eq(folder.id, id)).returning())[0]!;
      await audit(tx, ctx, 'folder.updated', 'folder', id, {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.parentFolderId !== undefined ? { from: before.parentFolderId, to: input.parentFolderId } : {}),
      });
      return after;
    });
    return (await this.folderViews(this.db.orm, [row]))[0]!;
  }

  /** Removes a folder and its subfolders. The sources in them stay, and stay in the project. */
  async removeFolder(ctx: RequestContext, id: string): Promise<void> {
    requireCapability(ctx.actor, 'propose');
    await this.db.orm.transaction(async tx => {
      const row = await this.findFolder(tx, ctx, id);
      await tx.delete(folder).where(eq(folder.id, id));
      await audit(tx, ctx, 'folder.removed', 'folder', id, { projectId: row.projectId, name: row.name });
    });
  }

  // ----- filing --------------------------------------------------------------------------------------

  /**
   * The project sources are filed in, as filing checks it: in this workspace (`404` otherwise) and not archived
   * (`409 project_archived`). Also asked before a file is brought in from a project's page (FilesService), so the
   * person hears it at once rather than when the file has been read.
   */
  async projectToFileIn(exec: Exec, ctx: RequestContext, id: string): Promise<ProjectRow> {
    requireCapability(ctx.actor, 'propose');
    const proj = await this.findProject(exec, ctx, id);
    if (proj.archivedAt) throw conflict('project_archived', 'This project is archived');
    return proj;
  }

  private async assertSources(exec: Exec, ctx: RequestContext, ids: string[]) {
    const found = await exec.select({ id: source.id }).from(source).where(and(eq(source.workspaceId, ctx.workspace.id), inArray(source.id, ids)));
    if (found.length !== new Set(ids).size) throw notFound('Source');
  }

  /**
   * Files sources in a project (optionally as their home) or in a folder (and its project). Filing twice is a no-op.
   * `rule`: a rule files them (ADR-0015 §6), marked so, and undoing the rule takes them out again. A person filing what
   * a rule filed takes it over, so undoing the rule leaves it; a rule never takes over what a person filed.
   */
  async file(
    ctx: RequestContext, input: z.output<typeof FilingRequest>, rule: { id: string } | null = null,
  ): Promise<{ filed: number; tightened: number }> {
    requireCapability(ctx.actor, 'propose');
    return this.db.orm.transaction(tx => this.fileIn(tx, ctx, input, rule));
  }

  /**
   * `file` in the caller's transaction: the one path for filing, also when a person confirms an AI filing suggestion
   * (ADR-0021 §7), so a never-send project tightens the source the same way.
   */
  async fileIn(
    tx: Exec, ctx: RequestContext, input: z.output<typeof FilingRequest>, rule: { id: string } | null = null,
  ): Promise<{ filed: number; tightened: number }> {
    requireCapability(ctx.actor, 'propose');
    const ids = [...new Set(input.sourceIds)];
    await this.assertSources(tx, ctx, ids);
    const target = input.folderId ? await this.findFolder(tx, ctx, input.folderId) : null;
    const proj = await this.projectToFileIn(tx, ctx, target ? target.projectId : input.projectId!);
    let filed = 0;
    for (const sourceId of ids) {
      const intoProject = tx.insert(sourceProject).values({
        workspaceId: ctx.workspace.id, sourceId, projectId: proj.id, filedByActorId: ctx.actor.id, filedByRule: !!rule, ruleId: rule?.id ?? null,
      });
      const inserted = await (rule
        ? intoProject.onConflictDoNothing()
        : intoProject.onConflictDoUpdate({
          target: [sourceProject.sourceId, sourceProject.projectId],
          set: { filedByRule: false, ruleId: null, filedByActorId: ctx.actor.id, filedAt: new Date() },
          setWhere: eq(sourceProject.filedByRule, true),
        })).returning({ id: sourceProject.sourceId });
      let placed = inserted.length > 0;
      if (input.home) {
        await tx.update(sourceProject).set({ isHome: false }).where(and(eq(sourceProject.sourceId, sourceId), eq(sourceProject.isHome, true)));
        await tx.update(sourceProject).set({ isHome: true }).where(and(eq(sourceProject.sourceId, sourceId), eq(sourceProject.projectId, proj.id)));
      } else {
        // A source's first project is its home.
        const home = (await tx.select({ id: sourceProject.projectId }).from(sourceProject).where(and(eq(sourceProject.sourceId, sourceId), eq(sourceProject.isHome, true))))[0];
        if (!home) await tx.update(sourceProject).set({ isHome: true }).where(and(eq(sourceProject.sourceId, sourceId), eq(sourceProject.projectId, proj.id)));
      }
      if (target) {
        const folderRow = tx.insert(folderSource).values({
          workspaceId: ctx.workspace.id, folderId: target.id, sourceId, filedByActorId: ctx.actor.id, ruleId: rule?.id ?? null,
        });
        const intoFolder = await (rule
          ? folderRow.onConflictDoNothing()
          : folderRow.onConflictDoUpdate({
            target: [folderSource.folderId, folderSource.sourceId],
            set: { ruleId: null, filedByActorId: ctx.actor.id, filedAt: new Date() },
            setWhere: isNotNull(folderSource.ruleId),
          })).returning({ id: folderSource.sourceId });
        placed ||= intoFolder.length > 0;
      }
      if (placed) filed++;
    }
    const tightened = proj.neverSendDefault
      ? await this.sources.tightenForPolicy(tx, ctx, ids, { cause: 'project_never_send', projectId: proj.id })
      : 0;
    await audit(tx, ctx, 'source.filed', 'project', proj.id, { sourceIds: ids, folderId: target?.id ?? null, home: input.home, ruleId: rule?.id ?? null, tightened });
    return { filed, tightened };
  }

  /** Sources left without a home project get their earliest remaining project as home. */
  async rehome(tx: Exec, sourceIds: string[]): Promise<void> {
    const ids = [...new Set(sourceIds)];
    if (!ids.length) return;
    await tx.execute(sql`UPDATE source_project sp SET is_home = true FROM (
        SELECT DISTINCT ON (source_id) source_id, project_id FROM source_project
        WHERE source_id IN (${sql.join(ids.map(i => sql`${i}`), sql`, `)})
          AND source_id NOT IN (SELECT source_id FROM source_project WHERE is_home)
        ORDER BY source_id, filed_at, project_id) first
      WHERE sp.source_id = first.source_id AND sp.project_id = first.project_id`);
  }

  /** Takes sources out of a project (and all its folders) or out of one folder. The sources stay. */
  async unfile(ctx: RequestContext, input: z.output<typeof UnfilingRequest>): Promise<{ removed: number }> {
    requireCapability(ctx.actor, 'propose');
    const ids = [...new Set(input.sourceIds)];
    return this.db.orm.transaction(async tx => {
      let removed = 0;
      if (input.folderId) {
        const target = await this.findFolder(tx, ctx, input.folderId);
        removed = (await tx.delete(folderSource).where(and(eq(folderSource.folderId, target.id), inArray(folderSource.sourceId, ids))).returning()).length;
        await audit(tx, ctx, 'source.unfiled', 'folder', target.id, { sourceIds: ids });
      } else {
        const proj = await this.findProject(tx, ctx, input.projectId!);
        const folders = await tx.select({ id: folder.id }).from(folder).where(eq(folder.projectId, proj.id));
        if (folders.length) await tx.delete(folderSource).where(and(inArray(folderSource.folderId, folders.map(f => f.id)), inArray(folderSource.sourceId, ids)));
        removed = (await tx.delete(sourceProject).where(and(eq(sourceProject.projectId, proj.id), inArray(sourceProject.sourceId, ids))).returning()).length;
        await this.rehome(tx, ids);
        await audit(tx, ctx, 'source.unfiled', 'project', proj.id, { sourceIds: ids });
      }
      return { removed };
    });
  }

  /** Where each source is filed: its projects (home first) and its folders with their paths. */
  async filingOf(exec: Exec, workspaceId: string, sourceIds: string[]): Promise<Map<string, SourceFiling>> {
    const out = new Map<string, SourceFiling>(sourceIds.map(id => [id, { sourceId: id, projects: [], folders: [] }]));
    if (!sourceIds.length) return out;
    const projects = await exec.select({ sourceId: sourceProject.sourceId, id: project.id, name: project.name, isHome: sourceProject.isHome, byRule: sourceProject.filedByRule })
      .from(sourceProject).innerJoin(project, eq(project.id, sourceProject.projectId))
      .where(and(eq(project.workspaceId, workspaceId), inArray(sourceProject.sourceId, sourceIds)))
      .orderBy(desc(sourceProject.isHome), asc(sql`lower(${project.name})`));
    for (const p of projects) out.get(p.sourceId)!.projects.push({ id: p.id, name: p.name, isHome: p.isHome, filedByRule: p.byRule });
    const placed = await exec.select({ sourceId: folderSource.sourceId, folderId: folderSource.folderId }).from(folderSource)
      .where(and(eq(folderSource.workspaceId, workspaceId), inArray(folderSource.sourceId, sourceIds)));
    if (placed.length) {
      const all = await exec.select().from(folder).where(eq(folder.workspaceId, workspaceId));
      const byId = new Map(all.map(f => [f.id, f]));
      const names = new Map((await exec.select({ id: project.id, name: project.name }).from(project).where(eq(project.workspaceId, workspaceId))).map(p => [p.id, p.name]));
      for (const p of placed) {
        const f = byId.get(p.folderId);
        if (!f) continue;
        const path: string[] = [];
        for (let at: FolderRow | undefined = f, steps = 0; at && steps < 1000; steps++) {
          path.unshift(at.name);
          at = at.parentFolderId ? byId.get(at.parentFolderId) : undefined;
        }
        path.unshift(names.get(f.projectId) ?? '');
        out.get(p.sourceId)!.folders.push({ id: f.id, name: f.name, projectId: f.projectId, path });
      }
    }
    return out;
  }

  async sourceFiling(ctx: RequestContext, sourceId: string): Promise<SourceFiling> {
    requireCapability(ctx.actor, 'read');
    await this.assertSources(this.db.orm, ctx, [sourceId]);
    return (await this.filingOf(this.db.orm, ctx.workspace.id, [sourceId])).get(sourceId)!;
  }

  /** Where each of several sources is filed, in the order asked; ids not in the workspace are left out. */
  async sourceFilings(ctx: RequestContext, sourceIds: string[]): Promise<SourceFiling[]> {
    requireCapability(ctx.actor, 'read');
    const known = new Set((await this.db.orm.select({ id: source.id }).from(source)
      .where(and(eq(source.workspaceId, ctx.workspace.id), inArray(source.id, sourceIds)))).map(r => r.id));
    const ids = sourceIds.filter(id => known.has(id));
    const filings = await this.filingOf(this.db.orm, ctx.workspace.id, ids);
    return ids.map(id => filings.get(id)!);
  }

  // ----- browsing and saved views -------------------------------------------------------------------

  /**
   * The condition on `source` that puts a source in a saved view, as Files and folders lists it (browse, with every
   * source whether in use or archived). An organising run's list and the count of what is still to organise read the
   * same views (organise-run.service.ts, ADR-0021 §2, §9).
   */
  async viewCondition(ctx: RequestContext, view: BrowseView): Promise<SQL> {
    switch (view) {
      case 'unfiled':
        return notExists(this.db.orm.select({ one: sql`1` }).from(sourceProject).where(eq(sourceProject.sourceId, source.id)));
      case 'never_sent':
        return eq(source.aiAllowed, false);
      case 'waiting':
        return sql`${source.id} IN (SELECT e.source_id FROM record_evidence e JOIN record r ON r.id = e.record_id WHERE r.review_state = 'candidate' AND r.workspace_id = ${ctx.workspace.id})`;
      case 'decided_now': {
        const current = await currentRecordRows(this.db.orm, ctx.workspace.id, 'decision');
        const ids = current.map(r => r.id);
        return ids.length
          ? sql`${source.id} IN (SELECT source_id FROM record_evidence WHERE source_id IS NOT NULL AND record_id IN (${sql.join(ids.map(i => sql`${i}`), sql`, `)}))`
          : sql`false`;
      }
      case 'replaced':
        return sql`${source.id} IN (SELECT e.source_id FROM record_evidence e JOIN record r ON r.id = e.record_id
          WHERE r.workspace_id = ${ctx.workspace.id} AND r.review_state = 'confirmed'
            AND EXISTS (SELECT 1 FROM record s WHERE s.supersedes_record_id = r.id AND s.review_state = 'confirmed'))`;
    }
  }

  /**
   * Sources of a folder, a project or a saved view, newest first. `ai` (#18): never-send sources are left out.
   * `archived` narrows any of them to sources in use or to archived ones; each item's `source.archivedAt` says which.
   */
  async browse(ctx: RequestContext, query: z.output<typeof BrowseQuery>, ai = false): Promise<BrowseResponse & { withheld: number }> {
    requireCapability(ctx.actor, 'read');
    const conditions: Array<SQL | undefined> = [eq(source.workspaceId, ctx.workspace.id)];
    if (query.folderId) {
      await this.findFolder(this.db.orm, ctx, query.folderId);
      conditions.push(sql`${source.id} IN (SELECT source_id FROM folder_source WHERE folder_id = ${query.folderId})`);
    } else if (query.projectId) {
      await this.findProject(this.db.orm, ctx, query.projectId);
      conditions.push(sql`${source.id} IN (SELECT source_id FROM source_project WHERE project_id = ${query.projectId})`);
      if (query.scope === 'top') {
        conditions.push(sql`${source.id} NOT IN (SELECT fs.source_id FROM folder_source fs JOIN folder f ON f.id = fs.folder_id WHERE f.project_id = ${query.projectId})`);
      }
    }
    if (query.view) conditions.push(await this.viewCondition(ctx, query.view));
    if (query.labelId) {
      conditions.push(sql`${source.id} IN (SELECT source_id FROM label_assignment
        WHERE label_id = ${query.labelId} AND state = 'confirmed' AND source_id IS NOT NULL AND workspace_id = ${ctx.workspace.id})`);
    }
    if (query.q) conditions.push(ilike(source.title, `%${query.q.replace(/[\\%_]/g, c => `\\${c}`)}%`));
    // Decision 30 (2026-12-15), "All N": the place without the archived filter, for the counts on Active, Archived, All.
    const everyArchived = and(...conditions, ai ? eq(source.aiAllowed, true) : undefined);
    // ADR-0023 §5: Active, Archived or All. Left out is All, as before the filter existed. Part of `base`, so the
    // page, `total` and the AI context's withheld count all follow it.
    if (query.archived === 'active') conditions.push(isNull(source.archivedAt));
    else if (query.archived === 'archived') conditions.push(isNotNull(source.archivedAt));
    const base = and(...conditions);
    const where = ai ? and(base, eq(source.aiAllowed, true)) : base;
    const [rows, total, withheld, split] = await Promise.all([
      this.db.orm.select().from(source).where(where).orderBy(desc(source.createdAt), desc(source.id)).limit(query.limit).offset(query.offset),
      this.db.orm.select({ n: count() }).from(source).where(where),
      ai ? this.db.orm.select({ n: count() }).from(source).where(and(base, eq(source.aiAllowed, false))) : Promise.resolve([{ n: 0 }]),
      // One count over the place, split in the same statement: sources in use and archived ones.
      this.db.orm.select({
        active: sql<number>`count(*) FILTER (WHERE ${source.archivedAt} IS NULL)`,
        archived: sql<number>`count(*) FILTER (WHERE ${source.archivedAt} IS NOT NULL)`,
      }).from(source).where(everyArchived),
    ]);
    const views = await toSourceViews(this.db.orm, rows);
    const filing = await this.filingOf(this.db.orm, ctx.workspace.id, rows.map(r => r.id));
    return {
      items: views.map(v => ({ source: v, filing: filing.get(v.id)! })),
      total: Number(total[0]?.n ?? 0),
      byArchived: { active: Number(split[0]?.active ?? 0), archived: Number(split[0]?.archived ?? 0) },
      withheld: Number(withheld[0]?.n ?? 0),
    };
  }

  // ----- a person's settings ------------------------------------------------------------------------

  async settings(ctx: RequestContext): Promise<PersonSettings> {
    requireCapability(ctx.actor, 'read');
    const rows = await this.db.orm.select().from(personSetting).where(and(eq(personSetting.workspaceId, ctx.workspace.id), eq(personSetting.actorId, ctx.actor.id)));
    const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const r of rows) if (r.key in DEFAULT_SETTINGS) out[r.key] = r.value;
    return out as PersonSettings;
  }

  async updateSettings(ctx: RequestContext, input: z.output<typeof UpdatePersonSettings>): Promise<PersonSettings> {
    requireCapability(ctx.actor, 'read');
    await this.db.orm.transaction(async tx => {
      for (const [key, value] of Object.entries(input)) {
        if (value === undefined) continue;
        await tx.insert(personSetting).values({ workspaceId: ctx.workspace.id, actorId: ctx.actor.id, key, value })
          .onConflictDoUpdate({ target: [personSetting.workspaceId, personSetting.actorId, personSetting.key], set: { value, updatedAt: new Date() } });
      }
      await audit(tx, ctx, 'settings.updated', 'actor', ctx.actor.id, { changes: input });
    });
    return this.settings(ctx);
  }

  // ----- a person's visits (ADR-0015 §3, "what changed since your last visit") ------------------------

  /**
   * Notes that the person is here and answers when their previous visit ended. One row per person and workspace
   * (`person_setting`, key `visit`, never part of their settings). A visit ends after VISIT_GAP_MINUTES without
   * one; the first call after such a gap starts a new visit and remembers when the last one ended. One statement, so
   * the pages and calls of one moment agree on which visit they belong to. No audit event: it changes nothing.
   * `opened`, on a page that shows one item, also puts that item first in the person's list (noteOpened).
   */
  /**
   * When the person's previous visit ended, as the visit call of this same page answers it, whether that call has run
   * yet or not: once it has, the stored `previousVisitAt`; before it, a gap since `lastSeenAt` means this page starts a
   * new visit, whose previous one ended then. Reads only.
   */
  async previousVisitAt(ctx: RequestContext): Promise<string | null> {
    const row = (await this.db.orm.select({ value: personSetting.value }).from(personSetting).where(and(
      eq(personSetting.workspaceId, ctx.workspace.id), eq(personSetting.actorId, ctx.actor.id), eq(personSetting.key, VISIT_KEY),
    )))[0];
    const value = (row?.value ?? {}) as { lastSeenAt?: unknown; previousVisitAt?: unknown };
    const lastSeen = typeof value.lastSeenAt === 'string' ? value.lastSeenAt : null;
    if (lastSeen && Date.parse(lastSeen) < Date.now() - VISIT_GAP_MINUTES * 60_000) return new Date(lastSeen).toISOString();
    return typeof value.previousVisitAt === 'string' ? new Date(value.previousVisitAt).toISOString() : null;
  }

  async visit(ctx: RequestContext, input: VisitRequest = {}): Promise<VisitResponse> {
    requireCapability(ctx.actor, 'read');
    if (input.opened) requireOwnPerson(ctx);
    const now = new Date();
    const at = now.toISOString();
    const gapStart = new Date(now.getTime() - VISIT_GAP_MINUTES * 60_000).toISOString();
    const first = JSON.stringify({ lastSeenAt: at, visitStartedAt: at, previousVisitAt: null });
    const result = await this.db.orm.execute(sql`
      INSERT INTO person_setting (workspace_id, actor_id, key, value, updated_at)
      VALUES (${ctx.workspace.id}, ${ctx.actor.id}, ${VISIT_KEY}, ${first}::jsonb, ${at}::timestamptz)
      ON CONFLICT (workspace_id, actor_id, key) DO UPDATE SET
        value = CASE
          WHEN COALESCE((person_setting.value->>'lastSeenAt')::timestamptz, '-infinity') < ${gapStart}::timestamptz
            THEN jsonb_build_object('lastSeenAt', ${at}::text, 'visitStartedAt', ${at}::text, 'previousVisitAt', person_setting.value->'lastSeenAt')
          ELSE person_setting.value || jsonb_build_object('lastSeenAt', ${at}::text)
        END,
        updated_at = ${at}::timestamptz
      RETURNING value`);
    const value = (result.rows[0]?.value ?? {}) as { visitStartedAt?: unknown; previousVisitAt?: unknown };
    if (input.opened) await this.noteOpened(ctx, input.opened, at);
    return {
      visitStartedAt: typeof value.visitStartedAt === 'string' ? value.visitStartedAt : at,
      previousVisitAt: typeof value.previousVisitAt === 'string' ? value.previousVisitAt : null,
    };
  }

  // ----- what a person opened last (ADR-0023 §9 item 2: "Where you stopped" and Recent) --------------------------

  /**
   * Puts the item first in the person's list (`person_setting`, key `recent`): an earlier entry for the same id goes,
   * and the list keeps the newest RECENT_ITEMS_KEPT. One statement, so two pages opened at once both land. An item that
   * is not in the workspace is not noted (the statement inserts and updates nothing). Like the visit, not audited: it
   * changes nothing in the workspace, and an audit event would tell others what the person read.
   */
  private async noteOpened(ctx: RequestContext, item: OpenedItem, at: string): Promise<void> {
    // Ids in one spelling, so the same item is never kept twice.
    const id = item.id.toLowerCase();
    const exists = item.kind === 'record'
      ? sql`SELECT 1 FROM record WHERE id = ${id}::uuid AND workspace_id = ${ctx.workspace.id}::uuid`
      : item.kind === 'chat'
        ? sql`SELECT 1 FROM chat WHERE source_id = ${id}::uuid AND workspace_id = ${ctx.workspace.id}::uuid`
        : sql`SELECT 1 FROM source WHERE id = ${id}::uuid AND workspace_id = ${ctx.workspace.id}::uuid`;
    const where = item.kind === 'source' && item.position && Object.keys(item.position).length
      ? { position: { ...item.position, ...(item.position.markId ? { markId: item.position.markId.toLowerCase() } : {}) } }
      : {};
    const entry = JSON.stringify({ kind: item.kind, id, openedAt: at, ...where });
    await this.db.orm.execute(sql`
      INSERT INTO person_setting (workspace_id, actor_id, key, value, updated_at)
      SELECT ${ctx.workspace.id}::uuid, ${ctx.actor.id}::uuid, ${RECENT_KEY}::text,
        jsonb_build_object('items', jsonb_build_array(${entry}::jsonb)), ${at}::timestamptz
      WHERE EXISTS (${exists})
      ON CONFLICT (workspace_id, actor_id, key) DO UPDATE SET
        value = jsonb_build_object('items', (
          SELECT jsonb_agg(kept.e ORDER BY kept.n) FROM (
            SELECT listed.e, listed.n FROM (
              SELECT ${entry}::jsonb AS e, 0::bigint AS n
              UNION ALL
              SELECT old.e, old.n FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(person_setting.value->'items') = 'array' THEN person_setting.value->'items' ELSE '[]'::jsonb END
              ) WITH ORDINALITY AS old(e, n)
              WHERE old.e->>'id' IS DISTINCT FROM ${id}::text
            ) listed
            ORDER BY listed.n
            LIMIT ${RECENT_ITEMS_KEPT}::int
          ) kept
        )),
        updated_at = ${at}::timestamptz`);
  }

  /**
   * `GET /v1/me/recent`: the person's own list, newest first, each item with its title as it is now. Only ever the
   * caller's own (there is no way to name another person, and no role reads another's). An item that no longer exists
   * in the workspace (deleted since) is left out and counted, never shown with its old title. With `extent=true`, each
   * item also says how far the person got in it (owner decision 24, recent-extent.ts). In an AI context (#18) nothing
   * is answered: 409 `ai_not_allowed`.
   */
  async recent(ctx: RequestContext, query: Pick<RecentQuery, 'limit'> & Partial<RecentQuery>, aiContext = false): Promise<RecentResponse> {
    requireOwnPerson(ctx);
    if (aiContext) throw aiNotAllowed('What a person opened is theirs alone; an AI client never receives it', {});
    const row = (await this.db.orm.select({ value: personSetting.value }).from(personSetting).where(and(
      eq(personSetting.workspaceId, ctx.workspace.id), eq(personSetting.actorId, ctx.actor.id), eq(personSetting.key, RECENT_KEY),
    )))[0];
    const kept = storedRecent(row?.value);
    const idsOf = (kind: StoredOpened['kind']) => kept.filter(k => k.kind === kind).map(k => k.id);
    const [sourceIds, recordIds, chatIds] = [idsOf('source'), idsOf('record'), idsOf('chat')];
    const ws = ctx.workspace.id;
    const [sources, records, chats] = await Promise.all([
      sourceIds.length
        ? this.db.orm.select({ id: source.id, title: source.title, aiAllowed: source.aiAllowed, archivedAt: source.archivedAt }).from(source)
          .where(and(eq(source.workspaceId, ws), inArray(source.id, sourceIds)))
        : [],
      recordIds.length
        ? this.db.orm.select({ id: record.id, title: record.title, aiAllowed: record.aiAllowed }).from(record)
          .where(and(eq(record.workspaceId, ws), inArray(record.id, recordIds)))
        : [],
      chatIds.length
        ? this.db.orm.select({ id: chat.sourceId, title: source.title, aiAllowed: source.aiAllowed, archivedAt: source.archivedAt }).from(chat)
          .innerJoin(source, and(eq(source.id, chat.sourceId), eq(source.workspaceId, chat.workspaceId)))
          .where(and(eq(chat.workspaceId, ws), inArray(chat.sourceId, chatIds)))
        : [],
    ]);
    const current = new Map<string, { title: string; aiAllowed: boolean; archivedAt: Date | null }>([
      ...sources.map(s => [`source:${s.id}`, s] as const),
      ...records.map(r => [`record:${r.id}`, { ...r, archivedAt: null }] as const),
      ...chats.map(c => [`chat:${c.id}`, c] as const),
    ]);
    const items: RecentItem[] = [];
    let leftOut = 0;
    for (const k of kept) {
      const found = current.get(`${k.kind}:${k.id}`);
      if (!found) {
        leftOut++;
        continue;
      }
      items.push({
        kind: k.kind, id: k.id, title: found.title, openedAt: k.openedAt, position: k.kind === 'source' ? k.position ?? null : null,
        aiAllowed: found.aiAllowed, archivedAt: iso(found.archivedAt),
      });
    }
    const answered = items.slice(0, query.limit);
    if (query.extent !== 'true') return { items: answered, leftOut };
    // Owner decision 24: how far the person got in each, from the item as it is now (recent-extent.ts).
    const extents = await extentsOf(this.db.orm, ws, answered);
    return { items: answered.map(i => ({ ...i, extent: extents.get(extentKey(i)) ?? null })), leftOut };
  }

  /** `DELETE /v1/me/recent`: the person's list is gone; the next page they open starts a new one. Not audited (noteOpened). */
  async clearRecent(ctx: RequestContext): Promise<void> {
    requireOwnPerson(ctx);
    await this.db.orm.delete(personSetting).where(and(
      eq(personSetting.workspaceId, ctx.workspace.id), eq(personSetting.actorId, ctx.actor.id), eq(personSetting.key, RECENT_KEY),
    ));
  }
}
