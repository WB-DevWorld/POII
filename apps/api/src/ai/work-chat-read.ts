// ADR-0024 §5 and §7, "Work with a model": an earlier chat, read on request (`poii_read_chat`). Information policy.
// Reads only; the turn (work-reads.ts) records the read.
//
// - Only the person's own chats, never this one, only while the chat's scope allows earlier chats (`named` or `mine`;
//   `none` is the default), and never by search. A chat is served only while its kept flag (`source.ai_allowed`) is
//   true: a chat that holds a withheld answer counts as never-send as a whole outside itself (ADR-0020 §8), so no part
//   of it is served. A message of it that matches never-send material now refuses the read too.
// - What is sent: the turns from the one asked for, each block labelled by who wrote it ("The person wrote:", "An earlier
//   answer by <provider and model>. It is an answer, not a record:", "POII noted:"), as a reader sees it (the chat's
//   headers and quote markers are never part of it). Only turns that never change again are read: answered (by a model
//   or by POII alone) or stopped at a limit. A turn that failed, or is still to be sent, is left out.
// - Each block keeps its characters in the chat's text, so a quote from it maps back to the place and is labelled by the
//   block it lies in (work-answer-check.ts): `earlier_message`, `earlier_answer`; POII's own blocks are never citable.
// - Rebuilt the same, byte for byte, from the chat, the first and last turn sent and the read's id: a chat's text only
//   grows at the end and the turns read never change, so "What was sent" and every later request of the reading chat
//   send exactly what was read (proven by the sha256 kept with the read).
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { actor, chat, chatTurn, source, sourceRevision, type ChatTurnRow } from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import { readingLayout } from '../domain/reading-layout.js';
import { unquote } from '../modules/chats/chat-text.js';
import { spanReaderText } from '../modules/chats/retrieval.js';
import type { AiAskSentItem } from '../ports/ai-execution.js';
import { CHAT_READ_TURN_STATES, chatsWithNeverSendTitle, messageNeverSend } from './disclosure-chat.js';
import {
  chatReadLine, chatTurnHeading, EARLIER_STOPPED, earlierAnswerHeading, PERSON_WROTE, POII_NOTED, readMarkerHex, wrapRead,
} from './work-prompt.js';

/** The states of a turn whose blocks a read of its chat sends: none of them changes again. */
export const READ_CHAT_STATES = CHAT_READ_TURN_STATES;

const PROVIDER_WORDS: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI' };

/** One turn of an earlier chat that can be read. */
export type ReadableTurn = Pick<ChatTurnRow,
  'turnNo' | 'state' | 'messageRevisionId' | 'messageStartChar' | 'messageEndChar' | 'answerRevisionId' | 'answerStartChar' | 'answerEndChar'
  | 'poiiStartChar' | 'poiiEndChar'> & {
  /** "<provider> <model>" of the AI actor that answered; null for POII's own answer or a turn that stopped. */
  answeredBy: string | null;
};

export interface EarlierChat {
  chatId: string;
  workspaceId: string;
  createdByActorId: string;
  /** The kept flag: false while the chat is never send to AI, by the person's flag or a withheld answer. */
  aiAllowed: boolean;
  origin: Record<string, unknown>;
  /** The turns that can be read, by number. */
  turns: ReadableTurn[];
}

