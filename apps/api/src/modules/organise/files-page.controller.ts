// Files and folders in one call (owner's page budget, 21 Dec 2026: at most 6 calls in 2 rounds and 150 KB a page). The
// page made 12 calls of its own in two rounds: the projects, every folder, the list, the place's suggestions (up to 500
// read only to count them per source), six counts for the tree's saved views, then the chosen item's suggestions and
// every actor. `GET /v1/files/page` answers them at once on the server, with batched queries.
import { Controller, Get, Headers, Inject, Query } from '@nestjs/common';
import {
  AI_CONTEXT_HEADER, BrowseQuery, BrowseView, FilesPageQuery, ListFoldersQuery, ListSuggestionsQuery,
  type BrowseCounts, type FilesPageResponse, type SourceFiling, type SourceView,
} from '@poii/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { aiContextRequested, aiNotAllowed } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { AppError } from '../../common/errors.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { parse } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { actor, source } from '../../db/schema/index.js';
import { SuggestionsService } from '../labels/suggestions.service.js';
import { toSourceViews } from '../sources/sources.repository.js';
import { OrganiseService } from './organise.service.js';

@Controller('v1/files')
export class FilesPageController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(OrganiseService) private readonly organise: OrganiseService,
    @Inject(SuggestionsService) private readonly suggestions: SuggestionsService,
  ) {}

  @Get('page')
  async page(@Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined): Promise<FilesPageResponse> {
    requireCapability(ctx.actor, 'read');
    if (aiContextRequested(aiContext)) throw aiNotAllowed('Files and folders is a person\'s page; an AI client reads the lists themselves', {});
    const { item, suggestionsLimit, ...place } = parse(FilesPageQuery, query);
    const browseOf = (q: Record<string, unknown>) => this.organise.browse(ctx, parse(BrowseQuery, q), false).then(({ withheld: _w, ...view }) => view);
    const archived = place.archived;
    // The suggestions waiting here: in this folder, or in this project, or (everywhere and in saved views) all of them.
    const where = place.view ? {} : place.folderId ? { folderId: place.folderId } : place.projectId ? { projectId: place.projectId } : {};
    const [projects, folders, browse, here, everything, ...views] = await Promise.all([
      this.organise.listProjects(ctx, true),
      this.organise.listAllFolders(ctx, parse(ListFoldersQuery, { archived: 'true' })),
      browseOf(place),
      this.suggestions.list(ctx, parse(ListSuggestionsQuery, { ...where, limit: 1 }), false),
      browseOf({ archived, limit: 1 }),
      ...BrowseView.options.map(view => browseOf({ view, archived, limit: 1 })),
    ]);
    const counts: BrowseCounts = {
      everything: everything.total,
      views: Object.fromEntries(BrowseView.options.map((view, i) => [view, views[i]!.total])) as BrowseCounts['views'],
    };
    // Nothing active here: how many archived files the place holds, so the empty place says so and leads to them.
    const hiddenArchived = archived === 'active' && !place.offset && browse.items.length === 0
      ? (await browseOf({ ...place, archived: 'archived', offset: 0, limit: 1 })).total
      : 0;
    // Folders of projects in use, and of an archived one only while it is in view (by project, or by one of its folders).
    const inUse = new Set(projects.filter(p => !p.archivedAt).map(p => p.id));
    const inView = place.projectId ?? folders.items.find(f => f.id === place.folderId)?.projectId;
    const shownFolders = folders.items.filter(f => inUse.has(f.projectId) || f.projectId === inView);

    // The item whose details show: the one asked for, or else the first one listed.
    const listed = item ? browse.items.find(i => i.source.id === item) : browse.items[0];
    let chosen: FilesPageResponse['chosen'] = null;
    let chosenItem: { source: SourceView; filing: SourceFiling } | null = listed ?? null;
    if (item && !listed) {
      try {
        const filing = await this.organise.sourceFiling(ctx, item);
        const rows = await this.db.orm.select().from(source).where(and(eq(source.workspaceId, ctx.workspace.id), eq(source.id, item)));
        const [view] = await toSourceViews(this.db.orm, rows);
        chosenItem = view ? { source: view, filing } : null;
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        chosen = { problem: { status: error.status, error: error.code, message: error.message } };
      }
    }
    const [bySource, chosenSuggestions] = await Promise.all([
      this.suggestions.waitingBySource(ctx, browse.items.map(i => i.source.id)),
      chosenItem ? this.suggestions.list(ctx, parse(ListSuggestionsQuery, { sourceId: chosenItem.source.id, limit: suggestionsLimit }), false) : null,
    ]);
    if (chosenItem && chosenSuggestions) {
      const { withheld: _w, ...suggestions } = chosenSuggestions;
      chosen = { ...chosenItem, suggestions };
    }
    const named = [...new Set((chosenSuggestions?.items ?? []).flatMap(s => [s.madeByActorId, s.requestedByActorId, s.decidedByActorId]).filter((id): id is string => !!id))];
    const actors = named.length
      ? await this.db.orm.select({ id: actor.id, displayName: actor.displayName }).from(actor).where(and(eq(actor.workspaceId, ctx.workspace.id), inArray(actor.id, named)))
      : [];
    return {
      projects,
      folders: shownFolders,
      browse,
      counts,
      hiddenArchived,
      waiting: { total: here.total, bySource: [...bySource].map(([sourceId, count]) => ({ sourceId, count })) },
      chosen,
      actors,
    };
  }
}
