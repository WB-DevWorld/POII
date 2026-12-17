import { Controller, Get, Headers, Inject, Query } from '@nestjs/common';
import { AI_CONTEXT_HEADER, SearchQuery, type SearchPageResponse, type SearchResponse } from '@poii/contracts';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { SearchPageService } from './search-page.service.js';
import { SearchService } from './search.service.js';

@Controller('v1/search')
export class SearchController {
  constructor(
    @Inject(SearchService) private readonly searchService: SearchService,
    @Inject(SearchPageService) private readonly searchPage: SearchPageService,
  ) {}

  @Get()
  search(@Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<SearchResponse> {
    requireCapability(ctx.actor, 'read');
    return this.searchService.search(ctx, parse(SearchQuery, query), aiContextRequested(aiContext)); // #18: AI context
  }

  /** The search page in one answer: the search, what each row shows beyond its hit, and where each source is filed. */
  @Get('page')
  page(@Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<SearchPageResponse> {
    requireCapability(ctx.actor, 'read');
    return this.searchPage.page(ctx, parse(SearchQuery, query), aiContextRequested(aiContext));
  }
}
