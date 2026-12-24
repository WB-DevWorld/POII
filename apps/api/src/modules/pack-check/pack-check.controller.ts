// Is this pack still current? Registered only while POII_PACK_CHECK_ENABLED=true (app.module.ts); otherwise the route
// does not exist (404).
import { Controller, Get, Headers, Inject, Param, Query } from '@nestjs/common';
import { AI_CONTEXT_HEADER, PackCheckQuery, type PackCheckResponse } from '@poii/contracts';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { PackCheckService } from './pack-check.service.js';

@Controller('v1/exports')
export class PackCheckController {
  constructor(@Inject(PackCheckService) private readonly service: PackCheckService) {}

  @Get(':id/still-current')
  check(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string,
  ): Promise<PackCheckResponse> {
    requireCapability(ctx.actor, 'read');
    return this.service.check(ctx, parseId(id), parse(PackCheckQuery, query), aiContextRequested(aiContext));
  }
}
