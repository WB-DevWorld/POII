import { Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ListJobsQuery, type JobView } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { JobsService } from './jobs.service.js';

/** ADR-0017: background jobs. A page starts one, then checks on it here. */
@Controller('v1/jobs')
export class JobsController {
  constructor(@Inject(JobsService) private readonly jobs: JobsService) {}

  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<JobView[]> {
    requireCapability(ctx.actor, 'read');
    return this.jobs.list(ctx, parse(ListJobsQuery, query));
  }

  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<JobView> {
    requireCapability(ctx.actor, 'read');
    return this.jobs.get(ctx, parseId(id));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<JobView> {
    requireCapability(ctx.actor, 'propose');
    return this.jobs.cancel(ctx, parseId(id));
  }
}
