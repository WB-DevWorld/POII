// Typed links between sources (ADR-0015 §6, recognition level 7).
import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { AI_CONTEXT_HEADER, CreateLinkRequest, DecideLinkRequest, ListLinksForSourcesQuery, ListLinksQuery, WITHHELD_HEADER, type LinkView } from '@poii/contracts';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { LinksService } from './links.service.js';

@Controller('v1')
export class LinksController {
  constructor(@Inject(LinksService) private readonly links: LinksService) {}

  /** #18: in AI context a never-send source is refused, and links to never-send sources are withheld and counted. */
  @Get('sources/:id/links')
  async forSource(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<LinkView[]> {
    const ai = aiContextRequested(aiContext);
    const { items, withheld } = await this.links.forSource(ctx, parseId(id), parse(ListLinksQuery, query), ai);
    if (ai) res.setHeader(WITHHELD_HEADER, String(withheld));
    return items;
  }

  /** The links of several sources in one call, each once (ListLinksForSourcesQuery). */
  @Get('links')
  async forSources(
    @Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<LinkView[]> {
    const ai = aiContextRequested(aiContext);
    const { sourceIds, state } = parse(ListLinksForSourcesQuery, query);
    const { items, withheld } = await this.links.forSources(ctx, sourceIds, { state }, ai);
    if (ai) res.setHeader(WITHHELD_HEADER, String(withheld));
    return items;
  }

  /** 201 when linked or suggested; 200 when it was already there (or a suggestion was confirmed). */
  @Post('links')
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse): Promise<LinkView> {
    requireCapability(ctx.actor, 'propose');
    const { view, created } = await this.links.link(ctx, parse(CreateLinkRequest, body));
    res.status(created ? 201 : 200);
    return view;
  }

  @Patch('links/:id')
  decide(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<LinkView> {
    requireCapability(ctx.actor, 'confirm');
    return this.links.decide(ctx, parseId(id), parse(DecideLinkRequest, body));
  }

  @Delete('links/:id')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    await this.links.remove(ctx, parseId(id));
  }
}
