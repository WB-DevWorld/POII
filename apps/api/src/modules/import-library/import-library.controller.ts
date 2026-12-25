import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import {
  AcceptExportProjectsRequest, CreateImportBatchRequest, DecideImportItemsRequest, type AcceptExportProjectsResponse, ImportBatchItemsRequest, ListImportItemsQuery,
  type ImportBatchView, type ImportItemList, type ImportItemPreview, type ImportReviewView,
} from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { LongDatabaseWork } from '../../common/long-database-work.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { ImportLibraryService } from './import-library.service.js';

/**
 * ADR-0015 §4: the import library. Create a batch from completed uploads (it is read by a job), read every item
 * before importing anything, mark items, import what was chosen (another job), then walk the review queue.
 */
@Controller('v1/import-batches')
export class ImportLibraryController {
  constructor(@Inject(ImportLibraryService) private readonly library: ImportLibraryService) {}

  @Post()
  @HttpCode(202)
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<ImportBatchView> {
    requireCapability(ctx.actor, 'propose');
    return this.library.createBatch(ctx, parse(CreateImportBatchRequest, body));
  }

  @Get()
  list(@Ctx() ctx: RequestContext): Promise<ImportBatchView[]> {
    requireCapability(ctx.actor, 'propose');
    return this.library.listBatches(ctx);
  }

  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<ImportBatchView> {
    requireCapability(ctx.actor, 'propose');
    return this.library.getBatch(ctx, parseId(id));
  }

  @Delete(':id')
  @LongDatabaseWork()
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    requireCapability(ctx.actor, 'propose');
    await this.library.removeBatch(ctx, parseId(id));
  }

  @Get(':id/items')
  items(@Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown): Promise<ImportItemList> {
    requireCapability(ctx.actor, 'propose');
    return this.library.listItems(ctx, parseId(id), parse(ListImportItemsQuery, query));
  }

  @Get(':id/items/:itemId')
  item(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('itemId') itemId: string): Promise<ImportItemPreview> {
    requireCapability(ctx.actor, 'propose');
    return this.library.preview(ctx, parseId(id), parseId(itemId));
  }

  @Post(':id/decisions')
  @HttpCode(200)
  decide(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<{ changed: number }> {
    requireCapability(ctx.actor, 'propose');
    return this.library.decide(ctx, parseId(id), parse(DecideImportItemsRequest, body));
  }

  /** ADR-0015 §5: export projects become POII projects; their imported items are filed there by rule. */
  @Post(':id/projects')
  @LongDatabaseWork()
  @HttpCode(200)
  acceptProjects(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<AcceptExportProjectsResponse> {
    requireCapability(ctx.actor, 'confirm');
    return this.library.acceptProjects(ctx, parseId(id), parse(AcceptExportProjectsRequest, body));
  }

  @Post(':id/import')
  @HttpCode(202)
  importChosen(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<{ jobId: string; queued: number }> {
    requireCapability(ctx.actor, 'propose');
    return this.library.importBatch(ctx, parseId(id), parse(ImportBatchItemsRequest, body ?? {}));
  }

  @Get(':id/review')
  review(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<ImportReviewView> {
    requireCapability(ctx.actor, 'propose');
    return this.library.review(ctx, parseId(id));
  }

  @Post(':id/items/:itemId/reviewed')
  @HttpCode(200)
  reviewed(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('itemId') itemId: string): Promise<ImportReviewView> {
    requireCapability(ctx.actor, 'propose');
    return this.library.markReviewed(ctx, parseId(id), parseId(itemId));
  }
}
