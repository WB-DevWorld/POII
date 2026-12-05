// ADR-0020 §10, Ask POII's chat API (build step 3: chats without AI). The replies of starting a chat, saving a message,
// sending and changing a chat carry ids and states, never text: they are stored for Idempotency-Key replay. Reads carry
// the text, for people: in AI context (X-POII-AI-Context: 1) they answer 409 ai_not_allowed until never-send reaches
// chats (ADR-0020 §12 step 4). The routes of AI answers (preview, send under a preview or a consent) answer 503
// ai_disabled until the answer path is built (step 5); proposals come with step 6.
import { Body, Controller, Get, Headers, Inject, Param, Patch, Post, Query, Res } from '@nestjs/common';
import {
  AddChatTurnRequest, AI_CONTEXT_HEADER, CHAT_MAX_TURNS, ChatDetailQuery, CreateChatRequest, ListChatsQuery, SendChatTurnRequest,
  UpdateChatRequest,
  type ChatCreatedResponse, type ChatDetail, type ChatTurnSavedResponse, type ChatTurnSentResponse, type ChatTurnView, type ChatUpdatedResponse,
  type ChatView,
} from '@poii/contracts';
import { z } from 'zod';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { ChatsService } from './chats.service.js';

const parseTurnNo = (value: string): number => z.coerce.number().int().min(1).max(CHAT_MAX_TURNS).parse(value);

@Controller('v1/chats')
export class ChatsController {
  constructor(@Inject(ChatsService) private readonly chats: ChatsService) {}

  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<ChatView[]> {
    requireCapability(ctx.actor, 'read');
    return this.chats.list(ctx, parse(ListChatsQuery, query), aiContextRequested(aiContext));
  }

  /** 201: the chat's source with the first message, and turn 1 (`unsent`). Sends nothing. */
  @Post()
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse): Promise<ChatCreatedResponse> {
    requireCapability(ctx.actor, 'propose');
    const reply = await this.chats.create(ctx, parse(CreateChatRequest, body));
    res.status(201);
    return reply;
  }

  @Get(':id')
  detail(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string,
  ): Promise<ChatDetail> {
    requireCapability(ctx.actor, 'read');
    return this.chats.detail(ctx, parseId(id), parse(ChatDetailQuery, query), aiContextRequested(aiContext));
  }

  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<ChatUpdatedResponse> {
    requireCapability(ctx.actor, 'propose');
    return this.chats.update(ctx, parseId(id), parse(UpdateChatRequest, body));
  }

  /** 201: the message saved as a new revision of the chat. Sends nothing. */
  @Post(':id/turns')
  async addTurn(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<ChatTurnSavedResponse> {
    requireCapability(ctx.actor, 'propose');
    const reply = await this.chats.addTurn(ctx, parseId(id), parse(AddChatTurnRequest, body));
    res.status(201);
    return reply;
  }

  @Get(':id/turns/:n')
  turn(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Param('n') n: string, @Headers(AI_CONTEXT_HEADER) aiContext?: string,
  ): Promise<ChatTurnView> {
    requireCapability(ctx.actor, 'read');
    return this.chats.turn(ctx, parseId(id), parseTurnNo(n), aiContextRequested(aiContext));
  }

  /** "Ask every time": the exact request comes with the answer path (ADR-0020 §12 step 5); 503 ai_disabled until then. */
  @Post(':id/turns/:n/preview')
  preview(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('n') n: string): Promise<never> {
    requireCapability(ctx.actor, 'ai_execute');
    return this.chats.preview(ctx, parseId(id), parseTurnNo(n));
  }

  /** `{ withoutAi: true }`: 200, POII answered by itself at no cost. Under a preview or a consent: 503 until step 5. */
  @Post(':id/turns/:n/send')
  async send(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Param('n') n: string, @Body() body: unknown,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<ChatTurnSentResponse> {
    requireCapability(ctx.actor, 'propose');
    const { reply, status } = await this.chats.send(ctx, parseId(id), parseTurnNo(n), parse(SendChatTurnRequest, body));
    res.status(status);
    return reply;
  }
}
