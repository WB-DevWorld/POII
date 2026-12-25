// A project's page in one call (owner's page budget, 21 Dec 2026: at most 6 calls in 2 rounds a page). The page read
// every project twice (its title and its page) to find this one, then its section's lists; Connections then read the
// import batches, every actor and the links: up to 8 calls in 4 rounds. `GET /v1/projects/:id/page` reads one project
// and its section's parts at once.
import { Controller, Get, Headers, Inject, Param, Query } from '@nestjs/common';
import {
  AI_CONTEXT_HEADER, BrowseQuery, ListSuggestionsQuery, PROJECT_OVERVIEW_ROWS, PROJECT_TIMELINE_MAX, ProjectPageQuery,
  type CurrentDecision, type ProjectPageResponse, type RecordSummary,
} from '@poii/contracts';
import { aiContextRequested, aiNotAllowed } from '../../ai/disclosure.js';
import { can, requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { IdentityService } from '../identity/identity.service.js';
import { ImportLibraryService } from '../import-library/import-library.service.js';
import { SuggestionsService } from '../labels/suggestions.service.js';
import { LinksService } from '../sources/links.service.js';
import { ViewsService, type DecisionsPage } from '../views/views.service.js';
import { OrganiseService } from './organise.service.js';

@Controller('v1/projects')
export class ProjectPageController {
  constructor(
    @Inject(OrganiseService) private readonly organise: OrganiseService,
    @Inject(ViewsService) private readonly views: ViewsService,
    @Inject(SuggestionsService) private readonly suggestions: SuggestionsService,
    @Inject(ImportLibraryService) private readonly library: ImportLibraryService,
    @Inject(IdentityService) private readonly identity: IdentityService,
    @Inject(LinksService) private readonly links: LinksService,
  ) {}

  @Get(':id/page')
  async page(
    @Ctx() ctx: RequestContext, @Param('id') rawId: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
  ): Promise<ProjectPageResponse> {
    requireCapability(ctx.actor, 'read');
    if (aiContextRequested(aiContext)) throw aiNotAllowed('A project\'s page is a person\'s page; an AI client reads the picture of the project', {});
    const id = parseId(rawId);
    const q = parse(ProjectPageQuery, query);
    const { section } = q;
    const records = section === 'overview' || section === 'records';
    const connections = section === 'connections';
    // The project first: 404 before anything else is read.
    const project = await this.organise.getProject(ctx, id);
    const [decisions, questions, browsed, folders, waiting, figures, batches, actors, timeline] = await Promise.all([
      records
        ? this.views.currentDecisionsPage(ctx, false, { projectId: id, limit: section === 'overview' ? PROJECT_OVERVIEW_ROWS : undefined }) as Promise<DecisionsPage<CurrentDecision>>
        : null,
      records ? this.views.openQuestions(ctx, false, { projectId: id }) as Promise<RecordSummary[]> : null,
      this.organise.browse(ctx, parse(BrowseQuery, {
        projectId: id, scope: 'all', limit: section === 'records' || section === 'timeline' ? 1 : q.sourcesLimit, offset: section === 'files' ? q.offset : 0,
      }), false),
      section === 'files' ? this.organise.listFolders(ctx, id) : null,
      section === 'overview' ? this.suggestions.list(ctx, parse(ListSuggestionsQuery, { projectId: id, limit: 1 }), false).then(r => r.total) : null,
      this.organise.projectPageFigures(ctx, project, section === 'overview'),
      connections && can(ctx.actor, 'propose') ? this.library.listBatches(ctx) : null,
      connections ? this.identity.listActors(ctx) : null,
      section === 'timeline' ? this.organise.timeline(ctx, id, { limit: Math.min(q.sourcesLimit, PROJECT_TIMELINE_MAX), offset: q.offset }) : null,
    ]);
    const { withheld: _w, ...browse } = browsed;
    const linked = connections ? browse.items.slice(0, q.linksRead).map(i => i.source.id) : [];
    const links = linked.length ? (await this.links.forSources(ctx, linked, {}, false)).items : [];
    const shown = <T>(rows: T[] | null) => (rows && section === 'overview' ? rows.slice(0, PROJECT_OVERVIEW_ROWS) : rows);
    return {
      project,
      decisions: decisions?.items ?? null,
      decisionsTotal: decisions?.total ?? null,
      decisionsNextCursor: decisions?.nextCursor ?? null,
      questions: shown(questions),
      browse,
      folders,
      waiting,
      ...figures,
      connections: connections
        ? { batches, connectors: (actors ?? []).filter(a => a.details.via === 'connector'), links }
        : null,
      timeline,
    };
  }
}
