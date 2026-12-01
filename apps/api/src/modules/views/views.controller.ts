import { Controller, Get, Headers, Inject, Query } from '@nestjs/common';
import { AI_CONTEXT_HEADER, ChangesQuery, type AiCurrentDecision, type ChangeView } from '@poii/contracts';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { ViewsService } from './views.service.js';

@Controller('v1/decisions')
export class ViewsController {
  constructor(@Inject(ViewsService) private readonly views: ViewsService) {}

  @Get('current')
  current(@Ctx() ctx: RequestContext, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<AiCurrentDecision[]> {
    requireCapability(ctx.actor, 'read');
    return this.views.currentDecisions(ctx, aiContextRequested(aiContext)); // #18: AI context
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
