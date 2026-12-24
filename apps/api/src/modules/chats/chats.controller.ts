// ADR-0020 §10, Ask POII's chat API (build step 3: chats without AI). The replies of starting a chat, saving a message,
// sending and changing a chat carry ids and states, never text: they are stored for Idempotency-Key replay. Reads carry
// the text. In AI context (X-POII-AI-Context: 1, #18) a chat whose kept flag is never send to AI (the person marked it so,
// or it holds an answer withheld from AI; ADR-0020 §8) is left out of the list and counted in X-POII-Withheld, and its
// own reads answer 409 ai_not_allowed. The answer path (step 5): the preview of a turn (201, the exact request; never
// stored for replay) and sending under a preview or a consent (202 with the job, or 200 when POII answered by itself);
// with AI off both answer 503 ai_disabled. Proposals (step 6): "Propose as candidate" saves an AI-drafted proposal as a
// candidate (201, or 200 with the same candidate when it was proposed before); nothing here confirms anything.
//
// ADR-0024 "Work with a model", without AI (§15 PR 2): `POST /v1/chats` with `mode` `model` (its scope, turn limit and
// own instructions), `PUT /v1/chats/:id/scope`, `PUT /v1/chats/:id/instructions` and `POST /v1/chats/:id/attachments`.
// Their replies carry ids, versions, keys and hashes, never a title or text. Nothing here sends anything.
//
// §15 PR 6: `GET /v1/chats/:id/turns/:n/reads` (the rounds and the list of reads of a turn), and the round check of "Ask
// every time": `GET /v1/chats/:id/turns/:n/rounds/:r` (what the model asks and what each choice would send; sends
// nothing) and `POST` to the same address (the person's choice: 202 with the job that goes on; ids only).
import { Body, Controller, Get, Headers, Inject, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import {
  AddChatAttachmentRequest, AddChatTurnRequest, AI_CONTEXT_HEADER, CHAT_MAX_TURNS, ChatDetailQuery, ChatRoundChoiceRequest, ChatTurnQuery, CreateModelChatRequest,
  CreateRecordsChatRequest, ListChatsQuery, ProposeChatProposalRequest, SendChatTurnRequest, SetChatInstructionsRequest, SetChatScopeRequest,
  UpdateChatRequest, WITHHELD_HEADER,
  type ChatAttachmentAcceptedResponse, type ChatAttachmentSavedResponse, type ChatCreatedResponse, type ChatDetail,
  type ChatInstructionsSavedResponse, type ChatProposalSavedResponse,
  type ChatRoundCheckView, type ChatScopeSavedResponse, type ChatTurnPreviewResponse, type ChatTurnReadsView, type ChatTurnSavedResponse,
  type ChatTurnSentResponse, type ChatTurnView,
  type ChatUpdatedResponse, type ChatView, type ChatWorkPreviewResponse,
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
/** ADR-0024 §4: `chat_round.round_no` is 1 to 20. */
const parseRoundNo = (value: string): number => z.coerce.number().int().min(1).max(20).parse(value);
/** ADR-0024: a body naming `mode` `model` is a chat of "Work with a model"; any other is read as before ("From my records"). */
const startsModelChat = (body: unknown): boolean => !!body && typeof body === 'object' && (body as { mode?: unknown }).mode === 'model';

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
    const input = startsModelChat(body) ? parse(CreateModelChatRequest, body) : parse(CreateRecordsChatRequest, body);
    const reply = await this.chats.create(ctx, input);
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

  /** ADR-0024 §3: a new version of what the model may ask POII to read (200; `changed` false when it is the same). */
  @Put(':id/scope')
  setScope(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<ChatScopeSavedResponse> {
    requireCapability(ctx.actor, 'propose');
    return this.chats.setScope(ctx, parseId(id), parse(SetChatScopeRequest, body));
  }

  /** ADR-0024 §10: a new version of "Your own instructions"; an empty text clears them (200). */
  @Put(':id/instructions')
  setInstructions(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<ChatInstructionsSavedResponse> {
    requireCapability(ctx.actor, 'propose');
    return this.chats.setInstructions(ctx, parseId(id), parse(SetChatInstructionsRequest, body));
  }

  /**
   * ADR-0024 §6: 201 with the source a completed text upload became and its key, or 200 when it was attached to this turn
   * before; 202 with the job that reads a PDF, an office file or a picture before it is attached.
   */
  @Post(':id/attachments')
  async addAttachment(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<ChatAttachmentSavedResponse | ChatAttachmentAcceptedResponse> {
    requireCapability(ctx.actor, 'propose');
    const { reply, status } = await this.chats.addAttachment(ctx, parseId(id), parse(AddChatAttachmentRequest, body));
    res.status(status);
    return reply;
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
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Param('n') n: string, @Query() query: unknown,
    @Headers(AI_CONTEXT_HEADER) aiContext?: string,
  ): Promise<ChatTurnView> {
    requireCapability(ctx.actor, 'read');
    return this.chats.turn(ctx, parseId(id), parseTurnNo(n), aiContextRequested(aiContext), parse(ChatTurnQuery, query).include === 'sent');
  }

  /** ADR-0024 §11: the rounds and the reads of a turn of "Work with a model", in order. Never a text or a never-send title. */
  @Get(':id/turns/:n/reads')
  reads(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Param('n') n: string, @Headers(AI_CONTEXT_HEADER) aiContext?: string,
  ): Promise<ChatTurnReadsView> {
    requireCapability(ctx.actor, 'read');
    return this.chats.reads(ctx, parseId(id), parseTurnNo(n), aiContextRequested(aiContext));
  }

  /**
   * ADR-0024 §3, "Ask every time": what the model asks to read in round `r` and the exact next request for each choice.
   * The person who started the chat only. Sends nothing, reads nothing for the model.
   */
  @Get(':id/turns/:n/rounds/:r')
  checkRound(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('n') n: string, @Param('r') r: string): Promise<ChatRoundCheckView> {
    requireCapability(ctx.actor, 'ai_execute');
    return this.chats.checkRound(ctx, parseId(id), parseTurnNo(n), parseRoundNo(r));
  }

  /** The person's choice on round `r`: 202 with the job that goes on ("Send these" or "Answer without them"). Ids only. */
  @Post(':id/turns/:n/rounds/:r')
  async chooseRound(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Param('n') n: string, @Param('r') r: string, @Body() body: unknown,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<ChatTurnSentResponse> {
    requireCapability(ctx.actor, 'ai_execute');
    const { reply, status } = await this.chats.chooseRound(ctx, parseId(id), parseTurnNo(n), parseRoundNo(r), parse(ChatRoundChoiceRequest, body));
    res.status(status);
    return reply;
  }

  /**
   * "Ask every time" (ADR-0020 §6): the exact request the job would send, its estimate and its limits. Sends nothing. For
   * a chat that works with a model, its first request and the turn limit ("Check before it is sent", ADR-0024 §3).
   */
  @Post(':id/turns/:n/preview')
  preview(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('n') n: string): Promise<ChatTurnPreviewResponse | ChatWorkPreviewResponse> {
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
