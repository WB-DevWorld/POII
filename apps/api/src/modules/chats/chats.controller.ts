// ADR-0020 §10, Ask POII's chat API (build step 3: chats without AI). The replies of starting a chat, saving a message,
// sending and changing a chat carry ids and states, never text: they are stored for Idempotency-Key replay. Reads carry
// the text. In AI context (X-POII-AI-Context: 1, #18) a chat whose kept flag is never send to AI (the person marked it so,
// or it holds an answer withheld from AI; ADR-0020 §8) is left out of the list and counted in X-POII-Withheld, and its
// own reads answer 409 ai_not_allowed. The answer path (step 5): the preview of a turn (201, the exact request; never
// stored for replay) and sending under a preview or a consent (202 with the job, or 200 when POII answered by itself);
// with AI off both answer 503 ai_disabled. Proposals (step 6): "Propose as candidate" saves an AI-drafted proposal as a
// candidate (201, or 200 with the same candidate when it was proposed before); nothing here confirms anything.
import { Body, Controller, Get, Headers, Inject, Param, Patch, Post, Query, Res } from '@nestjs/common';
import {
  AddChatTurnRequest, AI_CONTEXT_HEADER, CHAT_MAX_TURNS, ChatDetailQuery, CreateChatRequest, ListChatsQuery, ProposeChatProposalRequest,
  SendChatTurnRequest, UpdateChatRequest, WITHHELD_HEADER,
  type ChatCreatedResponse, type ChatDetail, type ChatProposalSavedResponse, type ChatTurnPreviewResponse, type ChatTurnSavedResponse,
  type ChatTurnSentResponse, type ChatTurnView, type ChatUpdatedResponse, type ChatView,
} from '@poii/contracts';
import { z } from 'zod';
import { MAX_PROPOSALS } from '../../ai/ask-answer.js';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { ChatsService } from './chats.service.js';

const parseTurnNo = (value: string): number => z.coerce.number().int().min(1).max(CHAT_MAX_TURNS).parse(value);
const parseProposalNo = (value: string): number => z.coerce.number().int().min(1).max(MAX_PROPOSALS).parse(value);

@Controller('v1/chats')
export class ChatsController {
  constructor(@Inject(ChatsService) private readonly chats: ChatsService) {}

  @Get()
  async list(
    @Ctx() ctx: RequestContext, @Query() query: unknown, @Res({ passthrough: true }) res: PoiiResponse, @Headers(AI_CONTEXT_HEADER) aiContext?: string,
  ): Promise<ChatView[]> {
    requireCapability(ctx.actor, 'read');
    const ai = aiContextRequested(aiContext);
    const parsed = parse(ListChatsQuery, query);
    if (ai) res.setHeader(WITHHELD_HEADER, String(await this.chats.countNeverSend(ctx, parsed)));
    return this.chats.list(ctx, parsed, ai);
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

  /** "Ask every time" (ADR-0020 §6): the exact request the job would send, its estimate and its limits. Sends nothing. */
  @Post(':id/turns/:n/preview')
  preview(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('n') n: string): Promise<ChatTurnPreviewResponse> {
    requireCapability(ctx.actor, 'ai_execute');
    return this.chats.preview(ctx, parseId(id), parseTurnNo(n));
  }

  /**
   * `{ withoutAi: true }`: 200, POII answered by itself at no cost. Under a preview or a consent: 202 with the job that
   * sends it, or 200 when POII answered by itself (nothing found, nothing earlier carried).
   */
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

  /**
   * "Propose as candidate" (ADR-0020 §5): 201 with the candidate made from the AI-drafted proposal `i` of turn `n`, or
   * 200 with the same candidate when it was proposed before. Ids only, never text: stored for Idempotency-Key replay.
   */
  @Post(':id/turns/:n/proposals/:i')
  async propose(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Param('n') n: string, @Param('i') i: string, @Body() body: unknown,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<ChatProposalSavedResponse> {
    requireCapability(ctx.actor, 'propose');
    parse(ProposeChatProposalRequest, body ?? {});
    const { reply, status } = await this.chats.propose(ctx, parseId(id), parseTurnNo(n), parseProposalNo(i));
    res.status(status);
    return reply;
  }
}
