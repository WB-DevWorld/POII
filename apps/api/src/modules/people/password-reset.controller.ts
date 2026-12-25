import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { CreatePasswordResetRequest, UsePasswordResetRequest, type CreatedPasswordResetResponse, type MyPasswordResponse, type PasswordResetCheck } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type PoiiRequest, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { CapPasswordRateLimited } from '../ai/ai-caps.service.js';
import { PasswordResetRateLimited, PasswordResetService } from './password-reset.service.js';

async function withRetryAfter<T>(res: PoiiResponse, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PasswordResetRateLimited || error instanceof CapPasswordRateLimited) res.setHeader('retry-after', String(error.retryAfterSeconds));
    throw error;
  }
}

/** ADR-0009 Amendment 1: whether the caller has a POII password, and a reset link for a member (`manage_people`). */
@Controller('v1')
export class PasswordController {
  constructor(@Inject(PasswordResetService) private readonly passwords: PasswordResetService) {}

  @Get('me/password')
  mine(@Ctx() ctx: RequestContext): Promise<MyPasswordResponse> {
    requireCapability(ctx.actor, 'read');
    return this.passwords.mine(ctx);
  }

  /** Never stored for Idempotency-Key replay (the response holds the link's secret). */
  @Post('people/:actorId/password-reset')
  async make(
    @Ctx() ctx: RequestContext, @Param('actorId') actorId: string, @Body() body: unknown, @Req() req: PoiiRequest,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<CreatedPasswordResetResponse> {
    requireCapability(ctx.actor, 'manage_people');
    const created = await withRetryAfter(res, () => this.passwords.make(ctx, parseId(actorId), parse(CreatePasswordResetRequest, body), req));
    res.status(201);
    return created;
  }
}

/**
 * The reset page's two calls. Public: the person cannot sign in, and the link's secret is the only credential.
 * ContextInterceptor resolves no actor for /v1/password-resets/*; the secret never reaches a log (exception filter).
 */
@Controller('v1/password-resets')
export class PasswordResetsController {
  constructor(@Inject(PasswordResetService) private readonly passwords: PasswordResetService) {}

  @Get(':secret')
  check(@Param('secret') secret: string, @Req() req: PoiiRequest, @Res({ passthrough: true }) res: PoiiResponse): Promise<PasswordResetCheck> {
    return withRetryAfter(res, () => this.passwords.check(secret, req));
  }

  @Post(':secret')
  @HttpCode(204)
  async use(
    @Param('secret') secret: string, @Body() body: unknown, @Req() req: PoiiRequest, @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<void> {
    await withRetryAfter(res, () => this.passwords.use(secret, parse(UsePasswordResetRequest, body).newPassword, req));
  }
}
