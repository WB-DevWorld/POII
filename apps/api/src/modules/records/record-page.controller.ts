// A record's page in one call (owner's page budget, 21 Dec 2026: at most 6 calls in 2 rounds and 150 KB a page). The
// page read the record and every actor, then the records around its source, "Do your AI tools know?" and, for a
// decision, every decision in force (over 250 KB on a busy workspace) to find three things in it. `GET
// /v1/records/:id/page` reads them at once and sends only those three.
import { Controller, Get, Headers, Inject, Param, Query } from '@nestjs/common';
import { AI_CONTEXT_HEADER, RECORD_PAGE_AROUND, RecordPageQuery, type RecordDetail, type RecordPageResponse, type RecordSummary } from '@poii/contracts';
import { aiContextRequested, aiNotAllowed } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { KnownByService } from '../exports/known-by.service.js';
import { IdentityService } from '../identity/identity.service.js';
import { orProblem } from '../sources/reader.controller.js';
import { SourcesService } from '../sources/sources.service.js';
import { ViewsService } from '../views/views.service.js';
import { RecordsService } from './records.service.js';

@Controller('v1/records')
export class RecordPageController {
  constructor(
    @Inject(RecordsService) private readonly records: RecordsService,
    @Inject(IdentityService) private readonly identity: IdentityService,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(KnownByService) private readonly knownBy: KnownByService,
    @Inject(ViewsService) private readonly views: ViewsService,
  ) {}

  @Get(':id/page')
  async page(
    @Ctx() ctx: RequestContext, @Param('id') rawId: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
  ): Promise<RecordPageResponse> {
    requireCapability(ctx.actor, 'read');
    if (aiContextRequested(aiContext)) throw aiNotAllowed('A record\'s page is a person\'s page; an AI client reads the record itself', {});
    const id = parseId(rawId);
    const q = parse(RecordPageQuery, query);
    // The record first: 404 before anything else, and it says what else the page needs.
    const record = await this.records.get(ctx, id, false) as RecordDetail;
    const storySource = record.evidence.find(e => e.available && e.sourceId)?.sourceId ?? null;
    const decision = record.kind === 'decision' && record.reviewState !== 'rejected';
    const namesNone = decision && !record.supersedesRecordId;
    const [actors, around, knownBy, own, replacedBy, replaceChoices] = await Promise.all([
      this.identity.listActors(ctx),
      storySource ? this.sources.records(ctx, storySource, false) as Promise<RecordSummary[]> : null,
      record.reviewState === 'confirmed' ? orProblem(this.knownBy.knownBy(ctx, id)) : null,
      decision ? this.views.currentDecisionsAmong(ctx, [id]) : null,
      decision ? this.views.replacedBy(ctx, [id]) : null,
      namesNone ? this.views.replaceChoices(ctx, id, q.replace ?? '') : null,
    ]);
    return {
      record,
      actors,
      around: around?.slice(0, RECORD_PAGE_AROUND) ?? null,
      aroundTotal: around?.length ?? null,
      knownBy,
      decisions: own && replacedBy
        ? { selected: own.among[0] ?? null, replacedBy: replacedBy[0] ?? null, replaceChoices }
        : null,
    };
  }
}
