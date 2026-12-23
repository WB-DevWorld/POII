// ADR-0020 Ask POII: starting a chat and saving messages, the append-only rules of a chat's source, retrieval (§2),
// POII's own answers ("Find without AI", "Nothing POII found covers this"), the chat API, and (step 5) the answer path.
//
// The answer path (§6, §7; gated: AI spend). Nothing here calls a provider: the AI-execution port does, in a job.
// - The preview ("Ask every time") and a send under a consent build the turn's request through the port (previewAsk):
//   disclosure of everything it holds, then the scope, then the stored preview. A send under the preview the person saw
//   (the turn's newest, unused, unexpired, their own) or under a consent saves the turn `waiting` with one job
//   (ADR-0017), and answers 202. With AI off, both answer 503 ai_disabled after the chat's own checks.
// - When nothing is found and the request carries no earlier turn, POII answers by itself with no call and no cost
//   (§2, default, owner to confirm), 200.
// - The job (one attempt, never retried: a repeated call could spend twice) sends through the port (sendAsk), which
//   checks disclosure again, proves the request by its hash, claims the preview before calling (a second job for it
//   stops) and settles the cost. Then every citation is checked (ai/ask-answer.ts) before anything of the answer is
//   saved: the kept statements as the answer block, attributed to the AI actor of the provider and model, and POII's
//   block; the checked citations and the proposals (drafts) with the turn. A failed call, a refusal or an answer that is
//   not in the format leaves the turn `failed` with its code; "Send again" makes a new preview. A turn left `waiting` by a
//   job that ended without saving (the API stopped, the person lost `ai_execute`) is marked failed by the chat's next write.
// - An answer never confirms or creates a record: proposals stay with the turn until a person proposes one.
//
// Proposals (step 6, chat-proposals.ts): "Propose as candidate" saves an AI-drafted proposal as one candidate, stated by
// the AI actor that answered and created by the person who pressed; proposing it again gives the same candidate. A
// person's own proposal goes through POST /v1/records (`fromChatId`). Neither writes an approval.
//
// Never-send for chats (step 4, ai/disclosure-chat.ts): a new message that pastes never-send material is refused before
// anything is saved; the person's own flag (`chat.ai_allowed_requested`) decides whether a chat may send with AI; every
// answer keeps its flag and the chat's source its kept flag (records.repository.ts keepNeverSendFlags); reads in AI
// context leave a chat out while its kept flag is never send to AI.
//
// - A chat is a source of kind `chat` whose id is the chat's id (§1). Only this service creates one or adds text to it:
//   POST /v1/sources/:id/revisions answers 409 source_is_chat, and the duplicate check of new sources skips chats.
// - Its text only grows at the end: every new revision starts with the one before, byte for byte (checked before writing).
//   Evidence is not re-anchored; only the newest revision keeps passages.
// - Each revision has one author: the person's message by the person; POII's answer by POII (the system actor).
// - Only a person starts a chat or sends its turns, and only the person who started it (§1, §7): agent tokens and the
//   connector send no turns.
// - Nothing here confirms a record (§5, §13); only "Propose as candidate" creates one, a candidate.
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type {
  ChatCreatedResponse, ChatDetail, ChatDetailQuery, ChatProposalSavedResponse, ChatTurnPreviewResponse, ChatTurnSavedResponse,
  ChatTurnSentResponse, ChatTurnView, ChatUpdatedResponse, ChatView, CreateChatRequest, ListChatsQuery, SendChatTurnRequest, UpdateChatRequest,
} from '@poii/contracts';
import { CHAT_MAX_TURNS } from '@poii/contracts';
import { and, asc, count, desc, eq, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { answerBlockText, checkAnswer, parseAskAnswer, type CheckedAnswer } from '../../ai/ask-answer.js';
import { turnCosts } from '../../ai/ask-cost.js';
import {
  assertChatMaySend, assertMessageMaySend, CHAT_NEVER_SEND_NOTE, chatState, LEFT_OUT_NOTE, leftOutNow, MESSAGE_NEVER_SEND, messageNeverSend,
} from '../../ai/disclosure-chat.js';
import { aiNotAllowed, assertSourceReadableByAi } from '../../ai/disclosure.js';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { AI_EXECUTION_PORT, DB, SETTINGS } from '../../common/tokens.js';
import { iso, newId, sha256Hex } from '../../common/util.js';
import { can, requireCapability } from '../../authorization/authorization.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import {
  actor, aiPreview, chat, chatCitation, chatMaterial, chatProposal, chatTurn, source, sourceArrival, sourceIdentifier, sourcePassage,
  sourceRevision, type ChatRow, type ChatTurnRow,
} from '../../db/schema/index.js';
import type { Exec, SourceRow } from '../../db/types.js';
import { normalisedSha256 } from '../../domain/normalise.js';
import { keepNeverSendFlags } from '../records/records.repository.js';
import { countLines } from '../../domain/text.js';
import { enqueueJob, JobFailed, JobRunner, type JobRun } from '../../jobs/job-runner.js';
import type { AiAskPreview, AiAskSent, AiExecutionPort, AiProviderName } from '../../ports/ai-execution.js';
import { aiAssistantActor } from '../ai/ai.service.js';
import { writePassages } from '../sources/passages.js';
import { proposeDraft } from './chat-proposals.js';
import {
  appendBlocks, CHAT_ORIGIN_FORMAT, CHAT_ORIGIN_FORMAT_VERSION, chatHeader, chatOriginKey, chatTitleFrom, normaliseMessage, POII_SPEAKER,
  unquote, type ChatBlock, type PlacedBlock,
} from './chat-text.js';
import { chatLastUsedAt, chatWithSource, chatWithSourceAndLastUse, newestText, toChatViews, toTurnViews } from './chat-views.js';
import { aiAnswerBlock, answerWithoutAi, type CitedItem } from './poii-answer.js';
import {
  itemText, pinnedPassage, retrieve, searchWords, type FoundItem, type FoundPassage, type RetrievalScope,
} from './retrieval.js';

type CreateChat = z.output<typeof CreateChatRequest>;
type UpdateChat = z.output<typeof UpdateChatRequest>;
type ListChats = z.output<typeof ListChatsQuery>;
type DetailQuery = z.output<typeof ChatDetailQuery>;
type SendTurn = z.output<typeof SendChatTurnRequest>;
type ChatWithSource = { chat: ChatRow; source: SourceRow };

/** The task's own tier (ADR-0018 §1, ADR-0020 §6: `ask` uses `mid` unless a person chooses another). */
const ASK_DEFAULT_TIER = 'mid' as const;
/** Where "Ask about this passage" is kept until the first turn is answered: in the chat source's origin, ids only. */
type PinnedOrigin = { sourceId: string; revisionId: string; startChar: number; endChar: number };

