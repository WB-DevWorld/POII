import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Res } from '@nestjs/common';
import { ContextPackRequest, type ContextPackResponse, ExportRunView, ListExportsQuery } from '@poii/contracts';
import { AI_CONTEXT_HEADER, WITHHELD_HEADER } from '@poii/contracts';
import { aiContextRequested, aiNotAllowed } from '../../ai/disclosure.js';
import type { z } from 'zod';
import { requireCapability } from '../../authorization/authorization.js';
import { LongDatabaseWork } from '../../common/long-database-work.js';
import { parseId } from '../../common/params.js';
import { Ctx, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { ExportsService } from './exports.service.js';

/** `view=summary`: every list in the manifest, and in its selection, as how many it holds. */
function summarised(run: z.infer<typeof ExportRunView>): z.infer<typeof ExportRunView> {
  const counted = (value: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(value).map(([k, v]) => [k, Array.isArray(v) ? v.length : v]));
  const manifest = counted(run.manifest);
  const selection = run.manifest.selection;
  if (selection && typeof selection === 'object' && !Array.isArray(selection)) manifest.selection = counted(selection as Record<string, unknown>);
  return { ...run, manifest };
}

@Controller('v1/exports')
export class ExportsController {
  constructor(@Inject(ExportsService) private readonly exportsService: ExportsService) {}

  @Post('context-pack')
  @LongDatabaseWork()
  contextPack(@Ctx() ctx: RequestContext, @Body() body: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<ContextPackResponse> {
    requireCapability(ctx.actor, 'read');
    const request = parse(ContextPackRequest, body);
    // #18: an AI context only ever builds packs for destination ai, and must say so.
    if (aiContextRequested(aiContext) && (body as { destination?: unknown } | null)?.destination !== 'ai') {
      throw aiNotAllowed('In AI context a context pack must be built with destination ai', { destination: request.destination });
    }
    return this.exportsService.contextPack(ctx, request);
  }

  /** #18: in AI context only packs an AI may read are listed; the rest are counted in X-POII-Withheld. */
  @Get()
  async list(
    @Ctx() ctx: RequestContext, @Query() raw: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined, @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<z.infer<typeof ExportRunView>[]> {
    requireCapability(ctx.actor, 'read');
    const query = parse(ListExportsQuery, raw);
    const shown = (runs: z.infer<typeof ExportRunView>[]) => (query.view === 'summary' ? runs.map(summarised) : runs);
    if (!aiContextRequested(aiContext)) return shown(await this.exportsService.list(ctx, query));
    const { runs, withheld } = await this.exportsService.listForAi(ctx, query);
    res.setHeader(WITHHELD_HEADER, String(withheld));
    return shown(runs);
  }

  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<unknown> {
    requireCapability(ctx.actor, 'read');
    return this.exportsService.get(ctx, parseId(id), aiContextRequested(aiContext));
  }
}
