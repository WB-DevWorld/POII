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
//
// ADR-0024 "Work with a model", without AI (§15 PR 2; gated: information policy). A chat's mode is chosen when it starts
// and never changes (`409 chat_mode_fixed`). A chat of the second mode holds versions of its scope (what the model may
// ask POII to read) with the keys of what they name, versions of "Your own instructions" (each kept in the chat's text
// as a block by the person), its turn limit, and attachments: completed uploads that become ordinary sources of kind
// `upload`, recognised by their content (chat-work.ts). The message, the instructions and every attachment are checked
// for never-send passages before anything is saved. Until the turn of this mode is built (PR 4) such a chat is answered
// only without AI; its preview and a send with AI are `400 not_for_task`. "From my records" is unchanged.
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type {
  AddChatAttachmentRequest, ChatAttachmentAcceptedResponse, ChatAttachmentSavedResponse, ChatCreatedResponse, ChatDetail, ChatDetailQuery, ChatEvidenceView,
  ChatFileAttached, ChatInstructionsSavedResponse,
  ChatProposalSavedResponse, ChatRoundCheckView, ChatRoundChoiceRequest, ChatScopeSavedResponse, ChatTurnPreviewResponse, ChatTurnReadsView,
  ChatTurnSavedResponse, ChatTurnSentResponse, ChatTurnView, ChatWorkPreviewResponse,
  ChatUpdatedResponse, ChatView, CreateChatRequest, CreateModelChatRequest, ListChatsQuery, SendChatTurnRequest, SetChatInstructionsRequest,
  SetChatScopeRequest, UpdateChatRequest, CurrentDecision,
} from '@poii/contracts';
import {
  CHAT_ATTACH_FILE_JOB, CHAT_ATTACHMENT_MAX_BYTES, CHAT_ATTACHMENTS_PER_CHAT, CHAT_ATTACHMENTS_PER_MESSAGE, CHAT_MAX_TURNS,
} from '@poii/contracts';
import { and, asc, count, desc, eq, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { answerBlockText, checkAnswer, parseAskAnswer, type AskCoverage, type CheckedProposal } from '../../ai/ask-answer.js';
import { checkWorkAnswer, parseWorkAnswer, workAnswerBlockText } from '../../ai/work-answer-check.js';
import { turnCosts } from '../../ai/ask-cost.js';
import { sentView } from '../../ai/disclosure-sent.js';
import { turnWorkViews } from '../../ai/work-read-list.js';
import {
  assertChatMaySend, assertMessageMaySend, CHAT_NEVER_SEND_NOTE, chatState, LEFT_OUT_NOTE, leftOutNow, MESSAGE_NEVER_SEND, messageNeverSend,
} from '../../ai/disclosure-chat.js';
import { aiNotAllowed, assertSourceReadableByAi } from '../../ai/disclosure.js';
import { microToUsd, usdToMicro } from '../../ai/pricing.js';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { AI_EXECUTION_PORT, DB, SETTINGS, STORAGE_PORT } from '../../common/tokens.js';
import { iso, newId, sha256Hex } from '../../common/util.js';
import { can, requireCapability } from '../../authorization/authorization.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import {
  actor, aiPreview, chat, chatAttachment, chatCitation, chatInstruction, chatKey, chatMaterial, chatProposal, chatTurn, record, recordEvidence, source, sourceArrival,
  sourceIdentifier, sourcePassage, sourceRevision, upload, type ChatRow, type ChatTurnRow,
} from '../../db/schema/index.js';
import type { Exec, SourceRow } from '../../db/types.js';
import { normalisedSha256 } from '../../domain/normalise.js';
import { keepNeverSendFlags } from '../records/records.repository.js';
import { countLines } from '../../domain/text.js';
import { HEAD_BYTES, recogniseFile } from '../../file-reading/recognise.js';
import { enqueueJob, JobFailed, JobRunner, type JobRun } from '../../jobs/job-runner.js';
import type { AiAskPreview, AiAskSent, AiExecutionPort, AiProviderName, AiWorkFrom, AiWorkPreview, AiWorkSent } from '../../ports/ai-execution.js';
import type { StoragePort } from '../../ports/storage.js';
import { aiAssistantActor } from '../ai/ai.service.js';
import { FilesService } from '../sources/files.service.js';
import { writePassages } from '../sources/passages.js';
import { SourcesService } from '../sources/sources.service.js';
import { replacedByOf } from '../sources/reader.controller.js';
import { currentDecisionsOf } from '../views/views.service.js';
import { citedPassage } from './cited-passage.js';
import { proposeDraft } from './chat-proposals.js';
import {
  appendBlocks, CHAT_ORIGIN_FORMAT, CHAT_ORIGIN_FORMAT_VERSION, chatHeader, chatOriginKey, chatTitleFrom, instructionsBlockText,
  normaliseMessage, POII_SPEAKER, unquote, type ChatBlock, type PlacedBlock,
} from './chat-text.js';
import { chatLastUsedAt, chatWithSource, chatWithSourceAndLastUse, newestText, toChatViews, toTurnViews } from './chat-views.js';
import {
  assertScopeTargets, attachingJobs, attachmentText, instructionsText, issueKeys, newestInstruction, newestScope, scopeItems, scopeSha256, scopeWidened,
  workView, writeScope, type ModelScope,
} from './chat-work.js';
import { aiAnswerBlock, answerWithoutAi, type CitedItem } from './poii-answer.js';
import { workAnswerBlock, type WorkCitedItem, type WorkCitedLabel } from './work-answer.js';
import { workTaskInput } from '../../ai/work-turn.js';
import {
  itemText, pinnedPassage, retrieve, searchWords, type FoundItem, type FoundPassage, type RetrievalScope,
} from './retrieval.js';

type CreateChat = z.output<typeof CreateChatRequest>;
type CreateModelChat = z.output<typeof CreateModelChatRequest>;
type SetScope = z.output<typeof SetChatScopeRequest>;
type SetInstructions = z.output<typeof SetChatInstructionsRequest>;
type AddAttachment = z.output<typeof AddChatAttachmentRequest>;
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
/** ADR-0024 §1: a chat keeps the mode it started with. */
const modeFixed = (why: string) => conflict('chat_mode_fixed', `${why}; a chat keeps the mode it started with, so start a new chat`);
/** ADR-0024 §5 and §10. */
const instructionsNeverSend = () => conflict('instructions_never_send',
  'Your own instructions contain a passage from a source marked never send to AI. Nothing was saved.');
/** ADR-0024 §6: the refusals of an attachment, audited with their code only. */
const ATTACHMENT_REFUSALS = new Set(['attachment_not_text', 'attachment_never_send', 'attachment_too_large', 'attachment_limit']);
const attachmentNeverSend = () => conflict('attachment_never_send',
  'This file contains a passage from a source marked never send to AI. It was not attached and nothing was sent.');
const attachmentNotTaken = () => badRequest('attachment_not_text',
  'POII does not take this kind of file: it takes text, PDFs, Word, PowerPoint and Excel files and pictures, not sound, video, archives or programs. Nothing was attached and nothing was sent.');
/**
 * ADR-0024 §6 with ADR-0025 (the owner's decision of 2026-12-14): Preview and Send wait until every file attached to the
 * turn has been read and attached, or refused.
 */
async function assertNothingReading(exec: Exec, chatId: string, turnNo: number): Promise<void> {
  const reading = (await attachingJobs(exec, chatId)).filter(j => j.turnNo === turnNo);
  if (reading.length) {
    throw conflict('attachment_reading', 'A file attached to this question is still being read; preview or send it once POII has read it', {
      jobIds: reading.map(j => j.jobId),
    });
  }
}
/** ADR-0020 §6: the job that sends one turn and saves its answer. One attempt: it never repeats a provider call. */
export const ASK_TURN_JOB = 'ask_turn';
/**
 * ADR-0024 §2 and §4: the job that runs one turn of "Work with a model", round after round, and saves its answer. One
 * attempt: a round is never sent twice (a run that finds its preview claimed settles what was sent and fails the turn).
 */
export const WORK_TURN_JOB = 'work_turn';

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

/** ADR-0024 §6 (default, owner to confirm): at most 5 attachments per message and 20 per chat. */
function assertAttachmentRoom(attached: Array<{ chatTurnId: string }>, turnId: string): void {
  if (attached.filter(a => a.chatTurnId === turnId).length >= CHAT_ATTACHMENTS_PER_MESSAGE) {
    throw conflict('attachment_limit', `A message carries at most ${CHAT_ATTACHMENTS_PER_MESSAGE} attachments`, { max: CHAT_ATTACHMENTS_PER_MESSAGE, per: 'message' });
  }
  if (attached.length >= CHAT_ATTACHMENTS_PER_CHAT) {
    throw conflict('attachment_limit', `A chat holds at most ${CHAT_ATTACHMENTS_PER_CHAT} attachments; continue in a new chat`, { max: CHAT_ATTACHMENTS_PER_CHAT, per: 'chat' });
  }
}

