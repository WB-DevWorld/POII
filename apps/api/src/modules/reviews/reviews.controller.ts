// Checking a record again (owner request 2026-12-23). Registered only while POII_REVIEWS_ENABLED=true (app.module.ts);
// otherwise none of these routes exists (404).
import { Body, Controller, Get, Headers, Inject, Param, Post, Query } from '@nestjs/common';
import {
  AI_CONTEXT_HEADER, CreateReviewRequest, DueReviewsQuery, ListReviewsQuery,
  type DueReviewsResponse, type RecordReviewsResponse, type RecordReviewView,
} from '@poii/contracts';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { ReviewsService } from './reviews.service.js';

@Controller('v1')
export class ReviewsController {
  constructor(@Inject(ReviewsService) private readonly reviews: ReviewsService) {}

  /** How the record held up, a note, and when to check again. Needs the authority to confirm. */
  @Post('records/:id/reviews')
  create(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<RecordReviewView> {
    requireCapability(ctx.actor, 'confirm');
    return this.reviews.create(ctx, parseId(id), parse(CreateReviewRequest, body));
  }

  /** Every check of one record, newest first, paged. */
  @Get('records/:id/reviews')
  list(@Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<RecordReviewsResponse> {
    requireCapability(ctx.actor, 'read');
    return this.reviews.list(ctx, parseId(id), parse(ListReviewsQuery, query), aiContextRequested(aiContext));
  }

  /** Records that count now and are due for a check, the longest overdue first, paged. */
  @Get('reviews/due')
  due(@Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<DueReviewsResponse> {
    requireCapability(ctx.actor, 'read');
    return this.reviews.due(ctx, parse(DueReviewsQuery, query), aiContextRequested(aiContext));
  }
}
