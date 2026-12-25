// The current picture in one call (owner's page budget, 21 Dec 2026: at most 6 calls in 2 rounds and 150 KB a page).
// The page read every project, then every decision in force (twice when showing an area or a past day), every open
// question, 200 records waiting for review to show ten, and the changes: over 450 KB on a busy workspace. `GET
// /v1/picture/page` reads them at once on the server and sends the first of each list with how many there are.
import { Controller, Get, Headers, Inject, Query } from '@nestjs/common';
import {
  AI_CONTEXT_HEADER, ChangesQuery, ListRecordsQuery, PicturePageQuery, type CurrentDecision, type PicturePageResponse, RecordSummary,
} from '@poii/contracts';
import { aiContextRequested, aiNotAllowed } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { OrganiseService } from '../organise/organise.service.js';
import { RecordsService } from '../records/records.service.js';
import { ViewsService, type DecisionsPage } from './views.service.js';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

@Controller('v1/picture')
export class PicturePageController {
  constructor(
    @Inject(ViewsService) private readonly views: ViewsService,
    @Inject(RecordsService) private readonly records: RecordsService,
    @Inject(OrganiseService) private readonly organise: OrganiseService,
  ) {}

  @Get('page')
  async page(@Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined): Promise<PicturePageResponse> {
    requireCapability(ctx.actor, 'read');
    if (aiContextRequested(aiContext)) throw aiNotAllowed('The picture\'s page is a person\'s page; an AI client reads /v1/decisions/current', {});
    const q = parse(PicturePageQuery, query);
    const [projects, previousVisitAt] = await Promise.all([
      this.organise.listProjects(ctx, false),
      q.since === 'visit' ? this.organise.previousVisitAt(ctx) : null,
    ]);
    const areaId = q.projectId && projects.some(p => p.id === q.projectId) ? q.projectId : null;
    const options = { asOf: q.asOf ? new Date(q.asOf) : undefined, projectId: areaId ?? undefined };
    const sinceAt = q.since === 'visit' ? previousVisitAt ?? new Date(Date.now() - WEEK_MS).toISOString() : q.since;
    const narrowed = !!options.asOf || !!areaId;
    const [decisions, questions, waiting, waitingCount, changes] = await Promise.all([
      this.views.currentDecisionsPage(ctx, false, { ...options, limit: q.decisionsLimit }) as Promise<DecisionsPage<CurrentDecision>>,
      this.views.openQuestions(ctx, false, options) as Promise<RecordSummary[]>,
      q.waitingShown ? this.records.list(ctx, parse(ListRecordsQuery, { reviewState: 'candidate', limit: q.waitingShown }), false) as Promise<RecordSummary[]> : [],
      this.records.count(ctx, { reviewState: 'candidate' }),
      this.views.changes(ctx, parse(ChangesQuery, { since: sinceAt, limit: q.changesLimit }), false),
    ]);
    // What the page names: the decision now in force that replaced one shown as it was on a day, and the decision a
    // shown confirmation made current when it replaced others (lib/picture.ts replacedByIndex and replacementIn).
    const shownIds = new Set(decisions.items.map(d => d.record.id));
    const since = options.asOf ? await this.views.replacedBy(ctx, [...shownIds], false) : [];
    const wanted = new Set([...since.map(r => r.by.id), ...changes.filter(c => c.changeKind === 'confirm').map(c => c.record.id)]);
    // Not repeated: today and for every area, a decision already among those shown is the same entry.
    if (!narrowed) for (const id of shownIds) wanted.delete(id);
    const { among } = await this.views.currentDecisionsAmong(ctx, wanted);
    // A decision whose list of replaced ones is cut still names those shown on this page.
    const shownById = new Map(decisions.items.map(d => [d.record.id, d]));
    const involved = among.filter(d => d.replaced.length).map(d => {
      const missing = d.replacedMore
        ? since.filter(r => r.by.id === d.record.id && !d.replaced.some(x => x.id === r.recordId)).map(r => shownById.get(r.recordId)!)
        : [];
      return missing.length
        ? { ...d, replaced: [...d.replaced, ...missing.map(m => ({ id: m.record.id, title: m.record.title, approvedAt: m.approval.approvedAt }))] }
        : d;
    });
    return {
      projects: projects.map(p => ({ id: p.id, name: p.name })),
      areaId,
      sinceAt,
      decisions: { total: decisions.total, items: decisions.items },
      // As the page shows them: a record's summary, without the passage and places the lists also carry.
      questions: { total: questions.length, items: questions.slice(0, q.questionsLimit).map(r => RecordSummary.parse(r)) },
      waiting: { total: waitingCount.total, items: waiting.map(r => RecordSummary.parse(r)) },
      changes,
      involved,
    };
  }
}
