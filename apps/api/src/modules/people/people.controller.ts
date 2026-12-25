import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Req, Res } from '@nestjs/common';
import {
  AcceptInvitationRequest, AiAllowanceSetRequest, ChangeMemberRoleRequest, CreateInvitationRequest, type AcceptInvitationResponse,
  type AiAllowanceView, type CreatedInvitationResponse, type InvitationCheck, type MemberView, type PeopleResponse,
} from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type PoiiRequest, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { CapPasswordRateLimited } from '../ai/ai-caps.service.js';
import { AiAllowanceService } from './ai-allowance.service.js';
import { PeopleService } from './people.service.js';

/**
 * People and invitations (ADR-0016 slice 1). Every route needs `manage_people`, which only the owner's role holds. An
 * approver's AI allowance (ADR-0022) also needs `manage_caps`; turning it on or changing it, the password entered again.
 */
@Controller('v1/people')
export class PeopleController {
  constructor(
    @Inject(PeopleService) private readonly people: PeopleService,
    @Inject(AiAllowanceService) private readonly allowance: AiAllowanceService,
  ) {}

  @Get()
  list(@Ctx() ctx: RequestContext): Promise<PeopleResponse> {
    requireCapability(ctx.actor, 'manage_people');
    return this.people.list(ctx);
  }

  @Post('invitations')
  async invite(@Ctx() ctx: RequestContext, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse): Promise<CreatedInvitationResponse> {
    requireCapability(ctx.actor, 'manage_people');
    const created = await this.people.invite(ctx, parse(CreateInvitationRequest, body));
    res.status(201);
    return created;
  }

  @Delete('invitations/:id')
  @HttpCode(204)
  async revoke(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    requireCapability(ctx.actor, 'manage_people');
    await this.people.revoke(ctx, parseId(id));
  }

  /** Changes an approver to a viewer or back; never the owner's role. Answers with the person's row of the list. */
  @Patch(':actorId')
  changeRole(@Ctx() ctx: RequestContext, @Param('actorId') actorId: string, @Body() body: unknown): Promise<MemberView> {
    requireCapability(ctx.actor, 'manage_people');
    return this.people.changeRole(ctx, parseId(actorId), parse(ChangeMemberRoleRequest, body));
  }

  @Delete(':actorId')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('actorId') actorId: string): Promise<void> {
    requireCapability(ctx.actor, 'manage_people');
    await this.people.remove(ctx, parseId(actorId));
  }

  /**
   * ADR-0022: turns an approver's AI allowance on, or changes it, with the password entered again. Never stored for
   * Idempotency-Key replay (the body carries the password). Answers with AI off too.
   */
  @Put(':actorId/ai-allowance')
  async setAiAllowance(
    @Ctx() ctx: RequestContext, @Param('actorId') actorId: string, @Body() body: unknown, @Req() req: PoiiRequest,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<AiAllowanceView> {
    requireCapability(ctx.actor, 'manage_people');
    requireCapability(ctx.actor, 'manage_caps');
    try {
      return await this.allowance.set(ctx, parseId(actorId), parse(AiAllowanceSetRequest, body), req);
    } catch (error) {
      if (error instanceof CapPasswordRateLimited) res.setHeader('retry-after', String(error.retryAfterSeconds));
      throw error;
    }
  }

  /** ADR-0022: takes an approver's AI allowance away; no password. 204, also when it was already off. */
  @Delete(':actorId/ai-allowance')
  @HttpCode(204)
  async removeAiAllowance(@Ctx() ctx: RequestContext, @Param('actorId') actorId: string): Promise<void> {
    requireCapability(ctx.actor, 'manage_people');
    requireCapability(ctx.actor, 'manage_caps');
    await this.allowance.remove(ctx, parseId(actorId));
  }
}

/**
 * The invitation page's two calls (ADR-0016 slice 1). Public: the person has no session yet, and the link's secret is
 * the only credential. ContextInterceptor resolves no actor for /v1/invitations/*; the secret never reaches a log
 * (the exception filter logs this route's path with the secret replaced).
 */
@Controller('v1/invitations')
export class InvitationsController {
  constructor(@Inject(PeopleService) private readonly people: PeopleService) {}

  @Get(':secret')
  check(@Param('secret') secret: string): Promise<InvitationCheck> {
    return this.people.check(secret);
  }

  @Post(':secret/accept')
  async accept(
    @Param('secret') secret: string, @Body() body: unknown, @Req() req: PoiiRequest, @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<AcceptInvitationResponse> {
    const { body: accepted, setCookie } = await this.people.accept(secret, parse(AcceptInvitationRequest, body), req);
    if (setCookie.length > 0) res.setHeader('set-cookie', setCookie);
    res.status(201);
    return accepted;
  }
}
