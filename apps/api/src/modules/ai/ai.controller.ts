// #13 AI endpoints (docs/api.md, "AI-assisted extraction"). With the `off` adapter every one answers 503 ai_disabled,
// except the caps and the usage (ADR-0015 §11), which the owner can read and set before AI is switched on.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Req, Res } from '@nestjs/common';
import {
  AiCapChangeRequest, AiExecuteRequest, AiPreviewRequest, type AiCapsResponse, type AiExecuteResponse, type AiPreviewResponse,
  type AiStatusResponse, type AiUsageResponse,
} from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type PoiiRequest, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { AiCapsService, CapPasswordRateLimited } from './ai-caps.service.js';
import { AiService, requireAiExecute } from './ai.service.js';

@Controller('v1/ai')
export class AiController {
  constructor(
    @Inject(AiService) private readonly ai: AiService,
    @Inject(AiCapsService) private readonly caps: AiCapsService,
  ) {}

  @Get('status')
  status(@Ctx() ctx: RequestContext): Promise<AiStatusResponse> {
    requireCapability(ctx.actor, 'read');
    return this.ai.status(ctx);
  }

  /** ADR-0015 §11: every cap in force, stored or from the settings. Answers with AI off too. */
  @Get('caps')
  listCaps(@Ctx() ctx: RequestContext): Promise<AiCapsResponse> {
    requireCapability(ctx.actor, 'read');
    return this.caps.list(ctx);
  }

  /** ADR-0015 §11: sets one cap. The owner only (`manage_caps`), with the password entered again. Answers with AI off too. */
  @Put('caps')
  async changeCap(
    @Ctx() ctx: RequestContext, @Body() body: unknown, @Req() req: PoiiRequest, @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<AiCapsResponse> {
    requireCapability(ctx.actor, 'manage_caps');
    try {
      return await this.caps.change(ctx, parse(AiCapChangeRequest, body), req);
    } catch (error) {
      if (error instanceof CapPasswordRateLimited) res.setHeader('retry-after', String(error.retryAfterSeconds));
      throw error;
    }
  }

  /** The ledger against the caps in force, today and this month. Answers with AI off too (ADR-0015 §11). */
  @Get('usage')
  usage(@Ctx() ctx: RequestContext): Promise<AiUsageResponse> {
    requireCapability(ctx.actor, 'read');
    return this.ai.usage(ctx);
  }

  /** 201: a stored, expiring, single-use preview. Nothing is sent. */
  @Post('preview')
  preview(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<AiPreviewResponse> {
    requireCapability(ctx.actor, 'propose');
    return this.ai.preview(ctx, parse(AiPreviewRequest, body));
  }

  /** The stored preview with its exact text rebuilt and verified (409 when used, expired, stale or now never-send). */
  @Get('previews/:id')
  getPreview(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<AiPreviewResponse> {
    requireCapability(ctx.actor, 'read');
    return this.ai.getPreview(ctx, parseId(id));
  }

  /**
   * 200: the provider was called (see `outcome`); candidate records were created when it proposed any. `cost` is the
   * reply's cost, its source's running total and what is left today and this month (ADR-0015 §11).
   */
  @Post('execute')
  @HttpCode(200)
  execute(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<AiExecuteResponse> {
    requireAiExecute(ctx.actor);
    return this.ai.execute(ctx, parse(AiExecuteRequest, body));
  }
}
