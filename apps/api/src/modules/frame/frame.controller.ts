// The app's frame in one call (owner's page budget, 21 Dec 2026): the menu and the page's shell used to make seven calls
// in three rounds on every page; `POST /v1/frame` answers all of them after recording the visit.
import { Body, Controller, Headers, HttpCode, Inject, Post } from '@nestjs/common';
import { AI_CONTEXT_HEADER, FRAME_PROJECTS, FRAME_RECENT, VisitRequest, type FrameResponse } from '@poii/contracts';
import { aiContextRequested } from '../../ai/disclosure.js';
import { can, requireCapability, roleOf } from '../../authorization/authorization.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { AiService } from '../ai/ai.service.js';
import { IdentityService } from '../identity/identity.service.js';
import { OrganiseService } from '../organise/organise.service.js';
import { RecordsService } from '../records/records.service.js';

@Controller('v1/frame')
export class FrameController {
  constructor(
    @Inject(IdentityService) private readonly identity: IdentityService,
    @Inject(OrganiseService) private readonly organise: OrganiseService,
    @Inject(RecordsService) private readonly records: RecordsService,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  /**
   * Records the visit first, so the page's own item is already in the person's list, then reads the rest at once. What
   * opened last is a person's own (a token, the connector or an AI context gets null), and what AI cost is for whoever
   * may spend (`ai_execute`, as the menu's "AI spending today").
   */
  @Post()
  @HttpCode(200)
  async frame(@Ctx() ctx: RequestContext, @Body() body: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined): Promise<FrameResponse> {
    requireCapability(ctx.actor, 'read');
    const input = parse(VisitRequest, body ?? {});
    const visit = await this.organise.visit(ctx, input);
    const person = roleOf(ctx.actor) !== null && !aiContextRequested(aiContext);
    const [waiting, projects, recent, aiUsage] = await Promise.all([
      this.records.count(ctx, { reviewState: 'candidate' }),
      this.organise.menuProjects(ctx, FRAME_PROJECTS),
      person ? this.organise.recent(ctx, { limit: FRAME_RECENT }) : null,
      can(ctx.actor, 'ai_execute') ? this.ai.usage(ctx) : null,
    ]);
    return { visit, me: this.identity.me(ctx), waitingForReview: waiting.total, projects, recent, aiUsage };
  }
}
