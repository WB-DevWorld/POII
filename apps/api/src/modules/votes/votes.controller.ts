// Group proposals and votes (owner request 2026-12-23). Registered only while POII_VOTES_ENABLED=true
// (app.module.ts); otherwise none of these routes exists (404).
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { CastVoteRequest, ListPollsQuery, OpenPollRequest, type PollView, type PollsResponse } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { VotesService } from './votes.service.js';

@Controller('v1')
export class VotesController {
  constructor(@Inject(VotesService) private readonly votes: VotesService) {}

  /** Puts a record waiting for review to a vote. Needs the authority to confirm. */
  @Post('records/:id/polls')
  open(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<PollView> {
    requireCapability(ctx.actor, 'confirm');
    return this.votes.open(ctx, parseId(id), parse(OpenPollRequest, body));
  }

  /** Open (default) or closed votes, newest first, each with its tally and votes. */
  @Get('polls')
  list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<PollsResponse> {
    requireCapability(ctx.actor, 'read');
    return this.votes.list(ctx, parse(ListPollsQuery, query));
  }

  @Get('polls/:id')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<PollView> {
    requireCapability(ctx.actor, 'read');
    return this.votes.get(ctx, parseId(id));
  }

  /** The caller's vote; voting again replaces it while the vote is open. */
  @Post('polls/:id/vote')
  @HttpCode(200)
  vote(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<PollView> {
    requireCapability(ctx.actor, 'confirm');
    return this.votes.vote(ctx, parseId(id), parse(CastVoteRequest, body));
  }

  @Post('polls/:id/close')
  @HttpCode(200)
  close(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<PollView> {
    requireCapability(ctx.actor, 'confirm');
    return this.votes.close(ctx, parseId(id));
  }
}
