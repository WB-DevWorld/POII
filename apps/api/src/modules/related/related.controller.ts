// How records relate (owner request 2026-12-23). Registered only while POII_RELATED_RECORDS_ENABLED=true
// (app.module.ts); otherwise the route does not exist (404).
import { Controller, Get, Headers, Inject, Param, Query } from '@nestjs/common';
import { AI_CONTEXT_HEADER, RelatedRecordsQuery, type RelatedRecordsResponse } from '@poii/contracts';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { RelatedService } from './related.service.js';

@Controller('v1/records')
export class RelatedController {
  constructor(@Inject(RelatedService) private readonly related: RelatedService) {}

  /** The records a record replaces or is replaced by, and those citing the same sources or carrying the same labels. */
  @Get(':id/related')
  list(@Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<RelatedRecordsResponse> {
    requireCapability(ctx.actor, 'read');
    return this.related.related(ctx, parseId(id), parse(RelatedRecordsQuery, query), aiContextRequested(aiContext));
  }
}
