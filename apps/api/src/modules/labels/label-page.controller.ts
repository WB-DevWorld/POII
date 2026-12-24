// A label's page in one call (owner's page budget, 21 Dec 2026: at most 6 calls in 2 rounds a page). The page read the
// label, then the topics, its assignments, the sources tagged with it, its suggestions and every actor (to name who made
// them): seven calls in two rounds after the session check. `GET /v1/labels/:id/page` reads them at once and names only
// the actors its suggestions name.
import { Controller, Get, Headers, Inject, Param, Query } from '@nestjs/common';
import { AI_CONTEXT_HEADER, BrowseQuery, LabelPageQuery, ListAssignmentsQuery, ListLabelsQuery, ListSuggestionsQuery, type AssignmentWithTarget, type LabelPageResponse } from '@poii/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { aiContextRequested, aiNotAllowed } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { parse } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { actor } from '../../db/schema/index.js';
import { OrganiseService } from '../organise/organise.service.js';
import { LabelsService } from './labels.service.js';
import { SuggestionsService } from './suggestions.service.js';

/** As the page read them itself. */
const TOPICS_READ = 500;
const ASSIGNMENTS_READ = 500;
const SUGGESTIONS_READ = 100;

@Controller('v1/labels')
export class LabelPageController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(LabelsService) private readonly labels: LabelsService,
    @Inject(SuggestionsService) private readonly suggestions: SuggestionsService,
    @Inject(OrganiseService) private readonly organise: OrganiseService,
  ) {}

  @Get(':id/page')
  async page(
    @Ctx() ctx: RequestContext, @Param('id') rawId: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
  ): Promise<LabelPageResponse> {
    requireCapability(ctx.actor, 'read');
    if (aiContextRequested(aiContext)) throw aiNotAllowed('A label\'s page is a person\'s page; an AI client reads the label and its assignments', {});
    const id = parseId(rawId);
    const q = parse(LabelPageQuery, query);
    const [label, topics, assignments, browse, suggested] = await Promise.all([
      this.labels.get(ctx, id),
      this.labels.list(ctx, parse(ListLabelsQuery, { kind: 'topic', limit: TOPICS_READ, archived: 'true' })),
      this.labels.assignments(ctx, parse(ListAssignmentsQuery, { labelId: id, limit: ASSIGNMENTS_READ, include: 'targets' }), false),
      this.organise.browse(ctx, parse(BrowseQuery, { labelId: id, limit: q.sourcesLimit, offset: q.offset || undefined }), false),
      this.suggestions.list(ctx, parse(ListSuggestionsQuery, { labelId: id, kind: 'label', limit: SUGGESTIONS_READ }), false),
    ]);
    if (label.mergedIntoLabelId) return { label, topics: null, assignments: null, browse: null, suggestions: null, actors: [] };
    const { withheld: _w, ...suggestions } = suggested;
    const { withheld: _b, ...view } = browse;
    const named = new Set<string>();
    for (const s of suggestions.items) for (const a of [s.madeByActorId, s.requestedByActorId, s.decidedByActorId]) if (a) named.add(a);
    const actors = named.size
      ? await this.db.orm.select({ id: actor.id, displayName: actor.displayName }).from(actor)
        .where(and(eq(actor.workspaceId, ctx.workspace.id), inArray(actor.id, [...named])))
      : [];
    return { label, topics, assignments: assignments.items as AssignmentWithTarget[], browse: view, suggestions, actors };
  }
}