/** An earlier chat of this workspace with the turns that can be read; null when it is gone or is not a chat. */
export async function earlierChat(exec: Exec, workspaceId: string, chatId: string): Promise<EarlierChat | null> {
  const row = (await exec.select({ createdBy: chat.createdByActorId, aiAllowed: source.aiAllowed, origin: source.origin }).from(chat)
    .innerJoin(source, and(eq(source.id, chat.sourceId), eq(source.kind, 'chat'), eq(source.workspaceId, chat.workspaceId)))
    .where(and(eq(chat.sourceId, chatId), eq(chat.workspaceId, workspaceId))))[0];
  if (!row) return null;
  const turns = await exec.select().from(chatTurn)
    .where(and(eq(chatTurn.chatId, chatId), inArray(chatTurn.state, [...READ_CHAT_STATES]))).orderBy(asc(chatTurn.turnNo));
  const actorIds = [...new Set(turns.filter(t => t.state === 'answered' && t.answeredByActorId).map(t => t.answeredByActorId!))];
  const actors = actorIds.length
    ? await exec.select({ id: actor.id, kind: actor.kind, details: actor.details }).from(actor).where(inArray(actor.id, actorIds))
    : [];
  const byOf = (id: string | null): string | null => {
    const a = actors.find(x => x.id === id);
    const d = (a?.details ?? {}) as { aiProvider?: unknown; aiModel?: unknown };
    if (a?.kind !== 'ai_assistant' || typeof d.aiProvider !== 'string' || typeof d.aiModel !== 'string') return null;
    return `${PROVIDER_WORDS[d.aiProvider] ?? d.aiProvider} ${d.aiModel}`;
  };
  return {
    chatId, workspaceId, createdByActorId: row.createdBy, aiAllowed: row.aiAllowed, origin: (row.origin ?? {}) as Record<string, unknown>,
    turns: turns.map(t => ({
      turnNo: t.turnNo, state: t.state, messageRevisionId: t.messageRevisionId, messageStartChar: t.messageStartChar, messageEndChar: t.messageEndChar,
      answerRevisionId: t.answerRevisionId, answerStartChar: t.answerStartChar, answerEndChar: t.answerEndChar, poiiStartChar: t.poiiStartChar,
      poiiEndChar: t.poiiEndChar, answeredBy: t.state === 'answered' ? byOf(t.answeredByActorId) ?? 'a model' : null,
    })),
  };
}

/** The revision that holds every block up to and including this turn's last one: the chat's text only grows at the end. */
const revisionOf = (t: ReadableTurn): string => t.answerRevisionId ?? t.messageRevisionId;

/** The text of a revision of the chat; null when it is gone. */
export async function revisionText(exec: Exec, chatId: string, revisionId: string): Promise<string | null> {
  const row = (await exec.select({ text: sourceRevision.contentText }).from(sourceRevision)
    .where(and(eq(sourceRevision.id, revisionId), eq(sourceRevision.sourceId, chatId))))[0];
  return row?.text ?? null;
}

/** The person's words of each turn: the never-send check of a read (ADR-0020 §8's message check). */
export const messagesOf = (text: string, turns: ReadableTurn[]): string[] => turns.map(t => unquote(text.slice(t.messageStartChar, t.messageEndChar)));

/** True when a message of these turns holds a paragraph of never-send material now. */
export async function anyMessageNeverSend(exec: Exec, chat: EarlierChat, text: string, turns: ReadableTurn[]): Promise<boolean> {
  for (const words of messagesOf(text, turns)) if (await messageNeverSend(exec, chat.workspaceId, words, chat.chatId)) return true;
  return false;
}

/**
 * The read of `turns` of an earlier chat, as sent: POII's line, then each turn's blocks labelled by who wrote them,
 * between the read's markers; and the item an answer may cite, with each block's characters and label. `nextTurn` is the
 * first turn that can be read after the last one sent, when the read was cut short (null when it holds the rest).
 */
export function chatReadResult(input: {
  readId: string; readKey: string; chatKey: string; chatId: string; turns: ReadableTurn[]; nextTurn: number | null; revisionId: string;
  revisionText: string; origin: Record<string, unknown>;
}): { text: string; item: AiAskSentItem } {
  const { revisionText: text, turns } = input;
  const layout = readingLayout(text, input.origin);
  const head = `${chatReadLine({ chatKey: input.chatKey, fromTurn: turns[0]!.turnNo, toTurn: turns.at(-1)!.turnNo, nextTurn: input.nextTurn })}\n\n`;
  let out = head;
  const segments: Array<{ at: number; from: number; length: number }> = [];
  const blocks: NonNullable<AiAskSentItem['chat']>['blocks'] = [];
  const add = (heading: string, span: [number, number] | null, label: 'earlier_answer' | 'earlier_message' | null, fixed?: string) => {
    out += `${heading}\n`;
    if (span) {
      const reader = spanReaderText(text, input.origin, span[0], span[1], null, layout);
      for (const s of reader.segments) segments.push({ at: out.length - head.length + s.at, from: s.from, length: s.length });
      out += reader.text;
      blocks.push({ start: span[0], end: span[1], label });
    } else {
      out += fixed ?? '';
    }
  };
  for (const [i, t] of turns.entries()) {
    out += `${i ? '\n\n' : ''}${chatTurnHeading(t.turnNo)}\n\n`;
    add(PERSON_WROTE, [t.messageStartChar, t.messageEndChar], 'earlier_message');
    if (t.answerStartChar !== null && t.answerEndChar !== null) {
      out += '\n\n';
      add(earlierAnswerHeading(t.answeredBy ?? 'a model'), [t.answerStartChar, t.answerEndChar], 'earlier_answer');
    }
    if (t.poiiStartChar !== null && t.poiiEndChar !== null) {
      out += '\n\n';
      add(POII_NOTED, [t.poiiStartChar, t.poiiEndChar], null);
    } else if (t.state === 'stopped') {
      out += '\n\n';
      add(POII_NOTED, null, null, EARLIER_STOPPED);
    }
  }
  return {
    text: wrapRead(input.readKey, readMarkerHex(input.readId), out),
    item: {
      key: input.readKey, kind: 'passage', label: 'source', text: out, record: null,
      passage: {
        sourceId: input.chatId, revisionId: input.revisionId, startChar: blocks[0]!.start, endChar: blocks.at(-1)!.end, readerStart: head.length,
        segments, revisionText: text,
      },
      chat: { blocks },
    },
  };
}

