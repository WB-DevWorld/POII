// ADR-0024 §11 (§15 PR 6), the binding of a turn of "Work with a model": every round's request rebuilt from POII's own
// rows and proven by the sha256 stored for it before it was sent. Information policy and AI spend. Reads only.
//
// The preview binds the first request (its sha256, canonical form version 2) and the envelope (what later rounds may be
// drawn from). Every later request is built from three things only, and so is rebuilt from them: the request before it;
// the model's reply to it, as received (`chat_round_reply`, kept as the exact text received); and the reads served for
// that reply (`chat_read`, each proven by the sha256 of its text as sent, work-turn.ts servedReadResults), with POII's
// note after the results of the last round that may ask to read. So round k's request is round k-1's, byte for byte,
// then the reply and its results; nothing earlier is edited or reordered.
//
// One rebuild serves three readers: "What was sent" (disclosure-sent.ts, every round, all or nothing), the round check of
// "Ask every time" (the exact next request before the person chooses) and the job that goes on after the person chose
// (the request it sends must be the one the person saw). Disclosure first, every time: the first request is rebuilt
// with its stored decisions (the chat's flag, the message, "Your own instructions", the attachments, the history), then
// every read a sent request carried is checked against never-send now. Never-send comes before "gone": a read that is
// gone does not hide one that is never send to AI now.
import { and, asc, eq, gte, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { anthropicToolCalls } from '../adapters/anthropic.ai-execution.js';
import { openaiToolCalls } from '../adapters/openai.ai-execution.js';
import { AppError } from '../common/errors.js';
import { newId } from '../common/util.js';
import {
  aiPreview, chat, chatAttachment, chatRead, chatRound, chatRoundReply, chatTurn, source,
  type ChatReadRow, type ChatRoundRow, type ChatRow, type ChatTurnRow,
} from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import type {
  AiAskSentItem, AiProviderName, AiProviderReply, AiToolCall, AiToolResult, AiWorkMessage, AiWorkRequest,
} from '../ports/ai-execution.js';
import { LAST_READ_NOTE } from './work-prompt.js';
import { withRound } from './work-request.js';
import {
  buildWorkRequest, planAttachments, readsAllowed, resultTextOf, servedReadResults, WorkRebuildError, workRequestSha256, workTaskInput,
  type BuiltWorkRequest, type ReadResult, type WorkTaskInput,
} from './work-turn.js';

type PreviewRow = typeof aiPreview.$inferSelect;

/** The read requests of a stored reply, in order, read the way its provider's client reads them; null when it cannot be. */
export function replyToolCalls(provider: string, items: unknown[]): AiToolCall[] | null {
  if (provider === 'anthropic') return anthropicToolCalls(items);
  if (provider === 'openai') return openaiToolCalls(items);
  return null;
}

/** The note POII adds to the results of a round, by its place in the attempt (1 for the first round). */
export const noteAfter = (index: number, maxRounds: number): string | null => (index === maxRounds - 1 ? LAST_READ_NOTE : null);

/**
 * The first request of a stored preview, rebuilt from POII's rows with the decisions it stored (work-turn.ts
 * buildWorkRequest with `fixed`), disclosure included. An attachment's source marked never send to AI is `never_send`, one
 * that is gone `not_held` (in that order), one that changed `changed`.
 */
export async function rebuildWorkFirst(
  exec: Exec, workspaceId: string, chatRow: ChatRow, turn: ChatTurnRow, preview: PreviewRow, input: WorkTaskInput,
): Promise<BuiltWorkRequest> {
  const attached = await exec.select({ sourceId: chatAttachment.sourceId }).from(chatAttachment).where(eq(chatAttachment.chatTurnId, turn.id));
  if (attached.length) {
    const rows = await exec.select({ id: source.id, aiAllowed: source.aiAllowed }).from(source)
      .where(and(inArray(source.id, attached.map(a => a.sourceId)), eq(source.workspaceId, workspaceId)));
    if (rows.some(r => !r.aiAllowed)) throw new WorkRebuildError('never_send', 'A file attached to this message is marked never send to AI now');
    if (rows.length < new Set(attached.map(a => a.sourceId)).size) throw new WorkRebuildError('not_held', 'A file attached to this message is gone');
  }
  let attachments;
  try {
    attachments = await planAttachments(exec, { workspaceId, chatId: chatRow.sourceId, turn, limits: input.limits, nextReadKeyNo: 1, newId });
  } catch (error) {
    if (error instanceof AppError && error.code === 'ai_not_allowed') throw new WorkRebuildError('never_send', error.message);
    throw new WorkRebuildError('changed', error instanceof Error ? error.message : 'An attachment changed');
  }
  if (attachments.some(a => a.insert) || attachments.map(a => a.row.id).join() !== input.attachmentReadIds.join()) {
    throw new WorkRebuildError('changed', 'The attachments are not those previewed');
  }
  return buildWorkRequest(exec, {
    workspaceId, chat: chatRow, turn, provider: preview.provider as AiProviderName, model: preview.model, limits: input.limits,
    toolsVersion: input.toolsVersion, instructionsVersion: input.instructionsVersion, attachments,
    fixed: {
      historyFrom: preview.historyFrom ?? 1, historyPlainTo: input.historyPlainTo, leftOut: preview.leftOut ?? [], leftOutReads: input.leftOutReads,
      noteOnMessage: input.noteOnMessage,
    },
  });
}

/** One sending of a turn (its preview, `firstRoundNo` on): its rounds and its reads, in order. */
export interface WorkAttempt {
  rounds: ChatRoundRow[];
  /** Its attachments (round 0), then every read its rounds' replies asked for, in order. */
  reads: ChatReadRow[];
}

/**
 * The rounds and reads of one sending of a turn: from the preview's first round up to the first round of a later sending
 * of the same turn (a turn sent again after a failure numbers on), with the attachments its first request carried.
 */
export async function workAttempt(exec: Exec, preview: Pick<PreviewRow, 'id' | 'chatTurnId'>, input: WorkTaskInput): Promise<WorkAttempt> {
  if (!preview.chatTurnId) return { rounds: [], reads: [] };
  const later = await exec.select({ taskInput: aiPreview.taskInput }).from(aiPreview).where(and(
    eq(aiPreview.chatTurnId, preview.chatTurnId), eq(aiPreview.task, 'work'), isNotNull(aiPreview.executedAt), ne(aiPreview.id, preview.id),
  ));
  const after = later.map(p => workTaskInput(p.taskInput)?.firstRoundNo ?? 0).filter(n => n > input.firstRoundNo);
  const end = after.length ? Math.min(...after) : Number.MAX_SAFE_INTEGER;
  const rounds = (await exec.select().from(chatRound)
    .where(and(eq(chatRound.chatTurnId, preview.chatTurnId), gte(chatRound.roundNo, input.firstRoundNo))).orderBy(asc(chatRound.roundNo)))
    .filter(r => r.roundNo < end);
  const attached = new Set(input.attachmentReadIds);
  const reads = (await exec.select().from(chatRead).where(eq(chatRead.chatTurnId, preview.chatTurnId))
    .orderBy(asc(chatRead.roundNo), asc(chatRead.orderNo)))
    .filter(r => (r.roundNo === 0 && attached.has(r.id)) || (r.roundNo >= input.firstRoundNo && r.roundNo < end));
  return { rounds, reads };
}

/** The round whose request carried a read: the first round for an attachment, the next round for a read; null when not sent. */
export function carriedBy(read: Pick<ChatReadRow, 'roundNo'>, rounds: ReadonlyArray<Pick<ChatRoundRow, 'roundNo'>>, firstRoundNo: number): number | null {
  const no = read.roundNo === 0 ? firstRoundNo : read.roundNo + 1;
  return rounds.some(r => r.roundNo === no) ? no : null;
}

/** One round of a turn, rebuilt. */
export interface RebuiltRound {
  row: ChatRoundRow;
  /** The request this round sent, proven by the sha256 stored before it was sent. */
  request: AiWorkRequest;
  /** What this request added to the one before it: the reply and its results (none for the first round). */
  added: AiWorkMessage[];
}

export interface RebuiltWorkTurn {
  preview: PreviewRow;
  input: WorkTaskInput;
  chatRow: ChatRow;
  turn: ChatTurnRow;
  first: BuiltWorkRequest;
  attempt: WorkAttempt;
  rounds: RebuiltRound[];
  /** The newest round's reply as received; null when it has none (or no round was sent). */
  lastReply: AiProviderReply | null;
  /** Each served read's result as sent, rebuilt (null when it no longer rebuilds), by read id. */
  results: Map<string, ReadResult | null>;
  /**
   * With `carryLast`: the request after the newest round (its reply and the results of every read it asked for, all
   * decided); null otherwise.
   */
  next: AiWorkRequest | null;
  /** Everything the rebuilt requests (and `next`) sent and did not leave out, by key: what an answer may cite. */
  items: AiAskSentItem[];
}

/**
 * ADR-0024 §11: every round of one sending of a turn, rebuilt and proven, all or nothing. Throws WorkRebuildError:
 * `never_send` (something a sent request held is never send to AI now), `not_held` (the preview's chat or turn, a reply,
 * or something read is gone; replies are never in a backup) or `changed` (a rebuilt request does not hash as stored).
 * With `carryLast`, the reads of the newest round are checked as if sent, and `next` is the request that would carry them.
 */
export async function rebuildWorkTurn(
  exec: Exec, workspaceId: string, preview: PreviewRow, options: { carryLast?: boolean } = {},
): Promise<RebuiltWorkTurn> {
  const input = workTaskInput(preview.taskInput);
  if (preview.task !== 'work' || !input || !preview.chatTurnId) throw new WorkRebuildError('changed', 'This preview is not a turn of a chat that works with a model');
  const chatRow = (await exec.select().from(chat).where(and(eq(chat.sourceId, preview.sourceId), eq(chat.workspaceId, workspaceId))))[0];
  const turn = (await exec.select().from(chatTurn).where(and(eq(chatTurn.id, preview.chatTurnId), eq(chatTurn.workspaceId, workspaceId))))[0];
  if (!chatRow || !turn) throw new WorkRebuildError('not_held', 'The chat or its turn is gone');
  const first = await rebuildWorkFirst(exec, workspaceId, chatRow, turn, preview, input);
  if (workRequestSha256(first.request) !== preview.promptSha256) throw new WorkRebuildError('changed', 'The first request does not hash as previewed');

  const attempt = await workAttempt(exec, preview, input);
  const { rounds } = attempt;
  if (rounds.some((r, i) => r.roundNo !== input.firstRoundNo + i)) throw new WorkRebuildError('changed', 'A round of this turn is missing');
  const lastNo = rounds.at(-1)?.roundNo ?? null;
  const carried = (r: ChatReadRow) => carriedBy(r, rounds, input.firstRoundNo) !== null
    || (!!options.carryLast && lastNo !== null && r.roundNo === lastNo);
  const sent = attempt.reads.filter(r => (r.outcome === 'whole' || r.outcome === 'part') && carried(r));
  const results = await servedReadResults(exec, workspaceId, chatRow.sourceId, sent);
  const allowed = await readsAllowed(exec, workspaceId, chatRow.sourceId, sent);
  // Never-send first, then gone, then changed.
  if (sent.some(r => allowed.get(r.id) === false)) throw new WorkRebuildError('never_send', 'Something this turn read is never send to AI now');
  if (sent.some(r => allowed.get(r.id) !== true)) throw new WorkRebuildError('not_held', 'Something this turn read is gone');
  if (sent.some(r => !results.get(r.id))) throw new WorkRebuildError('changed', 'Something this turn read no longer rebuilds as sent');

  const replies = rounds.length
    ? await exec.select({ id: chatRoundReply.chatRoundId, items: chatRoundReply.itemsText }).from(chatRoundReply)
      .where(inArray(chatRoundReply.chatRoundId, rounds.map(r => r.id)))
    : [];
  const replyOf = (round: ChatRoundRow): AiProviderReply | null => {
    const text = replies.find(x => x.id === round.id)?.items;
    if (text === undefined) return null;
    let items: unknown;
    try {
      items = JSON.parse(text);
    } catch {
      throw new WorkRebuildError('changed', 'A reply is not as it was received');
    }
    if (!Array.isArray(items)) throw new WorkRebuildError('changed', 'A reply is not as it was received');
    return { provider: preview.provider as AiProviderName, model: preview.model, items };
  };
  /** The request after `round`: its reply as received and one result per read request of it, in the order asked. */
  const after = (request: AiWorkRequest, round: ChatRoundRow, index: number): { request: AiWorkRequest; added: AiWorkMessage[] } => {
    if (round.endedAs !== 'reads') throw new WorkRebuildError('changed', 'A round that did not ask to read has a round after it');
    const reply = replyOf(round);
    if (!reply) throw new WorkRebuildError('not_held', 'A reply of this turn is not held');
    const asked = attempt.reads.filter(r => r.roundNo === round.roundNo);
    const calls = replyToolCalls(preview.provider, reply.items);
    if (!calls || calls.length !== asked.length || calls.some((c, i) => c.callId !== asked[i]!.callId || asked[i]!.orderNo !== i + 1)) {
      throw new WorkRebuildError('changed', 'The reads of a round are not those its reply asked for');
    }
    const out: AiToolResult[] = [];
    for (const r of asked) {
      const text = resultTextOf(r, results.get(r.id));
      if (text === null) throw new WorkRebuildError('changed', 'A read of a sent round has no result');
      out.push({ callId: r.callId!, text });
    }
    const note = noteAfter(index, input.limits.maxRounds);
    const next = withRound(request, { reply, toolCalls: calls }, out, note);
    return { request: next, added: next.messages.slice(request.messages.length) };
  };

  const built: RebuiltRound[] = [];
  let request = first.request;
  let added: AiWorkMessage[] = [];
  for (const [i, round] of rounds.entries()) {
    if (i > 0) ({ request, added } = after(request, rounds[i - 1]!, i));
    if (workRequestSha256(request) !== round.requestSha256) throw new WorkRebuildError('changed', `Round ${round.roundNo} does not hash as it was sent`);
    built.push({ row: round, request, added });
  }
  const last = rounds.at(-1);
  const lastReply = last ? replyOf(last) : null;
  let next: AiWorkRequest | null = null;
  if (options.carryLast && last) next = after(request, last, rounds.length).request;

  const items: AiAskSentItem[] = [...first.items];
  for (const r of sent) if (r.roundNo > 0) items.push(...(results.get(r.id)?.items ?? []));
  return { preview, input, chatRow, turn, first, attempt, rounds: built, lastReply, results, next, items };
}

/** What a sending of a turn has cost so far: the sum of its ended rounds (a round without an end at its bound). */
export const attemptSpentMicro = (rounds: ReadonlyArray<Pick<ChatRoundRow, 'endedAt' | 'costMicroUsd' | 'boundMicroUsd'>>): number =>
  rounds.reduce((n, r) => n + (r.endedAt ? r.costMicroUsd ?? r.boundMicroUsd : r.boundMicroUsd), 0);

/** The rounds of a turn, for the person's views; ids and figures only. */
export async function turnRoundRows(exec: Exec, turnId: string): Promise<ChatRoundRow[]> {
  return exec.select().from(chatRound).where(eq(chatRound.chatTurnId, turnId)).orderBy(asc(chatRound.roundNo));
}

/** The count of read requests a sending's replies made before round `roundNo` (attachments are not requests). */
export const requestsBefore = (reads: ReadonlyArray<Pick<ChatReadRow, 'roundNo'>>, roundNo: number): number =>
  reads.filter(r => r.roundNo > 0 && r.roundNo < roundNo).length;

/** Locks a chat's row for the length of the caller's transaction (the job and the person's check take it in turn). */
export async function lockChat(tx: Exec, chatId: string): Promise<void> {
  await tx.execute(sql`SELECT 1 FROM chat WHERE source_id = ${chatId}::uuid FOR UPDATE`);
}