const notYours = () => new AppError(403, 'chat_not_yours', 'Only the person who started this chat sends its turns and changes it');
const personOnly = () => new AppError(403, 'forbidden', 'Ask POII chats are started and sent by a person; tokens and the connector send no turns');
/** AI is off (POII_AI_PROVIDER=off): a chat answers only without AI (ADR-0020 §6). */
const aiOff = () => new AppError(503, 'ai_disabled', 'AI is off, so Ask POII answers without AI; send with withoutAi to let POII answer with what it finds', {
  withoutAi: true,
});
/** ADR-0020 §6: the job that sends one turn and saves its answer. One attempt: it never repeats a provider call. */
export const ASK_TURN_JOB = 'ask_turn';

function assertStorable(text: string) {
  if (text.includes('\u0000')) throw badRequest('invalid_content', 'A message may not contain NUL characters');
}

/**
 * A turn left `waiting` by a job that has ended without saving it (the runner refused it before the handler ran: the person
 * lost `ai_execute` or access, or the job was cancelled) is marked failed with the job's code, or `interrupted`. Its
 * preview was claimed or never sent: "Send again" makes a new one, so nothing is sent twice. A job still queued or
 * running is in flight (a running one whose lease expired is reclaimed, and its handler fails the turn itself); a turn
 * whose job cannot be found stays in flight too (jobs are never deleted), so POII never guesses that a call did not happen.
 */