/**
 * A read of an earlier chat rebuilt from what its row keeps (the chat, the first and last turn sent, whether it was cut
 * short, its key and id): null when the chat or a turn is gone, so the read no longer rebuilds. Reads only.
 */
export async function rebuildChatRead(exec: Exec, input: {
  workspaceId: string; readId: string; readKey: string; chatKey: string; targetChatId: string; fromTurnNo: number; toTurnNo: number; part: boolean;
}): Promise<{ text: string; item: AiAskSentItem } | null> {
  const earlier = await earlierChat(exec, input.workspaceId, input.targetChatId);
  if (!earlier) return null;
  const turns = earlier.turns.filter(t => t.turnNo >= input.fromTurnNo && t.turnNo <= input.toTurnNo);
  if (!turns.length || turns[0]!.turnNo !== input.fromTurnNo || turns.at(-1)!.turnNo !== input.toTurnNo) return null;
  const next = earlier.turns.find(t => t.turnNo > input.toTurnNo)?.turnNo ?? null;
  if (input.part && next === null) return null;
  const revisionId = revisionOf(turns.at(-1)!);
  const text = await revisionText(exec, input.targetChatId, revisionId);
  if (text === null) return null;
  return chatReadResult({
    readId: input.readId, readKey: input.readKey, chatKey: input.chatKey, chatId: input.targetChatId, turns, nextTurn: input.part ? next : null,
    revisionId, revisionText: text, origin: earlier.origin,
  });
}

/** The revision a read of these turns places its quotes in: the one that holds the last turn's last block. */
export const readRevisionOf = (turns: ReadableTurn[]): string => revisionOf(turns.at(-1)!);

/** The chats a list may show at the top of a scope that allows earlier chats: the person's own, allowed, not this one. */
export async function listableChats(exec: Exec, input: { workspaceId: string; selfChatId: string; personId: string; only: string[] | null }): Promise<Array<{
  id: string; title: string; createdAt: Date; turns: number;
}>> {
  if (input.only && !input.only.length) return [];
  const rows = (await exec.execute<{ id: string; title: string; created_at: Date | string; turns: number | null }>(sql`
    SELECT s.id, s.title, s.created_at,
      (SELECT max(t.turn_no) FROM chat_turn t WHERE t.chat_id = s.id AND t.state IN ('answered', 'answered_without_ai', 'stopped')) AS turns
    FROM chat c JOIN source s ON s.id = c.source_id AND s.kind = 'chat' AND s.workspace_id = c.workspace_id
    WHERE c.workspace_id = ${input.workspaceId}::uuid AND c.created_by_actor_id = ${input.personId}::uuid AND s.ai_allowed
      AND c.source_id <> ${input.selfChatId}::uuid
      ${input.only ? sql`AND c.source_id IN (${sql.join(input.only.map(id => sql`${id}::uuid`), sql`, `)})` : sql``}`)).rows;
  // ADR-0024 §5: a chat whose title holds never-send words (it is cut from the first message) is not listed.
  const titles = await chatsWithNeverSendTitle(exec, input.workspaceId, rows.map(r => r.id));
  return rows.filter(r => !titles.has(r.id)).map(r => ({ id: r.id, title: r.title, createdAt: new Date(r.created_at), turns: Number(r.turns ?? 0) }));
}
