// "Was this already ruled out, and why?" Registered only while POII_RULED_OUT_ENABLED=true (app.module.ts); otherwise the
// route does not exist (404).
import { Controller, Get, Headers, Inject, Query } from '@nestjs/common';
import { AI_CONTEXT_HEADER, RuledOutQuery, type RuledOutResponse } from '@poii/contracts';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { RuledOutService } from './ruled-out.service.js';

@Controller('v1/ruled-out')
export class RuledOutController {
  constructor(@Inject(RuledOutService) private readonly service: RuledOutService) {}

  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<RuledOutResponse> {
    requireCapability(ctx.actor, 'read');
    return this.service.ruledOut(ctx, parse(RuledOutQuery, query), aiContextRequested(aiContext));
  }
}
