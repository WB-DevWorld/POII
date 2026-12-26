// ADR-0026 §11: the routes of saving chats from connected tools. Registered only while POII_CAPTURE_ENABLED=true
// (app.module.ts); otherwise each of these paths answers 404. `POST /v1/captures/messages` takes a capture token only
// (its body is read by capture-body.ts, at most 2 MB); every other route needs a signed-in person holding
// `manage_connectors`. docs/api.md, "Saving chats from connected tools (ADR-0026)".
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Res } from '@nestjs/common';
import {
  CaptureChatsQuery, CaptureConnectionsQuery, CaptureMessagesRequest, CreateCaptureConnectionRequest, UpdateCaptureConnectionRequest,
  type CaptureChatView, type CaptureConnectionListItem, type CaptureConnectionView, type CaptureMessagesResponse, type CreatedCaptureConnectionResponse,
} from '@poii/contracts';
import { parseId } from '../../common/params.js';
import { Ctx, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { CaptureRateLimited, CaptureService } from './capture.service.js';

@Controller('v1/captures')
export class CaptureController {
  constructor(@Inject(CaptureService) private readonly capture: CaptureService) {}

  /** A connected tool's messages of one chat (§3, §8, §9). Counts, keys and ids come back, never text. */
  @Post('messages')
  @HttpCode(200)
  async messages(@Ctx() ctx: RequestContext, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse): Promise<CaptureMessagesResponse> {
    try {
      return await this.capture.capture(ctx, parse(CaptureMessagesRequest, body));
    } catch (error) {
      if (error instanceof CaptureRateLimited) res.setHeader('retry-after', String(error.retryAfterSeconds));
      throw error;
    }
  }

  @Get('connections')
  connections(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<CaptureConnectionListItem[]> {
    return this.capture.listConnections(ctx, parse(CaptureConnectionsQuery, query));
  }

  /** Connects a tool: 201 with a new connection (a hook's capture token secret, shown once), 200 when it already saves. */
  @Post('connections')
  async connect(@Ctx() ctx: RequestContext, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse): Promise<CreatedCaptureConnectionResponse> {
    const { reply, created } = await this.capture.connect(ctx, parse(CreateCaptureConnectionRequest, body));
    res.status(created ? 201 : 200);
    return reply;
  }

  @Patch('connections/:id')
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<CaptureConnectionView> {
    return this.capture.update(ctx, parseId(id), parse(UpdateCaptureConnectionRequest, body));
  }

  /** "Stop saving": the capture token stops working at once; what was saved stays. */
  @Delete('connections/:id')
  stop(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<CaptureConnectionView> {
    return this.capture.stop(ctx, parseId(id));
  }

  @Get('chats')
  chats(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<CaptureChatView[]> {
    return this.capture.listChats(ctx, parse(CaptureChatsQuery, query));
  }

  /** "Show the newest messages now" (§2). */
  @Post('chats/:id/settle')
  @HttpCode(200)
  settle(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<CaptureChatView> {
    return this.capture.settleNow(ctx, parseId(id));
  }
}