async function repairWaiting(tx: Exec, chatId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE chat_turn t SET state = 'failed', failure_code = coalesce(j.error->>'code', 'interrupted')
    FROM job j
    WHERE t.chat_id = ${chatId} AND t.state = 'waiting' AND j.id = t.job_id AND j.status NOT IN ('queued', 'running')`);
}

/** The contract's view of a turn's preview: the exact request (system part and messages), never stored for replay. */
function previewView(p: AiAskPreview): ChatTurnPreviewResponse {
  return {
    previewId: p.previewId, chatId: p.chatId, turnNo: p.turnNo, provider: p.provider, model: p.model, task: 'ask', tier: p.tier,
    defaultTier: p.defaultTier, priceVersion: p.priceVersion, system: p.request.system, messages: p.request.messages,
    promptSha256: p.promptSha256, promptChars: p.promptChars, historyFrom: p.historyFrom, leftOut: p.leftOut, items: p.items,
    inputTokensEstimate: p.inputTokensEstimate, maxOutputTokens: p.maxOutputTokens, estimatedCostUsd: p.estimatedCostUsd,
    remainingCapUsd: p.remainingCapUsd, monthlyCapUsd: p.monthlyCapUsd, dailyCapUsd: p.dailyCapUsd, remainingDailyCapUsd: p.remainingDailyCapUsd,
    expiresAt: iso(p.expiresAt),
  };
}

@Injectable()
export class ChatsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AI_EXECUTION_PORT) private readonly ai: AiExecutionPort,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(JobRunner) private readonly runner: JobRunner,
  ) {}

  onModuleInit() {
    // ADR-0020 §6: the job runs as the person who sent the turn, and the runner checks `ai_execute` again before it runs.
    this.runner.register(ASK_TURN_JOB, 'ai_execute', run => this.answerTurn(run));
  }

  // ----- reads ----------------------------------------------------------------------------------------

  /**
   * `GET /v1/chats`: newest first; `mine=1` for the caller's own. In AI context (#18) a chat whose kept flag is never send
   * to AI (the person's flag, or an answer withheld) is left out; countNeverSend gives how many. `order=last_used`
   * (ADR-0023 §9 item 2): last used first, each with `lastUsedAt`; the same chats, filters and paging, only the order differs.
   */
  async list(ctx: RequestContext, query: ListChats, aiContext = false): Promise<ChatView[]> {
    requireCapability(ctx.actor, 'read');
    if (query.order === 'last_used') {
      const used = await chatWithSourceAndLastUse(this.db.orm)
        .where(and(this.listFilter(ctx, query), aiContext ? eq(source.aiAllowed, true) : undefined))
        .orderBy(desc(chatLastUsedAt()), desc(chat.createdAt), desc(chat.sourceId)).limit(query.limit).offset(query.offset);
      const views = await toChatViews(this.db.orm, used);
      return views.map((view, i) => ({ ...view, lastUsedAt: iso(used[i]!.lastUsedAt) }));
    }
    const rows = await chatWithSource(this.db.orm)
      .where(and(this.listFilter(ctx, query), aiContext ? eq(source.aiAllowed, true) : undefined))
      .orderBy(desc(chat.createdAt), desc(chat.sourceId)).limit(query.limit).offset(query.offset);
    return toChatViews(this.db.orm, rows);
  }

  /** #18: chats matching the list filter (ignoring paging) that are never send to AI; the X-POII-Withheld count. */
  async countNeverSend(ctx: RequestContext, query: ListChats): Promise<number> {
    requireCapability(ctx.actor, 'read');
    const row = (await this.db.orm.select({ n: count() }).from(chat)
      .innerJoin(source, and(eq(source.id, chat.sourceId), eq(source.kind, 'chat'), eq(source.workspaceId, chat.workspaceId)))
      .where(and(this.listFilter(ctx, query), eq(source.aiAllowed, false))))[0];
    return Number(row?.n ?? 0);
  }

  private listFilter(ctx: RequestContext, query: ListChats) {
    const archived = query.archived === 'true' ? isNotNull(source.archivedAt) : query.archived === 'false' ? isNull(source.archivedAt) : undefined;
    return and(eq(chat.workspaceId, ctx.workspace.id), archived, query.mine === '1' ? eq(chat.createdByActorId, ctx.actor.id) : undefined);
  }

  /**
   * `GET /v1/chats/:id`: the chat and its turns, newest first, in pages, with what the next turn no longer sends and the
   * chat's never-send note (ADR-0020 §8). In AI context (#18) a chat that is never send to AI is 409 ai_not_allowed.
   */
  async detail(ctx: RequestContext, id: string, query: DetailQuery, aiContext = false): Promise<ChatDetail> {
    requireCapability(ctx.actor, 'read');
    const found = await this.findChat(this.db.orm, ctx, id);
    if (aiContext) assertSourceReadableByAi(found.source);
    const [view] = await toChatViews(this.db.orm, [found]);
    const page = await this.db.orm.select().from(chatTurn)
      .where(and(eq(chatTurn.chatId, id), query.before !== undefined ? lt(chatTurn.turnNo, query.before) : undefined))
      .orderBy(desc(chatTurn.turnNo)).limit(query.limit + 1);
    const turns = page.slice(0, query.limit);
    const nextBefore = page.length > query.limit ? turns[turns.length - 1]!.turnNo : null;
    const state = await chatState(this.db.orm, id, ctx.workspace.id);
    const leftOut = leftOutNow(state);
    const withheld = state.turns.some(t => (t.state === 'answered' || t.state === 'answered_without_ai') && !t.answerAiAllowed);
    const neverSendNote = !found.chat.aiAllowedRequested ? CHAT_NEVER_SEND_NOTE : leftOut.length || withheld ? LEFT_OUT_NOTE : null;
    const scoped = found.chat.scopeSourceId
      ? (await this.db.orm.select({ id: source.id, title: source.title, aiAllowed: source.aiAllowed }).from(source)
        .where(and(eq(source.id, found.chat.scopeSourceId), eq(source.workspaceId, ctx.workspace.id))))[0] ?? null
      : null;
    const scopeSource = scoped && (!aiContext || scoped.aiAllowed) ? scoped : null;
    return { ...view!, turns: await this.turnViews(ctx, id, turns), nextBefore, leftOut, neverSendNote, scopeSource };
  }

  /** `GET /v1/chats/:id/turns/:n`: one turn and its state, for JobWatcher. */
  async turn(ctx: RequestContext, id: string, turnNo: number, aiContext = false): Promise<ChatTurnView> {
    requireCapability(ctx.actor, 'read');
    const found = await this.findChat(this.db.orm, ctx, id);
    if (aiContext) assertSourceReadableByAi(found.source);
    const row = (await this.db.orm.select().from(chatTurn).where(and(eq(chatTurn.chatId, id), eq(chatTurn.turnNo, turnNo))))[0];
    if (!row) throw notFound('Turn');
    return (await this.turnViews(ctx, id, [row]))[0]!;
  }

  /** Turns with the cost of each call and the chat's running total (ADR-0020 §7), read from the ledger. */
  private async turnViews(ctx: RequestContext, chatId: string, turns: ChatTurnRow[]): Promise<ChatTurnView[]> {
    const previewIds = turns.flatMap(t => (t.previewId && t.state !== 'unsent' ? [t.previewId] : []));
    const costs = await turnCosts(this.db.orm, this.settings, ctx.workspace.id, chatId, previewIds).catch(() => new Map());
    return toTurnViews(this.db.orm, chatId, turns, costs);
  }

  // ----- writes ---------------------------------------------------------------------------------------

  /**
   * `POST /v1/chats`: creates the chat's source (kind `chat`, unfiled) with its first revision, the chat, and turn 1
   * (`unsent`): the message is saved before anything else, so a request carrying it can always be rebuilt. Sends nothing.
   */
  async create(ctx: RequestContext, input: CreateChat): Promise<ChatCreatedResponse> {
    this.requirePerson(ctx);
    requireCapability(ctx.actor, 'propose');
    const chosen = input.provider !== undefined || input.tier !== undefined;
    if (chosen) requireCapability(ctx.actor, 'ai_execute');
    const ai = this.chatAi(ctx, input.provider ?? null, input.tier ?? null, chosen);
    const message = normaliseMessage(input.message);
    assertStorable(message);
    const scope: RetrievalScope = input.scope.kind === 'source' ? { kind: 'source', sourceId: input.scope.sourceId } : { kind: 'workspace' };
    return this.db.orm.transaction(async tx => {
      // ADR-0020 §8: a message that pastes never-send material is refused before anything is saved.
      await assertMessageMaySend(tx, ctx.workspace.id, message, null);
      if (scope.kind === 'source') await this.assertScopeSource(tx, ctx, scope.sourceId);
      // "Ask about this passage": checked now, kept in the origin (ids only) and read again when the first turn is answered.
      if (input.pinned) await pinnedPassage(tx, ctx.workspace.id, input.pinned, scope);
      const chatId = newId();
      const now = new Date();
      const title = chatTitleFrom(message);
      const header = chatHeader({ title, chatId, scope, startedAt: now });
      const { text, placed } = appendBlocks(header, [{ role: 'user', speaker: ctx.actor.displayName, at: now, text: message }]);
      const origin: Record<string, unknown> = {
        askPoii: true, format: CHAT_ORIGIN_FORMAT, formatVersion: CHAT_ORIGIN_FORMAT_VERSION,
        ...(input.pinned ? { pinned: { ...input.pinned } satisfies PinnedOrigin } : {}),
      };
      const row = (await tx.insert(source).values({
        id: chatId, workspaceId: ctx.workspace.id, title, kind: 'chat', mediaType: 'text/markdown', origin, originKey: chatOriginKey(chatId),
        aiAllowed: true, createdByActorId: ctx.actor.id,
      }).returning())[0]!;
      await tx.insert(chat).values({
        sourceId: chatId, workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, scopeKind: scope.kind,
        scopeSourceId: scope.kind === 'source' ? scope.sourceId : null, provider: ai.provider, tier: ai.tier, createdAt: now, updatedAt: now,
      });
      const revision = await this.writeRevision(tx, ctx, row, { revisionNo: 1, text, actorId: ctx.actor.id, outcome: 'created' });
      const turnNo = 1;
      await tx.insert(chatTurn).values({
        id: newId(), chatId, workspaceId: ctx.workspace.id, turnNo, askedByActorId: ctx.actor.id, messageRevisionId: revision.id,
        messageStartChar: placed[0]!.bodyStart, messageEndChar: placed[0]!.bodyEnd, createdAt: now,
      });
      await audit(tx, ctx, 'chat.created', 'source', chatId, {
        scope: scope.kind, scopeSourceId: scope.kind === 'source' ? scope.sourceId : null, pinned: !!input.pinned,
        provider: ai.provider, tier: ai.tier, contentSha256: revision.contentSha256, byteLength: revision.byteLength,
      });
      await audit(tx, ctx, 'chat.turn_saved', 'source', chatId, { turnNo, revisionId: revision.id });
      return { chatId, turnNo, state: 'unsent' as const };
    });
  }

  /** `POST /v1/chats/:id/turns`: the next message, saved as a new revision by the person. Sends nothing. */
  async addTurn(ctx: RequestContext, id: string, input: { message: string }): Promise<ChatTurnSavedResponse> {
    this.requirePerson(ctx);
    requireCapability(ctx.actor, 'propose');
    const message = normaliseMessage(input.message);
    assertStorable(message);
    return this.db.orm.transaction(async tx => {
      const found = await this.findChat(tx, ctx, id, true);
      this.assertCanSend(ctx, found);
      await assertMessageMaySend(tx, ctx.workspace.id, message, id);
      await repairWaiting(tx, id);
      const turns = await tx.select({ turnNo: chatTurn.turnNo, state: chatTurn.state }).from(chatTurn)
        .where(eq(chatTurn.chatId, id)).orderBy(asc(chatTurn.turnNo));
      if (turns.some(t => t.state === 'waiting')) throw conflict('chat_turn_in_flight', 'A turn of this chat is waiting for its answer');
      if (turns.length >= CHAT_MAX_TURNS) {
        throw conflict('chat_turn_limit', `A chat holds at most ${CHAT_MAX_TURNS} turns; continue in a new chat`, { maxTurns: CHAT_MAX_TURNS });
      }
      const turnNo = (turns[turns.length - 1]?.turnNo ?? 0) + 1;
      const now = new Date();
      const { revision, placed } = await this.append(tx, ctx, found.source, [{ role: 'user', speaker: ctx.actor.displayName, at: now, text: message }], ctx.actor.id);
      await tx.insert(chatTurn).values({
        id: newId(), chatId: id, workspaceId: ctx.workspace.id, turnNo, askedByActorId: ctx.actor.id, messageRevisionId: revision.id,
        messageStartChar: placed[0]!.bodyStart, messageEndChar: placed[0]!.bodyEnd, createdAt: now,
      });
      await tx.update(chat).set({ updatedAt: now }).where(eq(chat.sourceId, id));
      await audit(tx, ctx, 'chat.turn_saved', 'source', id, { turnNo, revisionId: revision.id });
      return { chatId: id, turnNo, state: 'unsent' as const };
    });
  }

  /**
   * `POST /v1/chats/:id/turns/:n/send`. `{ withoutAi: true }`: POII answers with what it found, labelled, at no cost
   * (ADR-0020 §2), saved like any answer, by POII. Under the preview the person saw (`previewId`) or a consent in force
   * (`consentId`): the chat's checks, then (under a consent) the preview made now, then the turn saved `waiting` with its
   * job (202); POII answers by itself when nothing was found and nothing earlier is carried (200).
   */
  async send(ctx: RequestContext, id: string, turnNo: number, input: SendTurn): Promise<{ reply: ChatTurnSentResponse; status: 200 | 202 }> {
    this.requirePerson(ctx);
    if ('withoutAi' in input) {
      requireCapability(ctx.actor, 'propose');
      return this.db.orm.transaction(async tx => {
        const found = await this.findChat(tx, ctx, id, true);
        this.assertCanSend(ctx, found);
        await repairWaiting(tx, id);
        const turn = await this.sendableTurn(tx, id, turnNo);
        await this.answerWithoutAi(tx, ctx, found, turn);
        return { reply: { chatId: id, turnNo, state: 'answered_without_ai' as const, jobId: null }, status: 200 as const };
      });
    }
    requireCapability(ctx.actor, 'ai_execute');
    await this.readyToAsk(ctx, id, turnNo);
    // ADR-0019 §5 steps 1 to 4 under a consent: the preview is made now, with the consent, and sent by the job.
    const previewId = 'consentId' in input
      ? (await this.ai.previewAsk(ctx, { chatId: id, turnNo, consentId: input.consentId })).previewId
      : input.previewId;
    return this.db.orm.transaction(async tx => {
      const found = await this.findChat(tx, ctx, id, true);
      this.assertCanSend(ctx, found);
      await repairWaiting(tx, id);
      const turn = await this.sendableTurn(tx, id, turnNo);
      await this.assertMaySendWithAi(tx, ctx, found, turn);
      const preview = await this.sendablePreview(tx, ctx, turn, previewId);
      if (await this.asksNothing(tx, turn, preview)) {
        // ADR-0020 §2 (default, owner to confirm): nothing found and nothing earlier carried: no call, no cost.
        await this.answerWithoutAi(tx, ctx, found, turn);
        return { reply: { chatId: id, turnNo, state: 'answered_without_ai' as const, jobId: null }, status: 200 as const };
      }
      const queued = await enqueueJob(tx, ctx, ASK_TURN_JOB, { chatId: id, turnId: turn.id, turnNo, previewId }, { maxAttempts: 1 });
      await tx.update(chatTurn).set({ state: 'waiting', failureCode: null, previewId, jobId: queued.id }).where(eq(chatTurn.id, turn.id));
      await tx.update(chat).set({ updatedAt: new Date() }).where(eq(chat.sourceId, id));
      return { reply: { chatId: id, turnNo, state: 'waiting' as const, jobId: queued.id }, status: 202 as const };
    });
  }

  /**
   * `POST /v1/chats/:id/turns/:n/proposals/:i` ("Propose as candidate", ADR-0020 §5): a person with `propose` saves the
   * AI-drafted proposal as one candidate (201), or gets the candidate it already became (200). Not only the person who
   * started the chat: everyone who reads a chat may propose from it. Sends nothing and confirms nothing; works with AI off.
   */
  async propose(ctx: RequestContext, id: string, turnNo: number, proposalNo: number): Promise<{ reply: ChatProposalSavedResponse; status: 200 | 201 }> {
    this.requirePerson(ctx);
    requireCapability(ctx.actor, 'propose');
    return this.db.orm.transaction(async tx => {
      const { reply, created } = await proposeDraft(tx, ctx, id, turnNo, proposalNo);
      return { reply, status: created ? 201 as const : 200 as const };
    });
  }

  /**
   * `POST /v1/chats/:id/turns/:n/preview` ("Ask every time"): the exact request the job would send, its estimate and its
   * limits. Stored as a preview (its hash, never its text) with the turn's new items; sends nothing.
   */
  async preview(ctx: RequestContext, id: string, turnNo: number): Promise<ChatTurnPreviewResponse> {
    this.requirePerson(ctx);
    requireCapability(ctx.actor, 'ai_execute');
    await this.readyToAsk(ctx, id, turnNo);
    return previewView(await this.ai.previewAsk(ctx, { chatId: id, turnNo, consentId: null }));
  }

  /**
   * Before a turn is previewed or sent with AI: the chat may be sent by the caller, the turn is the newest and not
   * answered, the person's flag and the message allow AI (ADR-0020 §8), and AI is on (503 ai_disabled otherwise). A chat
   * started without AI gets the settings' provider and the task's own tier the first time it is sent with AI.
   */
  private async readyToAsk(ctx: RequestContext, id: string, turnNo: number): Promise<void> {
    await this.db.orm.transaction(async tx => {
      const found = await this.findChat(tx, ctx, id, true);
      this.assertCanSend(ctx, found);
      await repairWaiting(tx, id);
      const turn = await this.sendableTurn(tx, id, turnNo);
      await this.assertMaySendWithAi(tx, ctx, found, turn);
      if (!this.ai.enabled) throw aiOff();
      if (!found.chat.provider || !found.chat.tier) {
        const ai = this.chatAi(ctx, null, null, true);
        await tx.update(chat).set({ provider: ai.provider, tier: ai.tier, updatedAt: new Date() }).where(eq(chat.sourceId, id));
        await audit(tx, ctx, 'chat.updated', 'source', id, { changes: ['provider', 'tier'], provider: ai.provider, tier: ai.tier });
      }
    });
  }

  /**
   * The preview a turn is sent under: the caller's own, made for this turn, unused and unexpired, and the turn's newest
   * (the turn shows the counts of its newest preview). Otherwise 404, or 409 preview_used, preview_expired or
   * preview_stale. The job checks it all again, with disclosure and the request's hash, before anything is sent.
   */
  private async sendablePreview(tx: Exec, ctx: RequestContext, turn: ChatTurnRow, previewId: string) {
    const row = (await tx.select().from(aiPreview).where(and(eq(aiPreview.id, previewId), eq(aiPreview.workspaceId, ctx.workspace.id))))[0];
    if (!row || row.createdByActorId !== ctx.actor.id) throw notFound('Preview');
    if (row.task !== 'ask' || row.chatTurnId !== turn.id) throw conflict('preview_stale', 'This preview is not for this turn; create a new preview');
    if (row.executedAt) throw conflict('preview_used', 'This preview was already sent; create a new preview');
    if (row.expiresAt.getTime() <= Date.now()) throw conflict('preview_expired', 'This preview has expired; create a new preview');
    const newest = (await tx.select({ id: aiPreview.id }).from(aiPreview).where(eq(aiPreview.chatTurnId, turn.id))
      .orderBy(desc(aiPreview.createdAt), desc(aiPreview.id)).limit(1))[0];
    if (newest?.id !== row.id) throw conflict('preview_stale', 'A newer preview of this turn exists; send that one, or create a new preview');
    return row;
  }

  /** True when the preview sends no new item and carries no earlier turn: POII answers by itself (ADR-0020 §2). */
  private async asksNothing(tx: Exec, turn: ChatTurnRow, preview: { id: string; historyFrom: number | null }): Promise<boolean> {
    const own = (await tx.select({ n: count() }).from(chatMaterial).where(eq(chatMaterial.previewId, preview.id)))[0];
    if (Number(own?.n ?? 0) > 0) return false;
    const carried = (await tx.select({ n: count() }).from(chatTurn).where(and(
      eq(chatTurn.chatId, turn.chatId), eq(chatTurn.state, 'answered'), isNotNull(chatTurn.answerStartChar),
      sql`${chatTurn.turnNo} >= ${preview.historyFrom ?? 1}`, lt(chatTurn.turnNo, turn.turnNo),
    )))[0];
    return Number(carried?.n ?? 0) === 0;
  }

  // ----- the job: send, check, save (ADR-0020 §4, §6) -------------------------------------------------------------

  /**
   * One turn's job. The turn must still be waiting for this job. The port sends (disclosure again, the hash, the claim,
   * the caps and the ceiling, the call, the settlement); a refusal or a failed call leaves the turn `failed` with its code.
   * The answer is parsed and every citation checked before anything of it is saved.
   */
  private async answerTurn(run: JobRun): Promise<Record<string, unknown>> {
    const { ctx } = run;
    const payload = run.job.payload as { chatId?: unknown; turnId?: unknown; previewId?: unknown };
    if (typeof payload.chatId !== 'string' || typeof payload.turnId !== 'string' || typeof payload.previewId !== 'string') {
      throw new JobFailed('invalid_payload', 'The job names no chat turn; nothing was sent');
    }
    const { chatId, turnId, previewId } = payload as { chatId: string; turnId: string; previewId: string };
    const turn = (await this.db.orm.select().from(chatTurn)
      .where(and(eq(chatTurn.id, turnId), eq(chatTurn.chatId, chatId), eq(chatTurn.workspaceId, ctx.workspace.id))))[0];
    if (!turn || turn.state !== 'waiting' || turn.jobId !== run.job.id || turn.previewId !== previewId) {
      throw new JobFailed('turn_not_waiting', 'The turn is no longer waiting for this job; nothing was sent');
    }
    let sent: AiAskSent;
    try {
      sent = await this.ai.sendAsk(ctx, previewId);
    } catch (error) {
      // A claimed preview means an earlier run of this job got as far as the call: never sent twice.
      const code = error instanceof AppError ? (error.code === 'preview_used' ? 'interrupted' : error.code) : 'interrupted';
      await this.failTurn(ctx, turn, run.job.id, code);
      if (error instanceof AppError) throw new JobFailed(code, error.message);
      throw error;
    }
    if (sent.outcome !== 'ok') {
      await this.failTurn(ctx, turn, run.job.id, sent.outcome);
      throw new JobFailed(sent.outcome, sent.errors.join(' ') || 'The provider gave no answer');
    }
    const parsed = parseAskAnswer(sent.answerText);
    if (!parsed.answer) {
      await this.failTurn(ctx, turn, run.job.id, 'malformed');
      throw new JobFailed('malformed', parsed.error ?? 'The provider answer is not in the answer format');
    }
    const checked = checkAnswer(parsed.answer, sent.items);
    const saved = await this.saveAnswer(ctx, turn, run.job.id, sent, checked, parsed.answer.coverage === 'not_covered');
    if (!saved) throw new JobFailed('turn_not_waiting', 'The turn stopped waiting while the provider answered; the answer was not saved');
    return {
      chatId, turnNo: turn.turnNo, previewId, state: 'answered', coverage: checked.coverage, statementsKept: checked.statements.length,
      statementsRemoved: checked.statementsRemoved, citationsRemoved: checked.citationsRemoved, proposals: checked.proposals.length,
      costUsd: sent.usage.costUsd,
    };
  }

  /** The turn `failed` with its code, if it is still waiting for this job; audited without text. */
  private async failTurn(ctx: RequestContext, turn: ChatTurnRow, jobId: string, code: string): Promise<void> {
    await this.db.orm.transaction(async tx => {
      await tx.select({ id: chat.sourceId }).from(chat).where(eq(chat.sourceId, turn.chatId)).for('update');
      const failed = await tx.update(chatTurn).set({ state: 'failed', failureCode: code })
        .where(and(eq(chatTurn.id, turn.id), eq(chatTurn.state, 'waiting'), eq(chatTurn.jobId, jobId))).returning({ id: chatTurn.id });
      if (failed.length) {
        await audit(tx, ctx, 'chat.turn_failed', 'source', turn.chatId, { turnNo: turn.turnNo, code, previewId: turn.previewId, jobId });
      }
    });
  }

  /**
   * ADR-0020 §4: the checked answer saved as one revision. With kept statements: the answer block (the statements in the
   * model's words, each with its checked keys), attributed to the AI actor of the provider and model, then POII's block.
   * With none (the model said nothing covers it, or no statement survived the check): POII's reply alone, by POII.
   * The checked citations and the proposals (drafts, only beside kept statements) are kept with the turn. Nothing is
   * confirmed or created as a record. False when the turn no longer waits for this job (nothing is saved then).
   */
  private async saveAnswer(
    ctx: RequestContext, turn: ChatTurnRow, jobId: string, sent: AiAskSent, checked: CheckedAnswer, modelNotCovered: boolean,
  ): Promise<boolean> {
    return this.db.orm.transaction(async tx => {
      const found = (await chatWithSource(tx).where(and(eq(chat.sourceId, turn.chatId), eq(chat.workspaceId, ctx.workspace.id)))
        .for('update', { of: chat }))[0];
      if (!found) return false;
      const current = (await tx.select().from(chatTurn).where(eq(chatTurn.id, turn.id)))[0];
      if (!current || current.state !== 'waiting' || current.jobId !== jobId) return false;
      const itemBy = new Map(sent.items.map(i => [i.key, i]));
      const keyNo = (key: string) => Number(key.slice(1));
      const cited: CitedItem[] = [...new Set(checked.statements.flatMap(st => st.citations.map(c => c.itemKey)))]
        .sort((a, b) => keyNo(a) - keyNo(b) || a.localeCompare(b))
        .map(key => ({ key, label: itemBy.get(key)!.label, recordKind: itemBy.get(key)!.record?.kind ?? null }));
      const citationsKept = checked.statements.reduce((n, st) => n + st.citations.length, 0);
      const poii = aiAnswerBlock({
        cited, statementsKept: checked.statements.length, statementsRemoved: checked.statementsRemoved, citationsRemoved: checked.citationsRemoved,
        modelNotCovered,
        looked: {
          scope: found.chat.scopeKind as 'workspace' | 'source', words: current.searchWords, pinnedKey: null,
          found: { confirmed: current.foundConfirmed, replaced: current.foundReplaced, candidate: current.foundCandidate, source: current.foundSource },
        },
        sent: { confirmed: current.sentConfirmed, replaced: current.sentReplaced, candidate: current.sentCandidate, source: current.sentSource },
      });
      const now = new Date();
      const kept = checked.statements.length > 0;
      // The revision has one author: the AI actor of the provider and model when it holds the model's statements, else POII.
      const assistant = kept ? await aiAssistantActor(tx, ctx, sent.provider, sent.model) : null;
      const author = assistant ?? await this.systemActor(tx, ctx);
      const blocks: ChatBlock[] = [
        ...(assistant ? [{ role: 'assistant' as const, speaker: assistant.displayName, at: now, text: answerBlockText(checked.statements) }] : []),
        { role: 'assistant', speaker: POII_SPEAKER, at: now, text: poii.text },
      ];
      const { revision, placed } = await this.append(tx, ctx, found.source, blocks, author.id);
      const answerPlace = kept ? placed[0]! : null;
      const poiiPlace = placed[placed.length - 1]!;
      const citationRows = checked.statements.flatMap(st => st.citations.map(c => ({
        id: newId(), chatTurnId: turn.id, statementNo: st.statementNo, citationNo: c.citationNo, itemKey: c.itemKey, label: c.label,
        recordId: c.recordId, recordVersionNo: c.recordVersionNo, sourceId: c.sourceId, revisionId: c.revisionId, startChar: c.startChar,
        endChar: c.endChar, quoteSha256: c.quoteSha256,
      })));
      if (citationRows.length) await tx.insert(chatCitation).values(citationRows);
      // Proposals are drafts beside an answer: with no kept statement there is no answer of the AI's to show them under.
      const proposals = kept ? checked.proposals : [];
      if (proposals.length) {
        await tx.insert(chatProposal).values(proposals.map(p => ({
          id: newId(), chatTurnId: turn.id, proposalNo: p.proposalNo, kind: p.kind, title: p.title, body: p.body, itemKey: p.itemKey,
          sourceId: p.sourceId, revisionId: p.revisionId, startChar: p.startChar, endChar: p.endChar,
        })));
      }
      await tx.update(chatTurn).set({
        state: 'answered', failureCode: null, answeredByActorId: author.id, answerRevisionId: revision.id,
        answerStartChar: answerPlace?.bodyStart ?? null, answerEndChar: answerPlace?.bodyEnd ?? null,
        poiiStartChar: poiiPlace.bodyStart, poiiEndChar: poiiPlace.bodyEnd, coverage: checked.coverage,
        statementsKept: checked.statements.length, statementsRemoved: checked.statementsRemoved, citationsKept,
        citationsRemoved: checked.citationsRemoved, answeredAt: now,
      }).where(eq(chatTurn.id, turn.id));
      await tx.update(chat).set({ updatedAt: now }).where(eq(chat.sourceId, turn.chatId));
      // ADR-0020 §8: the new answer's flag, from everything its request held, and the chat's kept flag.
      await keepNeverSendFlags(tx, { chatIds: [turn.chatId] });
      // No text: the counts, the keys and the ids only.
      await audit(tx, ctx, 'chat.turn_answered', 'source', turn.chatId, {
        turnNo: turn.turnNo, state: 'answered', revisionId: revision.id, previewId: turn.previewId, jobId, answeredBy: kept ? 'ai' : 'poii',
        coverage: checked.coverage, statementsKept: checked.statements.length, statementsRemoved: checked.statementsRemoved, citationsKept,
        citationsRemoved: checked.citationsRemoved, proposals: proposals.length, proposalsDropped: checked.proposalsDropped + (checked.proposals.length - proposals.length),
        citedKeys: cited.map(c => c.key),
      });
      return true;
    });
  }

  /**
   * `PATCH /v1/chats/:id` (the person who started it): the title (the source's; the text is not changed) and the
   * provider and tier (`ai_execute`; changing either asks again once the answer path exists, ADR-0020 §7).
   */
  async update(ctx: RequestContext, id: string, input: UpdateChat): Promise<ChatUpdatedResponse> {
    this.requirePerson(ctx);
    requireCapability(ctx.actor, 'propose');
    const choosing = input.provider !== undefined || input.tier !== undefined;
    if (choosing) requireCapability(ctx.actor, 'ai_execute');
    return this.db.orm.transaction(async tx => {
      const found = await this.findChat(tx, ctx, id, true);
      if (found.chat.createdByActorId !== ctx.actor.id) throw notYours();
      const changes: string[] = [];
      if (input.title !== undefined && input.title !== found.source.title) {
        await tx.update(source).set({ title: input.title }).where(eq(source.id, id));
        changes.push('title');
      }
      let { provider, tier } = found.chat;
      if (choosing) {
        const ai = this.chatAi(ctx, input.provider ?? (provider as AiProviderName | null), input.tier ?? (tier as 'small' | 'mid' | 'top' | null), true);
        if (ai.provider !== provider) changes.push('provider');
        if (ai.tier !== tier) changes.push('tier');
        ({ provider, tier } = ai);
      }
      const updatedAt = changes.length ? new Date() : found.chat.updatedAt;
      if (changes.length) {
        await tx.update(chat).set({ provider, tier, updatedAt }).where(eq(chat.sourceId, id));
        // Never the title itself: it can hold the words of the first message.
        await audit(tx, ctx, 'chat.updated', 'source', id, { changes, provider, tier });
      }
      return { chatId: id, provider: provider as ChatUpdatedResponse['provider'], tier: tier as ChatUpdatedResponse['tier'], updatedAt: updatedAt.toISOString() };
    });
  }

  // ----- POII's own answer ----------------------------------------------------------------------------

  /**
   * ADR-0020 §2: retrieval in AI context from the person's words only, then POII's answer: the items found, labelled,
   * each opened from the chat, or "Nothing POII found covers this.", and where it looked. Appended as one block by POII.
   * The items are kept as the turn's material under the turn's own id (nothing was sent, so there is no preview).
   */
  private async answerWithoutAi(tx: Exec, ctx: RequestContext, found: ChatWithSource, turn: ChatTurnRow): Promise<void> {
    const text = await newestText(tx, found.chat.sourceId);
    const message = unquote(text.slice(turn.messageStartChar, turn.messageEndChar));
    const previous = turn.turnNo > 1
      ? (await tx.select().from(chatTurn).where(and(eq(chatTurn.chatId, turn.chatId), eq(chatTurn.turnNo, turn.turnNo - 1))))[0]
      : undefined;
    const previousText = previous ? unquote(text.slice(previous.messageStartChar, previous.messageEndChar)) : null;
    // ADR-0020 §8: a message that pastes never-send material now is left out of the next turn, its search words included.
    const previousMessage = previousText !== null && await messageNeverSend(tx, ctx.workspace.id, previousText, turn.chatId) ? null : previousText;
    const scope: RetrievalScope = found.chat.scopeKind === 'source'
      ? { kind: 'source', sourceId: found.chat.scopeSourceId! }
      : { kind: 'workspace' };
    const words = await searchWords(tx, message, previousMessage);
    const retrieval = await retrieve(tx, { workspaceId: ctx.workspace.id, words, scope });

    const items: FoundItem[] = [];
    let neverSendLeftOut = retrieval.neverSendLeftOut;
    let pinnedItem: FoundPassage | null = null;
    const pinned = turn.turnNo === 1 ? (found.source.origin as { pinned?: PinnedOrigin }).pinned : undefined;
    if (pinned) {
      // Read again now: what became never send to AI since the chat started is left out and counted, like any match.
      try {
        pinnedItem = await pinnedPassage(tx, ctx.workspace.id, pinned, scope);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        if (error.code === 'ai_not_allowed') neverSendLeftOut++;
      }
    }
    if (pinnedItem) items.push(pinnedItem);
    items.push(...retrieval.items.filter(i => !(pinnedItem && i.kind === 'passage' && i.revisionId === pinnedItem.revisionId
      && i.startChar === pinnedItem.startChar && i.endChar === pinnedItem.endChar)));
    const counts = { confirmed: 0, replaced: 0, candidate: 0, source: 0 };
    for (const item of items) counts[item.label]++;

    let next = await this.nextItemNo(tx, found.chat.sourceId);
    const keyed = items.map(item => ({ key: `M${next++}`, item }));
    const answer = answerWithoutAi(keyed, { scope: scope.kind, words, found: counts, pinnedKey: pinnedItem ? keyed[0]!.key : null });
    const system = await this.systemActor(tx, ctx);
    const now = new Date();
    const block: ChatBlock = { role: 'assistant', speaker: POII_SPEAKER, at: now, text: answer.text };
    const { revision, placed } = await this.append(tx, ctx, found.source, [block], system.id);
    if (keyed.length) {
      await tx.insert(chatMaterial).values(keyed.map(({ key, item }) => ({
        id: newId(), chatTurnId: turn.id, previewId: turn.id, itemKey: key, itemKind: item.kind, label: item.label,
        ...(item.kind === 'record'
          ? { recordId: item.recordId, recordVersionNo: item.versionNo }
          : { sourceId: item.sourceId, revisionId: item.revisionId, startChar: item.startChar, endChar: item.endChar }),
        textSha256: sha256Hex(itemText(item)),
      })));
    }
    await tx.update(chatTurn).set({
      state: 'answered_without_ai', failureCode: null, answeredByActorId: system.id, answerRevisionId: revision.id,
      answerStartChar: null, answerEndChar: null, poiiStartChar: placed[0]!.bodyStart, poiiEndChar: placed[0]!.bodyEnd,
      coverage: answer.coverage, foundConfirmed: counts.confirmed, foundReplaced: counts.replaced, foundCandidate: counts.candidate,
      foundSource: counts.source, sentConfirmed: 0, sentReplaced: 0, sentCandidate: 0, sentSource: 0, neverSendLeftOut,
      searchWords: words, answeredAt: now,
    }).where(eq(chatTurn.id, turn.id));
    await tx.update(chat).set({ updatedAt: now }).where(eq(chat.sourceId, found.chat.sourceId));
    // ADR-0020 §8: the new answer's flag, from what it drew on and the person's message, and the chat's kept flag.
    await keepNeverSendFlags(tx, { chatIds: [found.chat.sourceId] });
    // No text, no title: the counts and ids only.
    await audit(tx, ctx, 'chat.turn_answered', 'source', found.chat.sourceId, {
      turnNo: turn.turnNo, state: 'answered_without_ai', revisionId: revision.id, coverage: answer.coverage, found: counts, neverSendLeftOut,
      itemKeys: keyed.map(k => k.key),
    });
  }

  /** The next item number of a chat: keys are unique across the whole chat, so a key in its text names one item. */
  private async nextItemNo(tx: Exec, chatId: string): Promise<number> {
    const row = (await tx.execute<{ n: number | null }>(sql`
      SELECT max(substring(m.item_key FROM 2)::int) AS n FROM chat_material m JOIN chat_turn t ON t.id = m.chat_turn_id WHERE t.chat_id = ${chatId}`)).rows[0];
    return Number(row?.n ?? 0) + 1;
  }

  // ----- the chat's text --------------------------------------------------------------------------------

  /**
   * Appends blocks as the chat source's next revision, written by `actorId`. ADR-0020 §1: the new text starts with the
   * newest revision byte for byte (checked here, before writing); evidence is not re-anchored; only the newest revision
   * keeps passages.
   */
  private async append(
    tx: Exec, ctx: RequestContext, chatSource: SourceRow, blocks: ChatBlock[], actorId: string,
  ): Promise<{ revision: { id: string; contentSha256: string; byteLength: number }; placed: PlacedBlock[] }> {
    const latest = (await tx.select({ revisionNo: sourceRevision.revisionNo, contentText: sourceRevision.contentText }).from(sourceRevision)
      .where(eq(sourceRevision.sourceId, chatSource.id)).orderBy(desc(sourceRevision.revisionNo)).limit(1))[0];
    if (!latest) throw new AppError(500, 'internal', 'A chat source without a revision');
    const { text, placed } = appendBlocks(latest.contentText, blocks);
    if (!text.startsWith(latest.contentText) || text.length <= latest.contentText.length) {
      throw new AppError(500, 'internal', 'A chat revision must start with the one before');
    }
    const revision = await this.writeRevision(tx, ctx, chatSource, { revisionNo: latest.revisionNo + 1, text, actorId, outcome: 'revision_added' });
    return { revision, placed };
  }

  /** One revision of a chat source with its passages and its arrival; the passages of every older revision go. */
  private async writeRevision(
    tx: Exec, ctx: RequestContext, chatSource: SourceRow,
    input: { revisionNo: number; text: string; actorId: string; outcome: 'created' | 'revision_added' },
  ): Promise<{ id: string; contentSha256: string; byteLength: number }> {
    const id = newId();
    const contentSha256 = sha256Hex(input.text);
    const byteLength = Buffer.byteLength(input.text, 'utf8');
    // No original bytes are stored for a chat (storage_key null): its text is POII's own, held in the revision.
    await tx.insert(sourceRevision).values({
      id, sourceId: chatSource.id, revisionNo: input.revisionNo, contentText: input.text, contentSha256, byteLength,
      lineCount: countLines(input.text), storageKey: null, createdByActorId: input.actorId, normalisedSha256: normalisedSha256(input.text),
    });
    await writePassages(tx, {
      id, sourceId: chatSource.id, workspaceId: chatSource.workspaceId, contentText: input.text, origin: chatSource.origin,
      title: chatSource.title, createdByActorId: input.actorId,
    });
    // ADR-0020 §1: the newest revision holds every earlier passage unchanged, so nothing is lost for search or recognition.
    await tx.delete(sourcePassage).where(and(eq(sourcePassage.sourceId, chatSource.id), ne(sourcePassage.revisionId, id)));
    await tx.delete(sourceIdentifier).where(and(eq(sourceIdentifier.sourceId, chatSource.id), ne(sourceIdentifier.revisionId, id)));
    await tx.insert(sourceArrival).values({
      id: newId(), workspaceId: chatSource.workspaceId, sourceId: chatSource.id, revisionId: id, outcome: input.outcome, actorId: input.actorId,
      requestId: ctx.requestId ?? null, kind: 'chat', title: chatSource.title, fileName: null, originKey: chatSource.originKey,
      origin: {}, contentSha256, byteLength, aiAllowedRequested: chatSource.aiAllowed,
    });
    return { id, contentSha256, byteLength };
  }

  // ----- checks -------------------------------------------------------------------------------------------

  private requirePerson(ctx: RequestContext): void {
    if (ctx.actor.kind !== 'person') throw personOnly();
  }

  /** The chat, only through a source of kind `chat` in this workspace; locked for a write. */
  private async findChat(exec: Exec, ctx: RequestContext, id: string, lock = false): Promise<ChatWithSource> {
    const query = chatWithSource(exec).where(and(eq(chat.sourceId, id), eq(chat.workspaceId, ctx.workspace.id)));
    const row = (await (lock ? query.for('update', { of: chat }) : query))[0];
    if (!row) throw notFound('Chat');
    return row;
  }

  /** Only the person who started it, while it is not archived and its one source (if any) still exists. */
  private assertCanSend(ctx: RequestContext, found: ChatWithSource): void {
    if (found.chat.createdByActorId !== ctx.actor.id) throw notYours();
    if (found.source.archivedAt) throw conflict('chat_archived', 'This chat is archived; unarchive it to go on');
    if (found.chat.scopeKind === 'source' && found.chat.scopeSourceId === null) {
      throw conflict('chat_scope_gone', 'The one source this chat was about was deleted; the chat stays readable and cannot go on');
    }
  }

  /**
   * ADR-0020 §1 and §8, before anything is sent with AI: the person's own flag (not the kept one: a withheld answer does
   * not stop a chat), and the turn's message against never-send material now.
   */
  private async assertMaySendWithAi(exec: Exec, ctx: RequestContext, found: ChatWithSource, turn: ChatTurnRow): Promise<void> {
    assertChatMaySend(found.chat);
    const text = await newestText(exec, found.chat.sourceId);
    const message = unquote(text.slice(turn.messageStartChar, turn.messageEndChar));
    if (await messageNeverSend(exec, ctx.workspace.id, message, found.chat.sourceId)) throw aiNotAllowed(MESSAGE_NEVER_SEND, { check: 'message' });
  }

  /** The turn to send: the newest one, not waiting, not answered. */
  private async sendableTurn(exec: Exec, chatId: string, turnNo: number): Promise<ChatTurnRow> {
    const turns = await exec.select().from(chatTurn).where(eq(chatTurn.chatId, chatId)).orderBy(desc(chatTurn.turnNo));
    const turn = turns.find(t => t.turnNo === turnNo);
    if (!turn) throw notFound('Turn');
    if (turn.state === 'waiting') throw conflict('chat_turn_in_flight', 'This turn is waiting for its answer');
    if (turn.state === 'answered' || turn.state === 'answered_without_ai') {
      throw conflict('chat_turn_answered', 'This turn is answered; ask again in a new message');
    }
    if (turns[0]!.turnNo !== turnNo) {
      throw conflict('chat_turn_not_latest', 'Only the newest message of a chat is sent, so that its answer follows it', { latestTurnNo: turns[0]!.turnNo });
    }
    return turn;
  }

  /** A one-source chat is about a source of this workspace that is not a chat and may go to AI (a chat draws on nothing else). */
  private async assertScopeSource(tx: Exec, ctx: RequestContext, sourceId: string): Promise<void> {
    const row = (await tx.select({ kind: source.kind, aiAllowed: source.aiAllowed }).from(source)
      .where(and(eq(source.id, sourceId), eq(source.workspaceId, ctx.workspace.id))))[0];
    if (!row) throw notFound('Source');
    if (row.kind === 'chat') throw conflict('source_is_chat', 'A chat cannot be about another Ask POII chat');
    if (!row.aiAllowed) throw aiNotAllowed('This source is marked never send to AI; Ask POII draws nothing from it', { sourceId });
  }

  /**
   * The provider and tier of a chat. Chosen (`ai_execute`): the given ones, else the chat's or the settings' provider and
   * the task's own tier. Not chosen: the settings' provider and the task's tier for a caller who may use AI while AI is
   * on, else neither (a chat answered without AI).
   */
  private chatAi(
    ctx: RequestContext, provider: AiProviderName | null, tier: 'small' | 'mid' | 'top' | null, chosen: boolean,
  ): { provider: AiProviderName | null; tier: 'small' | 'mid' | 'top' | null } {
    const fallback = this.ai.enabled ? this.ai.status().defaultProvider : null;
    if (chosen) {
      const name = provider ?? fallback;
      if (!name) throw conflict('provider_unavailable', 'No AI provider is set up; start the chat without choosing one, and POII answers without AI');
      return { provider: name, tier: tier ?? ASK_DEFAULT_TIER };
    }
    if (fallback && can(ctx.actor, 'ai_execute')) return { provider: fallback, tier: ASK_DEFAULT_TIER };
    return { provider: null, tier: null };
  }

  /** POII, the system actor that writes POII's own blocks; created as the identity bootstrap does when a workspace has none. */
  private async systemActor(tx: Exec, ctx: RequestContext): Promise<{ id: string }> {
    const find = () => tx.select({ id: actor.id }).from(actor)
      .where(and(eq(actor.workspaceId, ctx.workspace.id), eq(actor.kind, 'system'))).orderBy(asc(actor.createdAt), asc(actor.id)).limit(1);
    const existing = (await find())[0];
    if (existing) return existing;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('poii.local-owner.bootstrap'))`);
    const again = (await find())[0];
    if (again) return again;
    const created = (await tx.insert(actor).values({
      id: newId(), workspaceId: ctx.workspace.id, kind: 'system', displayName: 'POII system', authority: null, details: {},
    }).returning({ id: actor.id }))[0]!;
    await audit(tx, ctx, 'actor.created', 'actor', created.id, { kind: 'system', createdBy: 'ask-poii' });
    return created;
  }
}
