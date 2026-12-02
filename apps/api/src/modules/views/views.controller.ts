import { Controller, Get, Headers, Inject, Query } from '@nestjs/common';
import { AI_CONTEXT_HEADER, ChangesQuery, PictureQuery, type AiCurrentDecision, type AiRecordSummary, type ChangeView } from '@poii/contracts';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { ViewsService, type PictureOptions } from './views.service.js';

/** `?asOf=` as a moment (undefined for now) and `?projectId=` as the area. */
function pictureOptions(query: unknown): PictureOptions {
  const { asOf, projectId } = parse(PictureQuery, query);
  return { asOf: asOf ? new Date(asOf) : undefined, projectId };
}

@Controller('v1/decisions')
export class ViewsController {
  constructor(@Inject(ViewsService) private readonly views: ViewsService) {}

  /** ADR-0015 §3: `?asOf=` gives the decisions as they stood at that moment ("as it was on"); `?projectId=` one area. */
  @Get('current')
  current(@Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<AiCurrentDecision[]> {
    requireCapability(ctx.actor, 'read');
    return this.views.currentDecisions(ctx, aiContextRequested(aiContext), pictureOptions(query)); // #18: AI context
  }
}

/** ADR-0015 §3, "what is still open" in the current picture; `?asOf=` as it stood at that moment. */
@Controller('v1/questions')
export class QuestionsController {
  constructor(@Inject(ViewsService) private readonly views: ViewsService) {}

  @Get('open')
  open(@Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<AiRecordSummary[]> {
    requireCapability(ctx.actor, 'read');
    return this.views.openQuestions(ctx, aiContextRequested(aiContext), pictureOptions(query));
  }
}

/** ADR-0015 §3: changes to records since a moment, for "what changed since" in the current picture. */
@Controller('v1/changes')
export class ChangesController {
  constructor(@Inject(ViewsService) private readonly views: ViewsService) {}

  @Get()
  changes(@Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<ChangeView[]> {
    requireCapability(ctx.actor, 'read');
    return this.views.changes(ctx, parse(ChangesQuery, query), aiContextRequested(aiContext));
  }
}
