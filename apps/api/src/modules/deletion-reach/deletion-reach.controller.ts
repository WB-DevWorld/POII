// What a deletion could not reach (KI-12). Registered only while POII_DELETION_REACH_ENABLED=true (app.module.ts);
// otherwise the route does not exist (404).
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { DeletionReachQuery, type DeletionReachResponse } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { DeletionReachService } from './deletion-reach.service.js';

@Controller('v1/deletions/reach')
export class DeletionReachController {
  constructor(@Inject(DeletionReachService) private readonly service: DeletionReachService) {}

  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<DeletionReachResponse> {
    requireCapability(ctx.actor, 'delete');
    return this.service.list(ctx, parse(DeletionReachQuery, query));
  }
}
