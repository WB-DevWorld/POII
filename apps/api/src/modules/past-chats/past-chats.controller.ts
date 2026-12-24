// ADR-0029: past chats. Registered only while POII_PAST_CHATS_ENABLED=true (app.module.ts); otherwise 404. POST is the one
// path to route publicly for the script; it can only add sources, never read or confirm anything.
import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { PastChatsRequest, type PastChatsResponse, type PastChatsRuns } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { PastChatsService } from './past-chats.service.js';

@Controller('v1/past-chats')
export class PastChatsController {
  constructor(@Inject(PastChatsService) private readonly chats: PastChatsService) {}

  @Post()
  @HttpCode(200)
  receive(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<PastChatsResponse> {
    requireCapability(ctx.actor, 'propose');
    return this.chats.receive(ctx, parse(PastChatsRequest, body));
  }

  @Get('runs')
  runs(@Ctx() ctx: RequestContext): Promise<PastChatsRuns> {
    requireCapability(ctx.actor, 'read');
    return this.chats.runs(ctx);
  }
}
