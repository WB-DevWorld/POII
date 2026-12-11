import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ConfirmRecordRequest, CountRecordsQuery, CreateRecordRequest, EvidenceInput, ListRecordsQuery, RejectRecordRequest, SetStatusRequest,
  SupersedeRecordRequest, UpdateRecordRequest,
  type RecordCountResponse, type RecordDetail, type RecordListItem,
  AI_CONTEXT_HEADER, type WithheldRecord, // #18
} from '@poii/contracts';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { RecordsService } from './records.service.js';

@Controller('v1/records')
export class RecordsController {
  constructor(@Inject(RecordsService) private readonly records: RecordsService) {}

  /**
   * In AI context (#18) evidence may not cite a never-send source, nor a competing time value name one: 409
   * ai_not_allowed (ADR-0015 §13, as the connector).
   */
  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    return this.records.create(ctx, parse(CreateRecordRequest, body), 'create', aiContextRequested(aiContext));
  }

  /** `current=true` (ADR-0023 §5): only records that count now, each with `current` (`RecordListItem`). */
  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<Array<RecordListItem | WithheldRecord>> {
    requireCapability(ctx.actor, 'read');
    return this.records.list(ctx, parse(ListRecordsQuery, query), aiContextRequested(aiContext));
  }

  /**
   * How many records match the list's filters, exactly (ADR-0023 §4: the menu's "Waiting for review" with its count is
   * `?reviewState=candidate`). Declared before `:id`, so "count" is never read as an id.
   */
  @Get('count')
  count(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<RecordCountResponse> {
    requireCapability(ctx.actor, 'read');
    return this.records.count(ctx, parse(CountRecordsQuery, query));
  }

  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<RecordDetail | WithheldRecord> {
    requireCapability(ctx.actor, 'read');
    return this.records.get(ctx, parseId(id), aiContextRequested(aiContext));
  }

  /** In AI context a competing time value may not name a never-send source: 409 ai_not_allowed, as for evidence. */
  @Patch(':id')
  update(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string,
  ): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    return this.records.update(ctx, parseId(id), parse(UpdateRecordRequest, body), aiContextRequested(aiContext));
  }

  @Post(':id/evidence')
  @HttpCode(200)
  addEvidence(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string,
  ): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    return this.records.addEvidence(ctx, parseId(id), parse(EvidenceInput, body), aiContextRequested(aiContext));
  }

  @Delete(':id/evidence/:evidenceId')
  @HttpCode(200)
  removeEvidence(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('evidenceId') evidenceId: string): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    return this.records.removeEvidence(ctx, parseId(id), parseId(evidenceId));
  }

  @Post(':id/confirm')
  @HttpCode(200)
  confirm(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'confirm');
    return this.records.confirm(ctx, parseId(id), parse(ConfirmRecordRequest, body));
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'confirm');
    return this.records.reject(ctx, parseId(id), parse(RejectRecordRequest, body));
  }

  @Post(':id/status')
  @HttpCode(200)
  status(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    return this.records.setStatus(ctx, parseId(id), parse(SetStatusRequest, body));
  }

  @Post(':id/supersede')
  supersede(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string,
  ): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    return this.records.supersede(ctx, parseId(id), parse(SupersedeRecordRequest, body), aiContextRequested(aiContext));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    requireCapability(ctx.actor, 'delete');
    await this.records.remove(ctx, parseId(id));
  }
}
