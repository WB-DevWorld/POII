import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import {
  CreateShareLinkRequest, ListShareLinksQuery, ShareLinkViewsQuery,
  type CreatedShareLinkResponse, type SharedItem, type ShareLinkView, type ShareViewEntry,
} from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type PoiiRequest, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { RateLimited } from './share-rate-limit.js';
import { ShareLinksService } from './share-links.service.js';

/** Share links (ADR-0016 slice 2). Every route needs `share`, which only the owner's role holds. */
@Controller('v1/share-links')
export class ShareLinksController {
  constructor(@Inject(ShareLinksService) private readonly links: ShareLinksService) {}

  @Post()
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse): Promise<CreatedShareLinkResponse> {
    requireCapability(ctx.actor, 'share');
    const created = await this.links.create(ctx, parse(CreateShareLinkRequest, body));
    res.status(201);
    return created;
  }

  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<ShareLinkView[]> {
    requireCapability(ctx.actor, 'share');
    return this.links.list(ctx, parse(ListShareLinksQuery, query));
  }

  @Get(':id/views')
  views(@Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown): Promise<ShareViewEntry[]> {
    requireCapability(ctx.actor, 'share');
    return this.links.views(ctx, parseId(id), parse(ShareLinkViewsQuery, query).limit);
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    requireCapability(ctx.actor, 'share');
    await this.links.revoke(ctx, parseId(id));
  }
}

/**
 * The shared page's one call (ADR-0016 §6). Public: the visitor has no session, and the link's secret is the only
 * credential. ContextInterceptor resolves no actor for /v1/shared/*; the secret never reaches a log (the exception
 * filter logs this route's path with the secret replaced). Every answer, refusals included, is `no-store` and
 * `X-Robots-Tag: noindex, nofollow` (common/request-id.middleware.ts).
 */
@Controller('v1/shared')
export class SharedController {
  constructor(@Inject(ShareLinksService) private readonly links: ShareLinksService) {}

  @Get(':secret')
  async read(@Param('secret') secret: string, @Req() req: PoiiRequest, @Res({ passthrough: true }) res: PoiiResponse): Promise<SharedItem> {
    try {
      return await this.links.read(secret, req);
    } catch (error) {
      if (error instanceof RateLimited) res.setHeader('retry-after', String(error.retryAfterSeconds));
      throw error;
    }
  }
}