/** What the audit log keeps of a scope version: kinds, counts, the version and its hash; never a title. */
function scopeAudit(saved: { versionNo: number; scopeSha256: string }, scope: ModelScope, widened: boolean | null): Record<string, unknown> {
  const items = scopeItems(scope);
  return {
    versionNo: saved.versionNo, scopeSha256: saved.scopeSha256, files: scope.files.kind, chats: scope.chats.kind,
    namedFiles: items.filter(i => i.kind === 'source').length, namedChats: items.filter(i => i.kind === 'chat').length,
    ...(widened === null ? {} : { widened }),
  };
}

/**
 * ADR-0024 §3 and §11: the contract's view of a work turn's first request: the definitions, the instructions and every
 * message, with an earlier round's reply shown only by its hash and the number of its items (the model's reasoning is
 * never shown). Never stored for replay.
 */
function workPreviewView(p: AiWorkPreview): ChatWorkPreviewResponse {
  return {
    previewId: p.previewId, chatId: p.chatId, turnNo: p.turnNo, provider: p.provider, model: p.model, task: 'work', tier: p.tier,
    defaultTier: p.defaultTier, priceVersion: p.priceVersion, tools: p.request.tools, instructions: p.request.instructions,
    messages: p.request.messages.map(m => {
      if (m.kind !== 'reply') return m;
      const items = JSON.stringify(m.reply.items);
      return { kind: 'reply' as const, replySha256: sha256Hex(items), itemCount: m.reply.items.length };
    }),
    promptSha256: p.promptSha256, envelopeSha256: p.envelopeSha256, promptChars: p.promptChars, historyFrom: p.historyFrom,
    historyPlainTo: p.historyPlainTo, leftOut: p.leftOut,
    attachments: p.attachments.map(a => ({
      readKey: a.readKey, fileKey: a.fileKey, sourceId: a.sourceId, outcome: a.outcome, reason: a.reason as ChatWorkPreviewResponse['attachments'][number]['reason'],
      startChar: a.startChar, endChar: a.endChar, totalChars: a.totalChars,
    })),
    inputTokensEstimate: p.inputTokensEstimate, maxOutputTokens: p.maxOutputTokens, estimatedCostUsd: p.estimatedCostUsd, turnLimitUsd: p.turnLimitUsd,
    limits: p.limits, remainingCapUsd: p.remainingCapUsd, monthlyCapUsd: p.monthlyCapUsd, dailyCapUsd: p.dailyCapUsd,
    remainingDailyCapUsd: p.remainingDailyCapUsd, expiresAt: iso(p.expiresAt),
  };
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

/** A checked answer of either mode, as saved: the first mode's (ADR-0020 §4) or a work turn's (ADR-0024 §9). */
interface AnswerToSave {
  coverage: AskCoverage;
  statements: Array<{
    statementNo: number;
    citations: Array<{
      citationNo: number; itemKey: string; label: WorkCitedLabel; recordId: string | null; recordVersionNo: number | null; sourceId: string | null;
      revisionId: string | null; startChar: number | null; endChar: number | null; quoteSha256: string;
    }>;
  }>;
  statementsRemoved: number;
  citationsRemoved: number;
  proposals: CheckedProposal[];
  proposalsDropped: number;
  /** The answer block in the model's words, with each statement's keys (or its "(From the model)" mark). */
  blockText: string;
  /** A work turn's statements of the model's own; null for the first mode (which has none and audits no count). */
  statementsModel: number | null;
}

/** The order of labels among a key's citations in POII's block: strongest first (ADR-0024 §7). */
const CITED_ORDER: readonly WorkCitedLabel[] = ['confirmed', 'replaced', 'candidate', 'source', 'earlier_answer', 'earlier_message'];

/** What was sent under a preview, or null when nothing was (`404` of `GET /v1/ai/sent/:previewId`). */
async function sentOrNull(exec: Exec, workspaceId: string, previewId: string): Promise<ChatEvidenceView['sent']> {
  try {
    return await sentView(exec, workspaceId, previewId);
  } catch (error) {
    if (error instanceof AppError && error.status === 404) return null;
    throw error;
  }
}

@Injectable()
export class ChatsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AI_EXECUTION_PORT) private readonly ai: AiExecutionPort,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(JobRunner) private readonly runner: JobRunner,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(FilesService) private readonly files: FilesService,
  ) {}

  onModuleInit() {
    // ADR-0020 §6: the job runs as the person who sent the turn, and the runner checks `ai_execute` again before it runs.
    this.runner.register(ASK_TURN_JOB, 'ai_execute', run => this.answerTurn(run));
    // ADR-0024 §2: the same for a turn of "Work with a model"; the port checks the person again before every round.
    this.runner.register(WORK_TURN_JOB, 'ai_execute', run => this.answerWorkTurn(run));
    // ADR-0024 §6 with ADR-0025 §7: a PDF, an office file or a picture attached is read, checked and attached by a job.
    this.runner.register(CHAT_ATTACH_FILE_JOB, 'propose', run => this.attachFileJob(run));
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
    const work = found.chat.mode === 'model' ? await workView(this.db.orm, id, aiContext) : null;
    const views = await this.turnViews(ctx, id, turns);
    // A person's panel: an AI context never gets it (what was sent, and passages of other sources, are not checked for it).
    const evidence = !query.evidence ? undefined : aiContext ? null : await this.evidence(ctx, id, views, query.evidence, query);
    return { ...view!, turns: views, nextBefore, leftOut, neverSendNote, scopeSource, work, ...(evidence === undefined ? {} : { evidence }) };
  }

  /** ChatEvidenceView, for one question of the page's `turns` (newest first). */
  private async evidence(
    ctx: RequestContext, chatId: string, turns: ChatTurnView[], view: NonNullable<DetailQuery['evidence']>, at: Pick<DetailQuery, 'turn' | 'cite'>,
  ): Promise<ChatEvidenceView> {
    const turn = turns.find(t => t.turnNo === at.turn) ?? turns.find(t => t.answer) ?? turns[0];
    const cited = view === 'where' && turn?.answer && turn.state !== 'answered_without_ai' ? citedPassage(turn.answer.statements, at.cite) : null;
    const [context, sent, replacedRecordIds] = await Promise.all([
      cited ? this.sources.passageAround(ctx, cited) : null,
      view === 'sent' && turn?.previewId && turn.state !== 'waiting' ? sentOrNull(this.db.orm, ctx.workspace.id, turn.previewId) : null,
      this.replacedInChat(ctx, chatId),
    ]);
    return { turnNo: turn?.turnNo ?? null, place: cited && context ? { ...cited, ...context } : null, sent, replacedRecordIds };
  }

  /** The confirmed decisions quoted from this chat that a decision in force replaced; the decisions are read only when it has any. */
  private async replacedInChat(ctx: RequestContext, chatId: string): Promise<string[]> {
    const marked = await this.db.orm.selectDistinct({ id: record.id }).from(recordEvidence).innerJoin(record, eq(record.id, recordEvidence.recordId))
      .where(and(eq(recordEvidence.sourceId, chatId), eq(record.workspaceId, ctx.workspace.id), eq(record.kind, 'decision'), eq(record.reviewState, 'confirmed')));
    if (!marked.length) return [];
    const current = (await currentDecisionsOf(this.db.orm, ctx.workspace.id)) as CurrentDecision[];
    const replaced = new Set(replacedByOf(current).map(r => r.recordId));
    return marked.map(m => m.id).filter(id => replaced.has(id));
  }

  /** `GET /v1/chats/:id/turns/:n`: one turn and its state, for JobWatcher. */
  async turn(ctx: RequestContext, id: string, turnNo: number, aiContext = false, withSent = false): Promise<ChatTurnView> {
    requireCapability(ctx.actor, 'read');
    const found = await this.findChat(this.db.orm, ctx, id);
    if (aiContext) assertSourceReadableByAi(found.source);
    const row = (await this.db.orm.select().from(chatTurn).where(and(eq(chatTurn.chatId, id), eq(chatTurn.turnNo, turnNo))))[0];
    if (!row) throw notFound('Turn');
    const [view, sent] = await Promise.all([
      this.turnViews(ctx, id, [row]).then(views => views[0]!),
      withSent && !aiContext && row.previewId ? sentOrNull(this.db.orm, ctx.workspace.id, row.previewId) : null,
    ]);
    return withSent ? { ...view, sent } : view;
  }

  /** Turns with the cost of each call and the chat's running total (ADR-0020 §7), read from the ledger. */
  private async turnViews(ctx: RequestContext, chatId: string, turns: ChatTurnRow[]): Promise<ChatTurnView[]> {
    const previewIds = turns.flatMap(t => (t.previewId && t.state !== 'unsent' ? [t.previewId] : []));
    const costs = await turnCosts(this.db.orm, this.settings, ctx.workspace.id, chatId, previewIds).catch(() => new Map());
    // ADR-0024 §11: a turn of "Work with a model" shows its rounds, its reads and what its requests sent.
    const work = await turnWorkViews(this.db.orm, ctx.workspace.id, chatId, turns);
    return toTurnViews(this.db.orm, chatId, turns, costs, work);
  }

  /**
   * `GET /v1/chats/:id/turns/:n/reads` (ADR-0024 §11): the rounds and the reads of a turn of "Work with a model" (its
   * newest sending), in order: what was asked, the outcome, sizes and hash prefixes; never a text, never a never-send
   * title. Empty for a turn not sent with AI.
   */
  async reads(ctx: RequestContext, id: string, turnNo: number, aiContext = false): Promise<ChatTurnReadsView> {
    requireCapability(ctx.actor, 'read');
    const found = await this.findChat(this.db.orm, ctx, id);
    if (aiContext) assertSourceReadableByAi(found.source);
    const row = (await this.db.orm.select().from(chatTurn).where(and(eq(chatTurn.chatId, id), eq(chatTurn.turnNo, turnNo))))[0];
    if (!row) throw notFound('Turn');
    const work = (await turnWorkViews(this.db.orm, ctx.workspace.id, id, [row])).get(row.id);
    return {
      chatId: id, turnNo, previewId: work ? row.previewId : null, rounds: work?.view.rounds ?? [], reads: work?.view.reads ?? [],
      maxRounds: work?.view.maxRounds ?? null,
    };
  }

  /**
   * `GET /v1/chats/:id/turns/:n/rounds/:r` (ADR-0024 §3, "Ask every time"): what the model asks to read in round `r`, as
   * "Send these" would send it, and the exact next request for each choice. Only the person who started the chat, with
   * `ai_execute`, while the turn waits for this check. Nothing is read for the model and nothing is sent.
   */
  async checkRound(ctx: RequestContext, id: string, turnNo: number, roundNo: number): Promise<ChatRoundCheckView> {
    this.requirePerson(ctx);
    requireCapability(ctx.actor, 'ai_execute');
    const found = await this.findChat(this.db.orm, ctx, id);
    this.assertCanSend(ctx, found);
    const turn = await this.waitingForCheck(this.db.orm, id, turnNo);
    const check = await this.ai.checkWorkRound(ctx, turn.previewId!, roundNo);
    return { chatId: id, turnNo, ...check };
  }

  /**
   * `POST /v1/chats/:id/turns/:n/rounds/:r` (ADR-0024 §3): the person's choice. In one transaction under the chat's lock:
   * the reads served (each checked again) or refused with the person's line, the next request rebuilt and compared with
   * the one the person saw (409 preview_stale, nothing kept: check again), then the job that goes on with it (202,
   * `waiting`). A turn that cannot go on (something is now never send to AI, the request no longer rebuilds, the scope is
   * gone) is `failed` with that code: "Send again" makes a new preview.
   */
  async chooseRound(
    ctx: RequestContext, id: string, turnNo: number, roundNo: number, input: ChatRoundChoiceRequest,
  ): Promise<{ reply: ChatTurnSentResponse; status: 202 }> {
    this.requirePerson(ctx);
    requireCapability(ctx.actor, 'ai_execute');
    try {
      return await this.db.orm.transaction(async tx => {
        const found = await this.findChat(tx, ctx, id, true);
        this.assertCanSend(ctx, found);
        const turn = await this.waitingForCheck(tx, id, turnNo);
        await this.assertMaySendWithAi(tx, ctx, found, turn);
        const from = await this.ai.decideWorkRound(tx, ctx, { previewId: turn.previewId!, roundNo, choice: input.choice, requestSha256: input.requestSha256 });
        const queued = await enqueueJob(tx, ctx, WORK_TURN_JOB, { chatId: id, turnId: turn.id, turnNo, previewId: turn.previewId, from }, { maxAttempts: 1 });
        await tx.update(chatTurn).set({ state: 'waiting', failureCode: null, jobId: queued.id }).where(eq(chatTurn.id, turn.id));
        await tx.update(chat).set({ updatedAt: new Date() }).where(eq(chat.sourceId, id));
        await audit(tx, ctx, 'chat.turn_checked', 'source', id, { turnNo, roundNo, choice: input.choice, previewId: turn.previewId, jobId: queued.id });
        return { reply: { chatId: id, turnNo, state: 'waiting' as const, jobId: queued.id }, status: 202 as const };
      });
    } catch (error) {
      // A turn that cannot go on ends (the message or something it holds is now never send to AI, its requests no longer
      // rebuild, its scope is gone); a stale choice or an archived chat leaves it waiting.
      const ends = error instanceof AppError
        && (error.code === 'ai_not_allowed' || (error.details as { turnEnds?: boolean } | undefined)?.turnEnds === true);
      if (ends) await this.endCheckedTurn(ctx, id, turnNo, error.code);
      throw error;
    }
  }

  /** The turn, waiting for the person's check under "Ask every time" (409 chat_round_not_waiting otherwise). */
  private async waitingForCheck(exec: Exec, chatId: string, turnNo: number): Promise<ChatTurnRow> {
    const turn = (await exec.select().from(chatTurn).where(and(eq(chatTurn.chatId, chatId), eq(chatTurn.turnNo, turnNo))))[0];
    if (!turn) throw notFound('Turn');
    if (turn.state !== 'to_check' || !turn.previewId) throw conflict('chat_round_not_waiting', 'This turn does not wait for your check');
    return turn;
  }

  /** A turn waiting for the person's check that cannot go on: `failed` with the code; audited without text. */
  private async endCheckedTurn(ctx: RequestContext, chatId: string, turnNo: number, code: string): Promise<void> {
    await this.db.orm.transaction(async tx => {
      await tx.select({ id: chat.sourceId }).from(chat).where(eq(chat.sourceId, chatId)).for('update');
      const ended = await tx.update(chatTurn).set({ state: 'failed', failureCode: code })
        .where(and(eq(chatTurn.chatId, chatId), eq(chatTurn.turnNo, turnNo), eq(chatTurn.state, 'to_check'))).returning();
      if (ended.length) {
        await audit(tx, ctx, 'chat.turn_failed', 'source', chatId, { turnNo, code, previewId: ended[0]!.previewId, jobId: ended[0]!.jobId });
      }
    });
  }

  // ----- writes ---------------------------------------------------------------------------------------

  /**
   * `POST /v1/chats`: creates the chat's source (kind `chat`, unfiled) with its first revision, the chat, and turn 1
   * (`unsent`): the message is saved before anything else, so a request carrying it can always be rebuilt. Sends nothing.
   */
  async create(ctx: RequestContext, input: CreateChat): Promise<ChatCreatedResponse> {
    if (input.mode === 'model') return this.createModel(ctx, input);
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
      if (turns.some(t => t.state === 'waiting' || t.state === 'to_check')) throw conflict('chat_turn_in_flight', 'A turn of this chat is waiting for its answer');
      if (turns.length >= CHAT_MAX_TURNS) {
        throw conflict('chat_turn_limit', `A chat holds at most ${CHAT_MAX_TURNS} turns; continue in a new chat`, { maxTurns: CHAT_MAX_TURNS });
      }
      const turnNo = (turns[turns.length - 1]?.turnNo ?? 0) + 1;
      const now = new Date();
      const { revision, placed } = await this.append(tx, ctx, found.source, [{ role: 'user', speaker: ctx.actor.displayName, at: now, text: message }], ctx.actor.id);
      // ADR-0024 §10: in the second mode the message carries "Your own instructions" in force (none: null).
      const instruction = found.chat.mode === 'model' ? await newestInstruction(tx, id) : null;
      await tx.insert(chatTurn).values({
        id: newId(), chatId: id, workspaceId: ctx.workspace.id, turnNo, askedByActorId: ctx.actor.id, messageRevisionId: revision.id,
        messageStartChar: placed[0]!.bodyStart, messageEndChar: placed[0]!.bodyEnd, createdAt: now,
        ...(instruction?.text ? { instructionId: instruction.id } : {}),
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
        await assertNothingReading(tx, id, turnNo);
        await this.answerWithoutAi(tx, ctx, found, turn);
        return { reply: { chatId: id, turnNo, state: 'answered_without_ai' as const, jobId: null }, status: 200 as const };
      });
    }
    requireCapability(ctx.actor, 'ai_execute');
    const mode = await this.readyToAsk(ctx, id, turnNo);
    // ADR-0019 §5 steps 1 to 4 under a consent: the preview is made now, with the consent, and sent by the job.
    const previewId = 'consentId' in input
      ? (mode === 'model'
        ? await this.ai.previewWork(ctx, { chatId: id, turnNo, consentId: input.consentId })
        : await this.ai.previewAsk(ctx, { chatId: id, turnNo, consentId: input.consentId })).previewId
      : input.previewId;
    return this.db.orm.transaction(async tx => {
      const found = await this.findChat(tx, ctx, id, true);
      this.assertCanSend(ctx, found);
      await repairWaiting(tx, id);
      const turn = await this.sendableTurn(tx, id, turnNo);
      await assertNothingReading(tx, id, turnNo);
      await this.assertMaySendWithAi(tx, ctx, found, turn);
      if (found.chat.mode === 'model') {
        // ADR-0024 §2: a turn of "Work with a model" always goes to the model, which may ask to read before it answers.
        const preview = await this.sendablePreview(tx, ctx, turn, previewId, 'work');
        const queued = await enqueueJob(tx, ctx, WORK_TURN_JOB, { chatId: id, turnId: turn.id, turnNo, previewId }, { maxAttempts: 1 });
        await tx.update(chatTurn).set({
          state: 'waiting', failureCode: null, previewId, jobId: queued.id, historyPlainTo: workTaskInput(preview.taskInput)?.historyPlainTo ?? null,
        }).where(eq(chatTurn.id, turn.id));
        await tx.update(chat).set({ updatedAt: new Date() }).where(eq(chat.sourceId, id));
        return { reply: { chatId: id, turnNo, state: 'waiting' as const, jobId: queued.id }, status: 202 as const };
      }
      const preview = await this.sendablePreview(tx, ctx, turn, previewId, 'ask');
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
  async preview(ctx: RequestContext, id: string, turnNo: number): Promise<ChatTurnPreviewResponse | ChatWorkPreviewResponse> {
    this.requirePerson(ctx);
    requireCapability(ctx.actor, 'ai_execute');
    const mode = await this.readyToAsk(ctx, id, turnNo);
    // ADR-0024 §3, "Check before it is sent": a chat of the second mode shows its first request and the turn limit.
    if (mode === 'model') return workPreviewView(await this.ai.previewWork(ctx, { chatId: id, turnNo, consentId: null }));
    return previewView(await this.ai.previewAsk(ctx, { chatId: id, turnNo, consentId: null }));
  }

  /**
   * Before a turn is previewed or sent with AI: the chat may be sent by the caller, the turn is the newest and not
   * answered, the person's flag and the message allow AI (ADR-0020 §8), and AI is on (503 ai_disabled otherwise). A chat
   * started without AI gets the settings' provider and the task's own tier the first time it is sent with AI.
   */
  private async readyToAsk(ctx: RequestContext, id: string, turnNo: number): Promise<string> {
    return this.db.orm.transaction(async tx => {
      const found = await this.findChat(tx, ctx, id, true);
      this.assertCanSend(ctx, found);
      await repairWaiting(tx, id);
      const turn = await this.sendableTurn(tx, id, turnNo);
      await assertNothingReading(tx, id, turnNo);
      await this.assertMaySendWithAi(tx, ctx, found, turn);
      if (!this.ai.enabled) throw aiOff();
      if (!found.chat.provider || !found.chat.tier) {
        const ai = this.chatAi(ctx, null, null, true);
        await tx.update(chat).set({ provider: ai.provider, tier: ai.tier, updatedAt: new Date() }).where(eq(chat.sourceId, id));
        await audit(tx, ctx, 'chat.updated', 'source', id, { changes: ['provider', 'tier'], provider: ai.provider, tier: ai.tier });
      }
      return found.chat.mode;
    });
  }

  /**
   * The preview a turn is sent under: the caller's own, made for this turn, unused and unexpired, and the turn's newest
   * (the turn shows the counts of its newest preview). Otherwise 404, or 409 preview_used, preview_expired or
   * preview_stale. The job checks it all again, with disclosure and the request's hash, before anything is sent.
   */
  private async sendablePreview(tx: Exec, ctx: RequestContext, turn: ChatTurnRow, previewId: string, task: 'ask' | 'work') {
    const row = (await tx.select().from(aiPreview).where(and(eq(aiPreview.id, previewId), eq(aiPreview.workspaceId, ctx.workspace.id))))[0];
    if (!row || row.createdByActorId !== ctx.actor.id) throw notFound('Preview');
    if (row.task !== task || row.chatTurnId !== turn.id) throw conflict('preview_stale', 'This preview is not for this turn; create a new preview');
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
    const modelNotCovered = parsed.answer.coverage === 'not_covered';
    const toSave: AnswerToSave = { ...checked, blockText: answerBlockText(checked.statements), statementsModel: null };
    const saved = await this.saveAnswer(ctx, turn, run.job.id, sent, toSave, (found, current, cited) => aiAnswerBlock({
      // The first mode's citations carry its four labels only.
      cited: cited.map(c => ({ key: c.key, label: c.label as CitedItem['label'], recordKind: c.recordKind })),
      statementsKept: checked.statements.length, statementsRemoved: checked.statementsRemoved, citationsRemoved: checked.citationsRemoved,
      modelNotCovered,
      looked: {
        scope: found.chat.scopeKind as 'workspace' | 'source', words: current.searchWords, pinnedKey: null,
        found: { confirmed: current.foundConfirmed, replaced: current.foundReplaced, candidate: current.foundCandidate, source: current.foundSource },
      },
      sent: { confirmed: current.sentConfirmed, replaced: current.sentReplaced, candidate: current.sentCandidate, source: current.sentSource },
    }));
    if (!saved) throw new JobFailed('turn_not_waiting', 'The turn stopped waiting while the provider answered; the answer was not saved');
    return {
      chatId, turnNo: turn.turnNo, previewId, state: 'answered', coverage: checked.coverage, statementsKept: checked.statements.length,
      statementsRemoved: checked.statementsRemoved, citationsRemoved: checked.citationsRemoved, proposals: checked.proposals.length,
      costUsd: sent.usage.costUsd,
    };
  }

  /**
   * ADR-0024 §2 and §4, one turn of "Work with a model": the port runs its rounds (the person, the consent and disclosure
   * again before each, the reads checked and served, the turn limit). The turn then waits for the person's check
   * (`to_check`, "Ask every time"), stops at a limit (`stopped`, its reads kept), fails with its code, or is answered:
   * the answer parsed and every citation checked against what the turn's requests held before anything of it is saved.
   */
  private async answerWorkTurn(run: JobRun): Promise<Record<string, unknown>> {
    const { ctx } = run;
    const payload = run.job.payload as { chatId?: unknown; turnId?: unknown; previewId?: unknown; from?: unknown };
    if (typeof payload.chatId !== 'string' || typeof payload.turnId !== 'string' || typeof payload.previewId !== 'string') {
      throw new JobFailed('invalid_payload', 'The job names no chat turn; nothing was sent');
    }
    const { chatId, turnId, previewId } = payload as { chatId: string; turnId: string; previewId: string };
    // ADR-0024 §3 (§15 PR 6): after the person's check, the turn goes on from the round and the request the person chose.
    const from = payload.from as AiWorkFrom | undefined;
    if (from !== undefined && (typeof from !== 'object' || from === null || !Number.isInteger(from.roundNo) || typeof from.requestSha256 !== 'string')) {
      throw new JobFailed('invalid_payload', 'The job names no round to go on from; nothing was sent');
    }
    const turn = (await this.db.orm.select().from(chatTurn)
      .where(and(eq(chatTurn.id, turnId), eq(chatTurn.chatId, chatId), eq(chatTurn.workspaceId, ctx.workspace.id))))[0];
    if (!turn || turn.state !== 'waiting' || turn.jobId !== run.job.id || turn.previewId !== previewId) {
      throw new JobFailed('turn_not_waiting', 'The turn is no longer waiting for this job; nothing was sent');
    }
    let sent: AiWorkSent;
    try {
      sent = await this.ai.sendWork(ctx, previewId, from);
    } catch (error) {
      // A claimed preview means an earlier run of this job got as far as the first round: never sent twice.
      const code = error instanceof AppError ? (error.code === 'preview_used' ? 'interrupted' : error.code) : 'interrupted';
      await this.failTurn(ctx, turn, run.job.id, code);
      if (error instanceof AppError) throw new JobFailed(code, error.message);
      throw error;
    }
    const base = { chatId, turnNo: turn.turnNo, previewId, rounds: sent.rounds, reads: sent.reads, costUsd: sent.usage.costUsd };
    if (sent.end === 'to_check' || sent.end === 'stopped') {
      const held = await this.holdTurn(ctx, turn, run.job.id, sent.end, sent.end === 'stopped' ? sent.code : null, sent);
      if (!held) throw new JobFailed('turn_not_waiting', 'The turn stopped waiting while the model worked; nothing more was saved');
      return { ...base, state: sent.end, code: sent.code };
    }
    if (sent.end !== 'answer') {
      const code = sent.code ?? 'provider_error';
      await this.failTurn(ctx, turn, run.job.id, code);
      throw new JobFailed(code, sent.errors.join(' ') || 'The model gave no answer');
    }
    // ADR-0024 §9: the answer format of the instructions the turn was sent with (version 2 has each statement's basis).
    const parsed = parseWorkAnswer(sent.answerText, sent.instructionsVersion);
    if (!parsed.answer) {
      await this.failTurn(ctx, turn, run.job.id, 'malformed');
      throw new JobFailed('malformed', parsed.error ?? 'The model\'s answer is not in the answer format');
    }
    const checked = checkWorkAnswer(parsed.answer, sent.items);
    const modelNotCovered = parsed.answer.coverage === 'not_covered';
    const toSave: AnswerToSave = { ...checked, blockText: workAnswerBlockText(checked.statements), statementsModel: checked.statementsModel };
    const saved = await this.saveAnswer(ctx, turn, run.job.id, sent, toSave, (_found, _current, cited) => workAnswerBlock({
      cited, statementsKept: checked.statements.length, statementsModel: checked.statementsModel, statementsEarlier: checked.statementsEarlier,
      statementsRemoved: checked.statementsRemoved, citationsRemoved: checked.citationsRemoved, modelNotCovered,
      reads: { whole: sent.reads.whole, part: sent.reads.part, refused: sent.reads.refused }, rounds: sent.rounds,
    }));
    if (!saved) throw new JobFailed('turn_not_waiting', 'The turn stopped waiting while the model answered; the answer was not saved');
    return {
      ...base, state: 'answered', coverage: checked.coverage, statementsKept: checked.statements.length, statementsModel: checked.statementsModel,
      statementsRemoved: checked.statementsRemoved, citationsRemoved: checked.citationsRemoved, proposals: checked.proposals.length,
      proposalsDropped: checked.proposalsDropped,
    };
  }

  /**
   * ADR-0024 §3 and §4: the turn waits for the person's check (`to_check`) or stopped at a limit (`stopped`, with its
   * code), if it is still waiting for this job. Its reads stay in the chat; audited without text.
   */
  private async holdTurn(
    ctx: RequestContext, turn: ChatTurnRow, jobId: string, state: 'to_check' | 'stopped', code: string | null, sent: AiWorkSent,
  ): Promise<boolean> {
    return this.db.orm.transaction(async tx => {
      await tx.select({ id: chat.sourceId }).from(chat).where(eq(chat.sourceId, turn.chatId)).for('update');
      const held = await tx.update(chatTurn).set({ state, failureCode: code })
        .where(and(eq(chatTurn.id, turn.id), eq(chatTurn.state, 'waiting'), eq(chatTurn.jobId, jobId))).returning({ id: chatTurn.id });
      if (!held.length) return false;
      await tx.update(chat).set({ updatedAt: new Date() }).where(eq(chat.sourceId, turn.chatId));
      if (state === 'stopped') {
        // ADR-0024 §5: a stopped turn's reads are in every later request of the chat; the flags follow what it read.
        await keepNeverSendFlags(tx, { chatIds: [turn.chatId] });
      }
      await audit(tx, ctx, state === 'stopped' ? 'chat.turn_stopped' : 'chat.turn_to_check', 'source', turn.chatId, {
        turnNo: turn.turnNo, state, code, previewId: turn.previewId, jobId, rounds: sent.rounds, reads: sent.reads,
      });
      return true;
    });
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
   * model's words, each with its checked keys; ADR-0024 §9: one of the model's own marked as such), attributed to the AI
   * actor of the provider and model, then POII's block. With none (the model said nothing covers it, or no statement
   * survived the check): POII's reply alone, by POII. The checked citations and the proposals (drafts, only beside kept
   * statements) are kept with the turn. Nothing is confirmed or created as a record. False when the turn no longer waits
   * for this job (nothing is saved then).
   */
  private async saveAnswer(
    ctx: RequestContext, turn: ChatTurnRow, jobId: string, sent: Pick<AiAskSent, 'items' | 'provider' | 'model'>, checked: AnswerToSave,
    poiiBlock: (found: ChatWithSource, current: ChatTurnRow, cited: WorkCitedItem[]) => { text: string },
  ): Promise<boolean> {
    return this.db.orm.transaction(async tx => {
      const found = (await chatWithSource(tx).where(and(eq(chat.sourceId, turn.chatId), eq(chat.workspaceId, ctx.workspace.id)))
        .for('update', { of: chat }))[0];
      if (!found) return false;
      const current = (await tx.select().from(chatTurn).where(eq(chatTurn.id, turn.id)))[0];
      if (!current || current.state !== 'waiting' || current.jobId !== jobId) return false;
      const itemBy = new Map(sent.items.map(i => [i.key, i]));
      const keyNo = (key: string) => Number(key.slice(1));
      // Each key with each label its checked citations carry (a read of an earlier chat may carry two), in key order.
      const pairs = new Map<string, WorkCitedItem>();
      for (const c of checked.statements.flatMap(st => st.citations)) {
        const item = itemBy.get(c.itemKey)!;
        pairs.set(`${c.itemKey}:${c.label}`, {
          key: c.itemKey, label: c.label, recordKind: item.record?.kind ?? null,
          ...(c.itemKey.startsWith('R') ? { read: item.chat ? 'chat' as const : 'file' as const } : {}),
        });
      }
      const cited = [...pairs.values()].sort((a, b) => keyNo(a.key) - keyNo(b.key) || a.key.localeCompare(b.key)
        || CITED_ORDER.indexOf(a.label) - CITED_ORDER.indexOf(b.label));
      const citationsKept = checked.statements.reduce((n, st) => n + st.citations.length, 0);
      const poii = poiiBlock(found, current, cited);
      const now = new Date();
      const kept = checked.statements.length > 0;
      // The revision has one author: the AI actor of the provider and model when it holds the model's statements, else POII.
      const assistant = kept ? await aiAssistantActor(tx, ctx, sent.provider, sent.model) : null;
      const author = assistant ?? await this.systemActor(tx, ctx);
      const blocks: ChatBlock[] = [
        ...(assistant ? [{ role: 'assistant' as const, speaker: assistant.displayName, at: now, text: checked.blockText }] : []),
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
        statementsKept: checked.statements.length, statementsModel: checked.statementsModel ?? 0, statementsRemoved: checked.statementsRemoved,
        citationsKept, citationsRemoved: checked.citationsRemoved, answeredAt: now,
      }).where(eq(chatTurn.id, turn.id));
      await tx.update(chat).set({ updatedAt: now }).where(eq(chat.sourceId, turn.chatId));
      // ADR-0020 §8: the new answer's flag, from everything its request held, and the chat's kept flag.
      await keepNeverSendFlags(tx, { chatIds: [turn.chatId] });
      // No text: the counts, the keys and the ids only.
      await audit(tx, ctx, 'chat.turn_answered', 'source', turn.chatId, {
        turnNo: turn.turnNo, state: 'answered', revisionId: revision.id, previewId: turn.previewId, jobId, answeredBy: kept ? 'ai' : 'poii',
        coverage: checked.coverage, statementsKept: checked.statements.length,
        ...(checked.statementsModel === null ? {} : { statementsModel: checked.statementsModel }),
        statementsRemoved: checked.statementsRemoved, citationsKept,
        citationsRemoved: checked.citationsRemoved, proposals: proposals.length, proposalsDropped: checked.proposalsDropped + (checked.proposals.length - proposals.length),
        citedKeys: [...new Set(cited.map(c => c.key))],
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
    if (choosing || input.turnLimitUsd !== undefined) requireCapability(ctx.actor, 'ai_execute');
    return this.db.orm.transaction(async tx => {
      const found = await this.findChat(tx, ctx, id, true);
      if (found.chat.createdByActorId !== ctx.actor.id) throw notYours();
      // ADR-0024 §1 and §4: the mode never changes; only a chat of "Work with a model" has a turn limit.
      if (input.mode !== undefined && input.mode !== found.chat.mode) throw modeFixed('This chat cannot change its mode');
      if (input.turnLimitUsd !== undefined && found.chat.mode !== 'model') throw modeFixed('Only a chat of Work with a model has a turn limit');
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
      let turnLimit = found.chat.turnLimitMicroUsd;
      let raised = false;
      if (input.turnLimitUsd !== undefined && usdToMicro(input.turnLimitUsd) !== turnLimit) {
        const next = usdToMicro(input.turnLimitUsd);
        raised = next > (turnLimit ?? 0);
        turnLimit = next;
        changes.push('turn_limit');
      }
      const updatedAt = changes.length ? new Date() : found.chat.updatedAt;
      if (changes.length) {
        await tx.update(chat).set({ provider, tier, turnLimitMicroUsd: turnLimit, updatedAt }).where(eq(chat.sourceId, id));
        // Never the title itself: it can hold the words of the first message. A raised turn limit asks again (ADR-0024 §3).
        await audit(tx, ctx, 'chat.updated', 'source', id, {
          changes, provider, tier, ...(changes.includes('turn_limit') ? { turnLimitUsd: microToUsd(turnLimit!), raised } : {}),
        });
      }
      return {
        chatId: id, provider: provider as ChatUpdatedResponse['provider'], tier: tier as ChatUpdatedResponse['tier'], updatedAt: updatedAt.toISOString(),
        ...(found.chat.mode === 'model' && turnLimit !== null ? { turnLimitUsd: microToUsd(turnLimit) } : {}),
      };
    });
  }

  // ----- "Work with a model", without AI (ADR-0024 §15 PR 2) ---------------------------------------------------------

  /**
   * `POST /v1/chats` with `mode` `model`: the chat's source, the chat with its turn limit, scope version 1 with the keys of
   * what it names, "Your own instructions" version 1 when given (kept in the text as a block by the person, before the
   * message), and turn 1 (`unsent`). The message, the instructions and what the scope names are checked before anything
   * is saved. Sends nothing.
   */
  private async createModel(ctx: RequestContext, input: CreateModelChat): Promise<ChatCreatedResponse> {
    this.requirePerson(ctx);
    requireCapability(ctx.actor, 'propose');
    const chosen = input.provider !== undefined || input.tier !== undefined;
    if (chosen || input.turnLimitUsd !== undefined) requireCapability(ctx.actor, 'ai_execute');
    const ai = this.chatAi(ctx, input.provider ?? null, input.tier ?? null, chosen);
    const message = normaliseMessage(input.message);
    assertStorable(message);
    const instructions = instructionsText(input.instructions);
    assertStorable(instructions);
    // ADR-0024 §4 and open question 1 (default, owner to confirm): USD 1.00 at every tier unless the person sets another.
    const turnLimitMicroUsd = usdToMicro(input.turnLimitUsd ?? this.settings.ai.work.turnLimitUsd);
    const scope: ModelScope = input.scope;
    return this.db.orm.transaction(async tx => {
      await assertMessageMaySend(tx, ctx.workspace.id, message, null);
      if (instructions && await messageNeverSend(tx, ctx.workspace.id, instructions, null)) throw instructionsNeverSend();
      const chatId = newId();
      await assertScopeTargets(tx, ctx, chatId, scope);
      const now = new Date();
      const title = chatTitleFrom(message);
      const header = chatHeader({ title, chatId, scope: { kind: 'workspace' }, startedAt: now, mode: 'model' });
      const speaker = ctx.actor.displayName;
      const blocks: ChatBlock[] = [
        ...(instructions ? [{ role: 'user' as const, speaker, at: now, text: instructionsBlockText(instructions) }] : []),
        { role: 'user', speaker, at: now, text: message },
      ];
      const { text, placed } = appendBlocks(header, blocks);
      const messagePlace = placed[placed.length - 1]!;
      const origin: Record<string, unknown> = { askPoii: true, format: CHAT_ORIGIN_FORMAT, formatVersion: CHAT_ORIGIN_FORMAT_VERSION };
      const row = (await tx.insert(source).values({
        id: chatId, workspaceId: ctx.workspace.id, title, kind: 'chat', mediaType: 'text/markdown', origin, originKey: chatOriginKey(chatId),
        aiAllowed: true, createdByActorId: ctx.actor.id,
      }).returning())[0]!;
      // ADR-0024 §3: the scope of this mode is its versions; the first mode's two scope columns stay `workspace` and empty.
      await tx.insert(chat).values({
        sourceId: chatId, workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, scopeKind: 'workspace', scopeSourceId: null,
        provider: ai.provider, tier: ai.tier, mode: 'model', turnLimitMicroUsd, createdAt: now, updatedAt: now,
      });
      const revision = await this.writeRevision(tx, ctx, row, { revisionNo: 1, text, actorId: ctx.actor.id, outcome: 'created' });
      const instruction = instructions ? await this.writeInstruction(tx, ctx, chatId, 1, instructions) : null;
      const saved = await writeScope(tx, ctx, chatId, 1, scope);
      const turnNo = 1;
      await tx.insert(chatTurn).values({
        id: newId(), chatId, workspaceId: ctx.workspace.id, turnNo, askedByActorId: ctx.actor.id, messageRevisionId: revision.id,
        messageStartChar: messagePlace.bodyStart, messageEndChar: messagePlace.bodyEnd, createdAt: now, instructionId: instruction?.id ?? null,
      });
      // No text, no title: kinds, counts, ids and hashes.
      await audit(tx, ctx, 'chat.created', 'source', chatId, {
        mode: 'model', provider: ai.provider, tier: ai.tier, turnLimitUsd: microToUsd(turnLimitMicroUsd), contentSha256: revision.contentSha256,
        byteLength: revision.byteLength,
      });
      await audit(tx, ctx, 'chat.scope_set', 'source', chatId, scopeAudit(saved, scope, null));
      if (instruction) await audit(tx, ctx, 'chat.instructions_changed', 'source', chatId, { versionNo: 1, textSha256: instruction.textSha256, set: true });
      await audit(tx, ctx, 'chat.turn_saved', 'source', chatId, { turnNo, revisionId: revision.id });
      return { chatId, turnNo, state: 'unsent' as const };
    });
  }

  /**
   * `PUT /v1/chats/:id/scope` (the person who started a chat of "Work with a model"): a new version of what the model may
   * ask POII to read, with the keys of what it names. The same scope again changes nothing. A wider one is `widened`: a
   * consent given for an earlier version does not cover it (ADR-0024 §3). Narrowing does not unsend what the chat already
   * read. Allowed while a turn is in flight: its reads check the scope in force at each read. Sends nothing.
   */
  async setScope(ctx: RequestContext, id: string, input: SetScope): Promise<ChatScopeSavedResponse> {
    this.requirePerson(ctx);
    requireCapability(ctx.actor, 'propose');
    const scope: ModelScope = input;
    return this.db.orm.transaction(async tx => {
      const found = await this.findChat(tx, ctx, id, true);
      this.assertCanChangeWork(ctx, found, 'Only a chat of Work with a model has a scope to change');
      const before = await newestScope(tx, id);
      const { projectOfFolder } = await assertScopeTargets(tx, ctx, id, scope);
      const sha = scopeSha256(scope);
      if (before && before.row.scopeSha256 === sha) {
        return { chatId: id, versionNo: before.row.versionNo, scopeSha256: sha, changed: false, widened: false };
      }
      const widened = before ? scopeWidened(before.scope, scope, projectOfFolder) : true;
      const saved = await writeScope(tx, ctx, id, (before?.row.versionNo ?? 0) + 1, scope);
      await tx.update(chat).set({ updatedAt: new Date() }).where(eq(chat.sourceId, id));
      await audit(tx, ctx, before ? 'chat.scope_changed' : 'chat.scope_set', 'source', id, scopeAudit(saved, scope, widened));
      return { chatId: id, versionNo: saved.versionNo, scopeSha256: saved.scopeSha256, changed: true, widened };
    });
  }

  /**
   * `PUT /v1/chats/:id/instructions` (the person who started a chat of "Work with a model"): a new version of "Your own
   * instructions", kept in the chat's text as a block by the person; empty (or only spaces) clears them. The same text
   * again changes nothing. Checked for never-send passages like a message (`409 instructions_never_send`, nothing saved).
   * The newest message, while it is not sent, carries the new version. Sends nothing.
   */
  async setInstructions(ctx: RequestContext, id: string, input: SetInstructions): Promise<ChatInstructionsSavedResponse> {
    this.requirePerson(ctx);
    requireCapability(ctx.actor, 'propose');
    const text = instructionsText(input.text);
    assertStorable(text);
    return this.db.orm.transaction(async tx => {
      const found = await this.findChat(tx, ctx, id, true);
      this.assertCanChangeWork(ctx, found, 'Only a chat of Work with a model has its own instructions');
      const before = await newestInstruction(tx, id);
      if ((before?.text ?? '') === text) {
        return { chatId: id, versionNo: before?.versionNo ?? null, textSha256: before?.textSha256 ?? null, set: !!text, changed: false };
      }
      if (text && await messageNeverSend(tx, ctx.workspace.id, text, id)) throw instructionsNeverSend();
      const now = new Date();
      await this.append(tx, ctx, found.source, [{ role: 'user', speaker: ctx.actor.displayName, at: now, text: instructionsBlockText(text) }], ctx.actor.id);
      const versionNo = (before?.versionNo ?? 0) + 1;
      const saved = await this.writeInstruction(tx, ctx, id, versionNo, text);
      const newest = (await tx.select({ id: chatTurn.id, state: chatTurn.state }).from(chatTurn).where(eq(chatTurn.chatId, id))
        .orderBy(desc(chatTurn.turnNo)).limit(1))[0];
      if (newest?.state === 'unsent') await tx.update(chatTurn).set({ instructionId: text ? saved.id : null }).where(eq(chatTurn.id, newest.id));
      await tx.update(chat).set({ updatedAt: now }).where(eq(chat.sourceId, id));
      await audit(tx, ctx, 'chat.instructions_changed', 'source', id, { versionNo, textSha256: saved.textSha256, set: !!text });
      return { chatId: id, versionNo, textSha256: saved.textSha256, set: !!text, changed: true };
    });
  }

  /**
   * `POST /v1/chats/:id/attachments` (ADR-0024 §6; the person who started a chat of "Work with a model"): a completed upload
   * of the caller's, attached to the newest turn while it can still be sent. Its kind by its first bytes (ADR-0025 §1):
   * - text: before anything is created, at most CHAT_ATTACHMENT_MAX_BYTES (`400 attachment_too_large`), text by its
   *   content (`400 attachment_not_text`), the limits per message and per chat (`409 attachment_limit`) and never-send
   *   (`409 attachment_never_send`: an exact copy of a never-send source, or a paragraph of never-send material). Then it
   *   becomes an ordinary source of kind `upload`, stated by the person (an exact copy of a source is that source), and is
   *   linked to the turn with its key; the checks run again under the chat's lock. 201, or 200 when this file was
   *   attached to this turn before.
   * - a PDF, an office file or a picture (what Files keeps; the owner's decision of 2026-12-14): at most what Files
   *   keeps (`400 attachment_too_large`) and the limits (files still being read count), then 202 with the job that reads
   *   it (attachFileJob). Preview and Send of the turn wait for it (`409 attachment_reading`).
   * A refusal is audited with its code only. Sends nothing.
   */
  async addAttachment(
    ctx: RequestContext, id: string, input: AddAttachment,
  ): Promise<{ reply: ChatAttachmentSavedResponse | ChatAttachmentAcceptedResponse; status: 200 | 201 | 202 }> {
    this.requirePerson(ctx);
    requireCapability(ctx.actor, 'propose');
    try {
      return await this.attach(ctx, id, input);
    } catch (error) {
      if (error instanceof AppError && ATTACHMENT_REFUSALS.has(error.code)) {
        await this.db.orm.transaction(tx => audit(tx, ctx, 'chat.attachment_refused', 'source', id, { code: error.code }));
      }
      throw error;
    }
  }

  private async attach(
    ctx: RequestContext, id: string, input: AddAttachment,
  ): Promise<{ reply: ChatAttachmentSavedResponse | ChatAttachmentAcceptedResponse; status: 200 | 201 | 202 }> {
    const ws = ctx.workspace.id;
    const file = (await this.db.orm.select().from(upload)
      .where(and(eq(upload.id, input.uploadId), eq(upload.workspaceId, ws), eq(upload.createdByActorId, ctx.actor.id))))[0];
    if (!file) throw notFound('Upload');
    if (file.status !== 'complete' || !file.sha256 || !file.storageKey) {
      throw conflict('upload_not_complete', `This upload is ${file.status}; attach it once the whole file has arrived and been checked`);
    }
    // The chat first, so that a chat that cannot take an attachment says so before the file is read.
    await this.db.orm.transaction(async tx => this.attachable(tx, ctx, id, input.turnNo));
    // ADR-0025 §1: the kind by the first bytes, never by the name. What Files reads or keeps is read by a job.
    const kind = await this.attachmentKind(file.storageKey, file.byteLength, file.fileName);
    if (kind === 'file') return this.attachFileLater(ctx, id, input, file);
    if (file.byteLength > CHAT_ATTACHMENT_MAX_BYTES) {
      throw badRequest('attachment_too_large', `An attachment holds at most ${CHAT_ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB of text. Nothing was attached and nothing was sent.`, {
        maxBytes: CHAT_ATTACHMENT_MAX_BYTES,
      });
    }
    const bytes = await this.storage.get(file.storageKey);
    if (!bytes) throw conflict('upload_not_complete', 'The uploaded file is no longer held; upload it again');
    const text = attachmentText(bytes);
    if (text === null) throw attachmentNotTaken();
    const sha = sha256Hex(text);
    // The source an exact copy is (the duplicate check of SourcesService.create, by content).
    const copyOf = async (tx: Exec) => (await tx.select({ id: source.id, aiAllowed: source.aiAllowed }).from(source)
      .innerJoin(sourceRevision, eq(sourceRevision.sourceId, source.id))
      .where(and(eq(source.workspaceId, ws), eq(sourceRevision.contentSha256, sha), ne(source.kind, 'chat')))
      .orderBy(asc(source.createdAt)).limit(1))[0] ?? null;

    // Every check before anything is created; a file attached to this turn before answers as it did.
    const before = await this.db.orm.transaction(async tx => {
      const { turn, attached } = await this.attachable(tx, ctx, id, input.turnNo);
      const copy = await copyOf(tx);
      if (copy && !copy.aiAllowed) throw attachmentNeverSend();
      if (await messageNeverSend(tx, ws, text, id)) throw attachmentNeverSend();
      const again = copy ? attached.find(a => a.chatTurnId === turn.id && a.sourceId === copy.id) : undefined;
      if (!again) assertAttachmentRoom(attached, turn.id);
      return again ? { reply: await this.attachmentReply(tx, id, input.turnNo, again) } : null;
    });
    if (before) return { reply: before.reply, status: 200 };

    const title = (input.title ?? file.fileName).trim().slice(0, 500) || 'Attached file';
    const made = await this.sources.create(ctx, {
      title, kind: 'upload', content: text, mediaType: file.mediaType.startsWith('text/') ? file.mediaType.slice(0, 100) : 'text/plain',
      fileName: file.fileName.slice(0, 500), origin: { attachedInChat: id }, aiAllowed: true,
    });
    return this.db.orm.transaction(async tx => {
      const { turn, attached } = await this.attachable(tx, ctx, id, input.turnNo);
      const kept = (await tx.select({ id: source.id, aiAllowed: source.aiAllowed }).from(source).where(eq(source.id, made.view.id)))[0];
      if (!kept) throw notFound('Source');
      // Marked never send to AI, or a passage of it became never-send, since the checks above.
      if (!kept.aiAllowed || await messageNeverSend(tx, ws, text, id)) throw attachmentNeverSend();
      const again = attached.find(a => a.chatTurnId === turn.id && a.sourceId === kept.id);
      if (again) return { reply: await this.attachmentReply(tx, id, input.turnNo, again), status: 200 as const };
      assertAttachmentRoom(attached, turn.id);
      const revision = (await tx.select({ id: sourceRevision.id }).from(sourceRevision)
        .where(and(eq(sourceRevision.sourceId, kept.id), eq(sourceRevision.contentSha256, sha))).orderBy(asc(sourceRevision.revisionNo)).limit(1))[0];
      if (!revision) throw new AppError(500, 'internal', 'An attached source without the revision of its text');
      await tx.insert(chatAttachment).values({
        id: newId(), chatId: id, workspaceId: ws, chatTurnId: turn.id, sourceId: kept.id, revisionId: revision.id, attachedByActorId: ctx.actor.id,
      });
      const [key] = await issueKeys(tx, id, ws, [{ kind: 'file', targetId: kept.id }]);
      await tx.update(chat).set({ updatedAt: new Date() }).where(eq(chat.sourceId, id));
      const sameContent = !made.created;
      // No title, no text: ids, the key, its size and hash.
      await audit(tx, ctx, 'chat.attachment_added', 'source', id, {
        turnNo: turn.turnNo, sourceId: kept.id, revisionId: revision.id, key, sameContent, contentSha256: sha, byteLength: Buffer.byteLength(text, 'utf8'),
      });
      return { reply: { chatId: id, turnNo: turn.turnNo, sourceId: kept.id, revisionId: revision.id, key: key!, sameContent }, status: 201 as const };
    });
  }

  /**
   * Whether an upload is a file Files reads or keeps (a PDF, an office file, a picture …: `file`), or anything else
   * (`text`, checked as text by attach, which also says when its bytes are gone). From its first HEAD_BYTES only
   * (file-reading/recognise.ts); nothing is parsed.
   */
  private async attachmentKind(key: string, byteLength: number, fileName: string): Promise<'file' | 'text'> {
    const stream = await this.storage.openRead(key);
    if (!stream) return 'text';
    const parts: Buffer[] = [];
    let got = 0;
    for await (const chunk of stream) {
      parts.push(Buffer.from(chunk));
      got += chunk.byteLength;
      if (got >= HEAD_BYTES) break;
    }
    const head = Buffer.concat(parts).subarray(0, HEAD_BYTES);
    const recognised = recogniseFile(head, fileName, head.length >= byteLength);
    return recognised.handling === 'read' || recognised.handling === 'kept' ? 'file' : 'text';
  }

  /**
   * ADR-0024 §6 with ADR-0025 §7 (the owner's decision of 2026-12-14): a PDF, an office file or a picture is attached by
   * a job that reads it first. Refused now: more than Files keeps (`400 attachment_too_large`) and a message or chat that
   * holds as many attachments as it may, files still being read counted (`409 attachment_limit`). The job is queued under
   * the chat's lock, so a turn sent meanwhile cannot miss it. 202 with the job.
   */
  private async attachFileLater(
    ctx: RequestContext, id: string, input: AddAttachment, file: { id: string; byteLength: number },
  ): Promise<{ reply: ChatAttachmentAcceptedResponse; status: 202 }> {
    const max = this.settings.files.maxOriginalBytes;
    if (file.byteLength > max) {
      throw badRequest('attachment_too_large', `This file is larger than the largest file POII keeps (${max} bytes). Nothing was attached and nothing was sent.`, {
        maxBytes: max,
      });
    }
    return this.db.orm.transaction(async tx => {
      const { turn, attached } = await this.attachable(tx, ctx, id, input.turnNo);
      const reading = (await attachingJobs(tx, id)).map(j => ({ chatTurnId: j.turnNo === turn.turnNo ? turn.id : '' }));
      assertAttachmentRoom([...attached, ...reading], turn.id);
      const queued = await enqueueJob(tx, ctx, CHAT_ATTACH_FILE_JOB, {
        chatId: id, turnNo: turn.turnNo, uploadId: file.id, title: input.title ?? null,
      }, { maxAttempts: 3 });
      return { reply: { chatId: id, turnNo: turn.turnNo, jobId: queued.id }, status: 202 as const };
    });
  }

  /**
   * The CHAT_ATTACH_FILE_JOB job (ADR-0024 §6 with ADR-0025 §7): reads the file in the reading child (FilesService
   * .attachFile), runs the never-send checks on its text (and the flag of the source the same bytes already are), and only
   * then keeps the source and attaches it to the turn, under the chat's lock, as a text attachment is attached. A refusal
   * keeps nothing and fails the job with its code (`attachment_never_send`, `attachment_limit`, `attachment_not_text`,
   * `attachment_too_large`), audited as `chat.attachment_refused` with its code only. A file kept but not read (a scan,
   * a picture, a damaged or hostile file) is attached with no text: the model cannot read it either, and nothing of it is
   * sent. Returns ChatFileAttached.
   */
  private async attachFileJob(run: JobRun): Promise<ChatFileAttached> {
    const ctx = run.ctx;
    const p = run.job.payload as { chatId?: unknown; turnNo?: unknown; uploadId?: unknown; title?: unknown };
    const id = String(p.chatId ?? '');
    const turnNo = Number(p.turnNo);
    const ws = ctx.workspace.id;
    try {
      this.requirePerson(ctx);
      // The chat can still take it; checked again when it is linked.
      await this.db.orm.transaction(async tx => this.attachable(tx, ctx, id, turnNo));
      const check = async (text: string, aiAllowed: boolean) => {
        if (!aiAllowed || await messageNeverSend(this.db.orm, ws, text, id)) throw attachmentNeverSend();
      };
      const read = await this.files.attachFile(run, {
        uploadId: String(p.uploadId ?? ''), chatId: id, title: typeof p.title === 'string' && p.title.trim() ? p.title.trim().slice(0, 500) : null,
      }, check);
      const linked = await this.db.orm.transaction(async tx => {
        const { turn, attached } = await this.attachable(tx, ctx, id, turnNo);
        const kept = (await tx.select({ id: source.id, aiAllowed: source.aiAllowed }).from(source).where(eq(source.id, read.sourceId)))[0];
        const revision = (await tx.select({ text: sourceRevision.contentText, sha: sourceRevision.contentSha256 }).from(sourceRevision)
          .where(and(eq(sourceRevision.id, read.revisionId), eq(sourceRevision.sourceId, read.sourceId))))[0];
        if (!kept || !revision) throw notFound('Source');
        // Marked never send to AI, or a passage of it became never-send, since the checks above.
        if (!kept.aiAllowed || await messageNeverSend(tx, ws, revision.text, id)) throw attachmentNeverSend();
        const again = attached.find(a => a.chatTurnId === turn.id && a.sourceId === kept.id);
        if (again) return this.attachmentReply(tx, id, turn.turnNo, again);
        assertAttachmentRoom(attached, turn.id);
        await tx.insert(chatAttachment).values({
          id: newId(), chatId: id, workspaceId: ws, chatTurnId: turn.id, sourceId: kept.id, revisionId: read.revisionId, attachedByActorId: ctx.actor.id,
        });
        const [key] = await issueKeys(tx, id, ws, [{ kind: 'file', targetId: kept.id }]);
        await tx.update(chat).set({ updatedAt: new Date() }).where(eq(chat.sourceId, id));
        // No title, no text: ids, the key, the size and hash of its text, how much of it was read.
        await audit(tx, ctx, 'chat.attachment_added', 'source', id, {
          turnNo: turn.turnNo, sourceId: kept.id, revisionId: read.revisionId, key, sameContent: read.deduplicated, contentSha256: revision.sha,
          byteLength: Buffer.byteLength(revision.text, 'utf8'), jobId: run.job.id, readState: read.reading?.state ?? null,
        });
        return { chatId: id, turnNo: turn.turnNo, sourceId: kept.id, revisionId: read.revisionId, key: key!, sameContent: read.deduplicated };
      });
      return { ...linked, mediaType: read.mediaType, reading: read.reading };
    } catch (error) {
      const code = error instanceof AppError || error instanceof JobFailed ? error.code : null;
      if (code && ATTACHMENT_REFUSALS.has(code)) {
        await this.db.orm.transaction(tx => audit(tx, ctx, 'chat.attachment_refused', 'source', id, { code, jobId: run.job.id }));
      }
      // A refusal is the file's or the chat's answer: never tried again.
      if (error instanceof AppError && error.status < 500) throw new JobFailed(error.code, error.message);
      throw error;
    }
  }

  /** The chat (locked) may take an attachment on this turn: its own, not archived, of the second mode, the turn sendable. */
  private async attachable(tx: Exec, ctx: RequestContext, id: string, turnNo: number) {
    const found = await this.findChat(tx, ctx, id, true);
    this.assertCanChangeWork(ctx, found, 'Only a chat of Work with a model takes attachments');
    await repairWaiting(tx, id);
    const turn = await this.sendableTurn(tx, id, turnNo);
    const attached = await tx.select({ chatTurnId: chatAttachment.chatTurnId, sourceId: chatAttachment.sourceId, revisionId: chatAttachment.revisionId })
      .from(chatAttachment).where(eq(chatAttachment.chatId, id));
    return { found, turn, attached };
  }

  /** The reply for a file attached to this turn before: the same source, revision and key. */
  private async attachmentReply(
    exec: Exec, chatId: string, turnNo: number, row: { sourceId: string; revisionId: string },
  ): Promise<ChatAttachmentSavedResponse> {
    const key = (await exec.select({ key: chatKey.key }).from(chatKey)
      .where(and(eq(chatKey.chatId, chatId), eq(chatKey.kind, 'file'), eq(chatKey.targetId, row.sourceId))))[0]?.key;
    if (!key) throw new AppError(500, 'internal', 'An attachment without its key');
    return { chatId, turnNo, sourceId: row.sourceId, revisionId: row.revisionId, key, sameContent: true };
  }

  /** One version of "Your own instructions": the text as stored (empty when cleared) and its SHA-256. */
  private async writeInstruction(tx: Exec, ctx: RequestContext, chatId: string, versionNo: number, text: string) {
    const row = { id: newId(), chatId, workspaceId: ctx.workspace.id, versionNo, text, textSha256: sha256Hex(text), createdByActorId: ctx.actor.id };
    await tx.insert(chatInstruction).values(row);
    return row;
  }

  /** Only the person who started it, while it is not archived, and only in the second mode (`409 chat_mode_fixed`). */
  private assertCanChangeWork(ctx: RequestContext, found: ChatWithSource, why: string): void {
    if (found.chat.createdByActorId !== ctx.actor.id) throw notYours();
    if (found.source.archivedAt) throw conflict('chat_archived', 'This chat is archived; unarchive it to go on');
    if (found.chat.mode !== 'model') throw modeFixed(why);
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
    // ADR-0024 §3 and §4: a turn waiting for the person's check is in flight; one that stopped at a limit keeps its reads
    // and is not sent again ("Go on" asks in a new message).
    if (turn.state === 'to_check') throw conflict('chat_turn_in_flight', 'This turn is waiting for you to check what the model asks to read');
    if (turn.state === 'stopped') throw conflict('chat_turn_answered', 'This turn stopped at a limit; ask again in a new message');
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
