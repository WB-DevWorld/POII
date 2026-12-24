// ADR-0029: meetings. Registered only while POII_MEETINGS_ENABLED=true (app.module.ts); otherwise every path answers 404.
import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import {
  MeetingRecordingPartRequest, MeetingTranscriptRequest, type MeetingProposalsResponse, type MeetingRecordingPartResponse,
  type MeetingStatus, type MeetingTranscriptResponse,
} from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { MeetingsService } from './meetings.service.js';

@Controller('v1/meetings')
export class MeetingsController {
  constructor(@Inject(MeetingsService) private readonly meetings: MeetingsService) {}

  @Get('status')
  status(@Ctx() ctx: RequestContext): MeetingStatus {
    requireCapability(ctx.actor, 'read');
    return this.meetings.status();
  }

  @Post('transcripts')
  @HttpCode(200)
  transcript(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<MeetingTranscriptResponse> {
    requireCapability(ctx.actor, 'propose');
    return this.meetings.importTranscript(ctx, parse(MeetingTranscriptRequest, body));
  }

  @Post('recordings/parts')
  @HttpCode(200)
  part(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<MeetingRecordingPartResponse> {
    requireCapability(ctx.actor, 'propose');
    requireCapability(ctx.actor, 'ai_execute');
    return this.meetings.addPart(ctx, parse(MeetingRecordingPartRequest, body));
  }

  @Post(':sourceId/proposals')
  @HttpCode(200)
  proposals(@Ctx() ctx: RequestContext, @Param('sourceId') sourceId: string): Promise<MeetingProposalsResponse> {
    requireCapability(ctx.actor, 'propose');
    return this.meetings.propose(ctx, parseId(sourceId));
  }
}
