// ADR-0020 §8, never-send in a chat (build step 4). Information policy: what a chat may send, and how never-send reaches
// a chat and its answers. Reads flags and keeps them; sends nothing, and changes no text.
//
// - The person's flag (`chat.ai_allowed_requested`) is the chat's own never-send setting. Every path that marks a chat
//   never send to AI writes it: the source page and a never-send project (sources.service). Inside the chat it alone
//   decides whether the chat may send with AI (ADR-0019 §8 read as the person's flag and the policies that write it).
// - An answer's flag (`chat_turn.answer_ai_allowed`) is false while anything its request held, its history included, is
//   never send to AI: an item (a record by its own flag and the sources it quotes, a passage by its source's flag), one of
//   the person's messages (its paragraphs' normalised SHA-256 against the passages of never-send sources), or an earlier
//   answer the request carried that is withheld itself. "Never-send is inherited by everything derived from a source" is
//   read strictly: an answer is derived from every item in its request, not only from what it cited.
// - The kept flag: a chat's `source.ai_allowed` is the person's flag AND every answer's flag (default, owner to confirm:
//   a chat holding a withheld answer counts as never-send as a whole outside it). So every place that already reads
//   `source.ai_allowed` (search in AI context, the connector, finding decisions, context packs, organising, share links,
//   offline copies, and every record that quotes the chat) leaves such a chat out with no change of its own. A withheld
//   answer alone does not stop the chat and does not end its consent (ADR-0018 §5 expects the chat to go on).
// - keepChatFlags recomputes them for given chats; records.repository.ts keepNeverSendFlags calls it whenever a source's
//   or a record's flag changes, both ways, as it keeps `record.ai_allowed`. Like a record, an answer is never brought
//   back to allowed by something that is gone: material whose record or source was deleted can no longer prove it was
//   allowed.
// - ADR-0024 §5, "Work with a model": what a turn's request held is also what it read, so a turn's material is the items
//   of its searches, the files it listed (their names were sent) and the files it read or had attached (`chat_read`), of
//   the attempt that ended the turn. A turn that stopped at a limit has no answer, but its message and its reads are in
//   the history of every later turn, so they count for the answers after it, as an answered turn's do.
// - ADR-0024 §7: an earlier chat a turn read, or whose title a list sent, counts by its kept flag: when it comes to hold
//   a withheld answer, or is marked never send to AI, the answers that read it are withheld too, and so on down a chain
//   of chats (chatsTouchedBy finds the readers of a chat; records.repository.ts keepNeverSendFlags goes on from every
//   chat whose answers changed). A read also sent the person's messages of the turns it served, a turn without an answer
//   included (one that stopped at a limit after the chat's last answer changes no flag of that chat): a read counts as
//   never send to AI while one of those messages matches never-send material (chatReadsWithNeverSendMessage). A chat's
//   title is cut from its first message, so a list that named it counts as never send to AI while that message matches
//   never-send material, whatever became of its turn (chatsWithNeverSendTitle); such a chat is not listed either.
// - The message check (default, owner to confirm) is best-effort: it catches a pasted paragraph or message, not a
//   sentence copied out of one. Paragraphs shorter than MIN_COMPARED_PASSAGE_CHARS are not compared (as recognition
//   level 4), so "Yes, go ahead." is never refused for matching a short line of a never-send source.
import type { ChatLeftOut } from '@poii/contracts';
import { sql } from 'drizzle-orm';
import { chunk, sha256Hex } from '../common/util.js';
import type { AiPreviewLeftOut } from '../db/schema/ai.js';
import type { Exec } from '../db/types.js';
import { normaliseText } from '../domain/normalise.js';
import { cutPassages, MIN_COMPARED_PASSAGE_CHARS } from '../domain/passages.js';
import { unquote } from '../modules/chats/chat-text.js';
import { aiNotAllowed } from './disclosure.js';
import { forgetResultsOfSource } from './result-cache.js';

/** ADR-0020 §8: a new message that matches a passage of a never-send source is refused (409 ai_not_allowed). */
export const MESSAGE_NEVER_SEND = 'Your message contains a passage from a source marked never send to AI. Nothing was sent.';
/** ADR-0020 §8: what the chat says once something it used is never send to AI now. */
export const LEFT_OUT_NOTE = 'A source this chat used is now marked never send to AI. POII no longer sends it or the answers that used it.';
/** ADR-0020 §1: why a chat the person marked never send to AI cannot send. */
export const CHAT_NEVER_SEND_NOTE = 'This chat is marked never send to AI, so it sends nothing more to an AI provider. It stays readable, and '
  + 'Find without AI still answers. Allowing it again lets you send after a new approval.';
/** ADR-0020 §8: under a withheld answer, which people still read. */
export const WITHHELD_ANSWER_NOTE = 'Withheld from AI: something this answer\'s request held is now marked never send to AI. POII no longer '
  + 'sends this answer, and the chat counts as never send to AI outside it. People can still read it here.';

const ANSWERED = new Set(['answered', 'answered_without_ai']);
const isAnswered = (state: string) => ANSWERED.has(state);
/** ADR-0024 §4: the turns a later request carries: answered by a provider, or (second mode) stopped at a limit. */
const inHistory = (state: string) => state === 'answered' || state === 'stopped';
/** Bound parameters per IN list. */
const IN_LIST = 1000;

// ----- the message check ------------------------------------------------------------------------------------

/**
 * The hashes one message is compared by: the normalised SHA-256 of the whole message and of each of its paragraphs (and
 * other blocks), taken as passages.ts takes a passage's, so a paragraph pasted from a never-send source hashes like that
 * source's passage. Parts shorter than MIN_COMPARED_PASSAGE_CHARS are left out. Pure.
 */
export function messageHashes(message: string): string[] {
  const out = new Set<string>();
  const whole = normaliseText(message);
  if (whole.length >= MIN_COMPARED_PASSAGE_CHARS) out.add(sha256Hex(whole));
  for (const p of cutPassages(message)) if (p.text.trim().length >= MIN_COMPARED_PASSAGE_CHARS) out.add(p.normalisedSha256);
  return [...out];
}

/**
 * Of `hashes`, those of a passage that is never send to AI now: a passage of a never-send source; of a chat the person
 * marked never send to AI (other than `selfChatId`); or inside a withheld answer of any chat (the answer's block or
 * POII's), since that answer is derived from never-send material. A chat's own messages and allowed answers are not
 * never-send passages, so repeating an earlier question in the same chat is never refused.
 */
export async function neverSendHashes(exec: Exec, workspaceId: string, hashes: string[], selfChatId: string | null): Promise<Set<string>> {
  const found = new Set<string>();
  const unique = [...new Set(hashes)];
  for (const part of chunk(unique, IN_LIST)) {
    const rows = await exec.execute<{ h: string }>(sql`
      SELECT DISTINCT p.normalised_sha256 AS h
      FROM source_passage p JOIN source s ON s.id = p.source_id
      WHERE p.workspace_id = ${workspaceId} AND s.workspace_id = ${workspaceId}
        AND p.normalised_sha256 IN (${sql.join(part.map(h => sql`${h}`), sql`, `)})
        AND (
          (s.kind <> 'chat' AND NOT s.ai_allowed)
          OR (s.kind = 'chat' AND (${selfChatId}::uuid IS NULL OR s.id <> ${selfChatId}::uuid)
            AND EXISTS (SELECT 1 FROM chat c WHERE c.source_id = s.id AND NOT c.ai_allowed_requested))
          OR (s.kind = 'chat' AND EXISTS (SELECT 1 FROM chat_turn t WHERE t.chat_id = s.id AND NOT t.answer_ai_allowed AND (
            (t.answer_start_char IS NOT NULL AND p.start_char >= t.answer_start_char AND p.end_char <= t.answer_end_char)
            OR (t.poii_start_char IS NOT NULL AND p.start_char >= t.poii_start_char AND p.end_char <= t.poii_end_char))))
        )`);
    for (const r of rows.rows) found.add(r.h);
  }
  return found;
}

/** ADR-0024 §7: the turns of an earlier chat a read sends: those that never change again. */
export const CHAT_READ_TURN_STATES = ['answered', 'answered_without_ai', 'stopped'] as const;

/**
 * ADR-0024 §5 and §7: of the earlier-chat reads given, those that sent a message of the person's that matches never-send
 * material now (each read's turns from `fromTurnNo` to `toTurnNo` that a read sends). The earlier chat's own messages and
 * allowed answers are not never-send passages of it, as in the message check. Reads only.
 */
export async function chatReadsWithNeverSendMessage(
  exec: Exec, workspaceId: string, reads: Array<{ id: string; targetChatId: string; fromTurnNo: number; toTurnNo: number }>,
): Promise<Set<string>> {
  const out = new Set<string>();
  const byChat = new Map<string, typeof reads>();
  for (const r of reads) byChat.set(r.targetChatId, [...(byChat.get(r.targetChatId) ?? []), r]);
  for (const [targetChatId, own] of byChat) {
    const turns = (await exec.execute<{ turn_no: number; message_start_char: number; message_end_char: number }>(sql`
      SELECT turn_no, message_start_char, message_end_char FROM chat_turn
      WHERE chat_id = ${targetChatId}::uuid AND workspace_id = ${workspaceId}::uuid
        AND state IN (${sql.join(CHAT_READ_TURN_STATES.map(st => sql`${st}`), sql`, `)})
        AND turn_no BETWEEN ${Math.min(...own.map(r => r.fromTurnNo))} AND ${Math.max(...own.map(r => r.toTurnNo))}`)).rows;
    if (!turns.length) continue;
    // Every revision of a chat starts with the one before, so the newest holds every message at its place.
    const text = (await exec.execute<{ content_text: string }>(sql`
      SELECT content_text FROM source_revision WHERE source_id = ${targetChatId}::uuid ORDER BY revision_no DESC LIMIT 1`)).rows[0]?.content_text ?? '';
    const hashesOf = new Map(turns.map(t => [Number(t.turn_no),
      messageHashes(unquote(text.slice(Number(t.message_start_char), Number(t.message_end_char))))]));
    const matched = await neverSendHashes(exec, workspaceId, [...hashesOf.values()].flat(), targetChatId);
    if (!matched.size) continue;
    for (const r of own) {
      if ([...hashesOf].some(([turnNo, hashes]) => turnNo >= r.fromTurnNo && turnNo <= r.toTurnNo && hashes.some(h => matched.has(h)))) out.add(r.id);
    }
  }
  return out;
}

/**
 * ADR-0024 §5: of `chatIds`, the chats whose title is never send to AI now. A chat's title is cut from its first message
 * (chats/chat-text.ts chatTitleFrom), so it counts as never-send while that message matches never-send material, the
 * chat's own passages included (a chat marked never send to AI, or one whose withheld answer holds the words), whatever
 * the state of its turn: a turn without an answer changes no flag of its chat. Reads only.
 */
export async function chatsWithNeverSendTitle(exec: Exec, workspaceId: string, chatIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const part of chunk([...new Set(chatIds)], IN_LIST)) {
    const rows = (await exec.execute<{ chat_id: string; content_text: string; message_start_char: number; message_end_char: number }>(sql`
      SELECT t.chat_id, r.content_text, t.message_start_char, t.message_end_char
      FROM chat_turn t JOIN source_revision r ON r.id = t.message_revision_id
      WHERE t.workspace_id = ${workspaceId}::uuid AND t.turn_no = 1
        AND t.chat_id IN (${sql.join(part.map(id => sql`${id}::uuid`), sql`, `)})`)).rows;
    const hashesOf = new Map(rows.map(r => [r.chat_id,
      messageHashes(unquote(r.content_text.slice(Number(r.message_start_char), Number(r.message_end_char))))]));
    const matched = await neverSendHashes(exec, workspaceId, [...hashesOf.values()].flat(), null);
    for (const [chatId, hashes] of hashesOf) if (hashes.some(h => matched.has(h))) out.add(chatId);
  }
  return out;
}

/** True when the message holds a paragraph (or is a whole passage) of never-send material now. */
export async function messageNeverSend(exec: Exec, workspaceId: string, message: string, selfChatId: string | null): Promise<boolean> {
  const hashes = messageHashes(message);
  if (!hashes.length) return false;
  return (await neverSendHashes(exec, workspaceId, hashes, selfChatId)).size > 0;
}

/** ADR-0020 §8: a new message that matches is refused, before anything is saved or sent. */
export async function assertMessageMaySend(exec: Exec, workspaceId: string, message: string, selfChatId: string | null): Promise<void> {
  if (await messageNeverSend(exec, workspaceId, message, selfChatId)) throw aiNotAllowed(MESSAGE_NEVER_SEND, { check: 'message' });
}

/**
 * ADR-0020 §1 and §8: inside the chat, the person's own flag decides whether it may send with AI, not the kept one: a
 * withheld answer does not stop a chat. A never-send project writes the person's flag when the chat is filed in it.
 */
export function assertChatMaySend(chat: { sourceId: string; aiAllowedRequested: boolean }): void {
  if (!chat.aiAllowedRequested) {
    throw aiNotAllowed('This chat is marked never send to AI; it sends nothing more to an AI provider. Find without AI still answers, '
      + 'and allowing the chat again lets you send after a new approval', { sourceId: chat.sourceId, chat: 'never_send' });
  }
}

// ----- answer flags --------------------------------------------------------------------------------------------

export interface ChatStateTurn {
  id: string;
  turnNo: number;
  state: string;
  previewId: string | null;
  answerAiAllowed: boolean;
  /** The person's message of this turn matches never-send material now (answered and stopped turns only; false otherwise). */
  messageNeverSend: boolean;
}

export interface ChatStateMaterial {
  previewId: string;
  itemKey: string;
  /** The item's flag now: a record's (with the sources it quotes), a passage's source's; null once it is gone. */
  allowed: boolean | null;
}

export interface ChatState {
  turns: ChatStateTurn[];
  /** The preview of each turn answered by a provider: the first turn its request sent and what it left out. */
  previews: Map<string, { historyFrom: number; leftOut: AiPreviewLeftOut[] }>;
  material: ChatStateMaterial[];
}

const byTurnNo = (a: { turnNo: number }, b: { turnNo: number }) => a.turnNo - b.turnNo;

/**
 * ADR-0020 §8: each turn's answer flag, from what its request held. Pure.
 * - A turn without an answer keeps true: there is no answer to withhold (its message is checked again when it is sent).
 * - An answer without AI (POII's own) drew on the items it found and on the person's message (its search words).
 * - An answer from a provider drew on its request (ADR-0020 §3): its own items and message, and the history from its
 *   preview's `history_from` on (earlier turns answered by a provider; a turn without an answer, or answered by POII
 *   alone, is never in the history): their items, messages and answers, less what that preview already left out. A
 *   preview that is not held (restored from a backup) counts the whole history, which can only withhold more.
 * - Never back to allowed through something that is gone: an answer that is withheld stays so while any item its
 *   request held is gone (its record or source deleted), as a record does with evidence of a deleted source.
 */
export function answerFlags(state: ChatState): Map<string, boolean> {
  const turns = [...state.turns].sort(byTurnNo);
  const material = new Map<string, ChatStateMaterial[]>();
  for (const m of state.material) material.set(m.previewId, [...(material.get(m.previewId) ?? []), m]);
  const flags = new Map<string, boolean>();
  for (const t of turns) {
    if (!isAnswered(t.state)) {
      flags.set(t.id, true);
      continue;
    }
    let bad = t.messageNeverSend;
    let gone = false;
    const take = (items: ChatStateMaterial[] | undefined, except: ReadonlySet<string> = new Set()) => {
      for (const m of items ?? []) {
        if (except.has(m.itemKey)) continue;
        if (m.allowed === false) bad = true;
        if (m.allowed === null) gone = true;
      }
    };
    if (t.state === 'answered_without_ai') {
      take(material.get(t.id));
    } else {
      take(t.previewId ? material.get(t.previewId) : undefined);
      const preview = t.previewId ? state.previews.get(t.previewId) : undefined;
      const from = preview?.historyFrom ?? 1;
      const leftOut = new Map((preview?.leftOut ?? []).map(l => [l.turnNo, l]));
      for (const u of turns) {
        if (u.turnNo >= t.turnNo) break;
        if (u.turnNo < from || !inHistory(u.state)) continue;
        const l = leftOut.get(u.turnNo);
        take(u.previewId ? material.get(u.previewId) : undefined, new Set(l?.itemKeys ?? []));
        if (!l?.message && u.messageNeverSend) bad = true;
        if (!l?.answer && flags.get(u.id) === false) bad = true;
      }
    }
    flags.set(t.id, !bad && (t.answerAiAllowed || !gone));
  }
  return flags;
}

/**
 * ADR-0020 §3 and §8: what the next turn's request no longer sends, by earlier turn: the items never send to AI now (or
 * gone), a withheld answer, a message that matches never-send material. The history is the turns answered by a provider
 * (trimming at the length limit is the request's own, step 5). Pure; reads the answer flags as kept.
 */
export function leftOutNow(state: ChatState): ChatLeftOut[] {
  const out: ChatLeftOut[] = [];
  const keyNo = (key: string) => Number(key.slice(1));
  for (const u of [...state.turns].sort(byTurnNo)) {
    if (!inHistory(u.state)) continue;
    const itemKeys = state.material.filter(m => m.previewId === u.previewId && m.allowed !== true).map(m => m.itemKey)
      .sort((a, b) => keyNo(a) - keyNo(b) || a.localeCompare(b));
    const answer = !u.answerAiAllowed;
    const message = u.messageNeverSend;
    if (itemKeys.length || answer || message) out.push({ turnNo: u.turnNo, itemKeys, answer, message });
  }
  return out;
}

// ----- reading a chat's state ------------------------------------------------------------------------------------

/** The turns, previews and material of one chat, with every flag read now. Reads only. */
export async function chatState(exec: Exec, chatId: string, workspaceId: string): Promise<ChatState> {
  const turnRows = (await exec.execute<{
    id: string; turn_no: number; state: string; preview_id: string | null; answer_ai_allowed: boolean; message_start_char: number; message_end_char: number;
  }>(sql`
    SELECT id, turn_no, state, preview_id, answer_ai_allowed, message_start_char, message_end_char
    FROM chat_turn WHERE chat_id = ${chatId} ORDER BY turn_no`)).rows;
  const answered = turnRows.filter(t => isAnswered(t.state) || t.state === 'stopped');
  const messageNeverSendOf = new Map<string, boolean>();
  if (answered.length) {
    const text = (await exec.execute<{ content_text: string }>(sql`
      SELECT content_text FROM source_revision WHERE source_id = ${chatId} ORDER BY revision_no DESC LIMIT 1`)).rows[0]?.content_text ?? '';
    const hashesOf = new Map(answered.map(t => [t.id, messageHashes(unquote(text.slice(Number(t.message_start_char), Number(t.message_end_char))))]));
    const matched = await neverSendHashes(exec, workspaceId, [...hashesOf.values()].flat(), chatId);
    for (const [id, hashes] of hashesOf) messageNeverSendOf.set(id, hashes.some(h => matched.has(h)));
  }
  const turnIds = turnRows.map(t => t.id);
  const previews = new Map<string, { historyFrom: number; leftOut: AiPreviewLeftOut[] }>();
  if (turnRows.some(t => inHistory(t.state))) {
    const rows = (await exec.execute<{ id: string; history_from: number | null; left_out: AiPreviewLeftOut[] | null }>(sql`
      SELECT id, history_from, left_out FROM ai_preview WHERE chat_turn_id IN (${sql.join(turnIds.map(id => sql`${id}::uuid`), sql`, `)})`)).rows;
    for (const r of rows) previews.set(r.id, { historyFrom: Number(r.history_from ?? 1), leftOut: Array.isArray(r.left_out) ? r.left_out : [] });
  }
  // A work turn's reads belong to the attempt that ended it (ADR-0024 §2): its attachments, and the rounds from its own.
  const ofAttempt = sql`(cr.round_no >= coalesce((p.task_input->>'firstRoundNo')::int, 1)
    OR (cr.round_no = 0 AND cr.id::text IN (SELECT jsonb_array_elements_text(coalesce(p.task_input->'attachmentReadIds', '[]'::jsonb)))))`;
  const material = answered.length
    ? (await exec.execute<{ preview_id: string; item_key: string; allowed: boolean | null; listed_chat: string | null }>(sql`
      SELECT coalesce(p.id, m.preview_id) AS preview_id, m.item_key,
        CASE WHEN m.item_kind = 'listed' AND s.kind = 'chat' THEN s.id END AS listed_chat,
        CASE WHEN m.item_kind = 'record' THEN
          CASE WHEN r.id IS NULL THEN NULL ELSE (r.ai_allowed AND NOT EXISTS (
            SELECT 1 FROM record_evidence e JOIN source es ON es.id = e.source_id WHERE e.record_id = r.id AND NOT es.ai_allowed)) END
        ELSE CASE WHEN s.id IS NULL THEN NULL ELSE s.ai_allowed END END AS allowed
      FROM chat_material m
      JOIN chat_turn t ON t.id = m.chat_turn_id
      LEFT JOIN chat_read cr ON cr.id = m.chat_read_id
      LEFT JOIN ai_preview p ON cr.id IS NOT NULL AND p.id = t.preview_id
      LEFT JOIN record r ON r.id = m.record_id AND r.workspace_id = ${workspaceId}
      LEFT JOIN source s ON s.id = m.source_id AND s.workspace_id = ${workspaceId}
      WHERE t.chat_id = ${chatId} AND (m.chat_read_id IS NULL OR (p.id IS NOT NULL AND ${ofAttempt}))
      UNION ALL
      SELECT p.id, cr.read_key, NULL::uuid, CASE WHEN s.id IS NULL THEN NULL ELSE s.ai_allowed END
      FROM chat_read cr
      JOIN chat_turn t ON t.id = cr.chat_turn_id
      JOIN ai_preview p ON p.id = t.preview_id
      LEFT JOIN source s ON s.id = cr.source_id AND s.workspace_id = ${workspaceId}
      WHERE t.chat_id = ${chatId} AND cr.kind IN ('attachment', 'read_file') AND cr.outcome IN ('whole', 'part') AND ${ofAttempt}`))
      .rows
    : [];
  // ADR-0024 §5: a chat a list named, by its kept flag and its title.
  const titles = await chatsWithNeverSendTitle(exec, workspaceId, material.flatMap(m => (m.listed_chat && m.allowed === true ? [m.listed_chat] : [])));
  const materialNow = material.map(m => ({
    previewId: m.preview_id, itemKey: m.item_key, allowed: m.listed_chat && titles.has(m.listed_chat) ? false : m.allowed,
  }));
  // ADR-0024 §7: an earlier chat read, by the chat's kept flag and the person's messages the read sent.
  const chatReads = answered.length
    ? (await exec.execute<{ id: string; preview_id: string; read_key: string; target_chat_id: string; from_turn_no: number; to_turn_no: number; kept: boolean | null }>(sql`
      SELECT cr.id, p.id AS preview_id, cr.read_key, cr.target_chat_id, cr.from_turn_no, cr.to_turn_no,
        CASE WHEN s.id IS NULL THEN NULL ELSE s.ai_allowed END AS kept
      FROM chat_read cr
      JOIN chat_turn t ON t.id = cr.chat_turn_id
      JOIN ai_preview p ON p.id = t.preview_id
      LEFT JOIN source s ON s.id = cr.target_chat_id AND s.kind = 'chat' AND s.workspace_id = ${workspaceId}
      WHERE t.chat_id = ${chatId} AND cr.kind = 'read_chat' AND cr.outcome IN ('whole', 'part') AND ${ofAttempt}`)).rows
    : [];
  const withNeverSend = await chatReadsWithNeverSendMessage(exec, workspaceId, chatReads.filter(r => r.kept === true).map(r => ({
    id: r.id, targetChatId: r.target_chat_id, fromTurnNo: Number(r.from_turn_no), toTurnNo: Number(r.to_turn_no),
  })));
  for (const r of chatReads) {
    materialNow.push({ previewId: r.preview_id, itemKey: r.read_key, allowed: r.kept === true ? !withNeverSend.has(r.id) : r.kept });
  }
  return {
    turns: turnRows.map(t => ({
      id: t.id, turnNo: Number(t.turn_no), state: t.state, previewId: t.preview_id, answerAiAllowed: t.answer_ai_allowed,
      messageNeverSend: messageNeverSendOf.get(t.id) ?? false,
    })),
    previews,
    material: materialNow,
  };
}

// ----- keeping the flags ------------------------------------------------------------------------------------------

export interface KeptChats {
  /** Chats whose kept flag (`source.ai_allowed`) changed: the records that quote them are recomputed next. */
  keptChanged: string[];
  /** Chats with an answer whose flag changed: their passages became, or stopped being, never-send passages. */
  answersChanged: string[];
}

/**
 * Recomputes the answer flags and the kept flag of each chat, in the caller's transaction. The chat row is locked first,
 * as every write to a chat does, so this never waits on a turn being answered in the other order. When a chat's kept flag
 * goes to never-send, every stored AI result made from its text goes too (ADR-0018 §6). Consents are not touched: only
 * the person's flag, or a policy writing it, ends them (sources.service).
 */
export async function keepChatFlags(exec: Exec, chatIds: string[]): Promise<KeptChats> {
  const out: KeptChats = { keptChanged: [], answersChanged: [] };
  for (const chatId of [...new Set(chatIds)].sort()) {
    const row = (await exec.execute<{ workspace_id: string; requested: boolean; kept: boolean }>(sql`
      SELECT c.workspace_id, c.ai_allowed_requested AS requested, s.ai_allowed AS kept
      FROM chat c JOIN source s ON s.id = c.source_id AND s.kind = 'chat' AND s.workspace_id = c.workspace_id
      WHERE c.source_id = ${chatId} FOR UPDATE OF c`)).rows[0];
    if (!row) continue;
    const state = await chatState(exec, chatId, row.workspace_id);
    const flags = answerFlags(state);
    const changed = state.turns.filter(t => flags.get(t.id) !== t.answerAiAllowed);
    for (const value of [true, false]) {
      const ids = changed.filter(t => flags.get(t.id) === value).map(t => t.id);
      if (ids.length) {
        await exec.execute(sql`UPDATE chat_turn SET answer_ai_allowed = ${value}
          WHERE id IN (${sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)})`);
      }
    }
    const kept = row.requested && state.turns.every(t => !isAnswered(t.state) || flags.get(t.id) === true);
    if (kept !== row.kept) {
      await exec.execute(sql`UPDATE source SET ai_allowed = ${kept} WHERE id = ${chatId}`);
      if (!kept) await forgetResultsOfSource(exec, row.workspace_id, chatId);
      out.keptChanged.push(chatId);
    }
    if (changed.some(t => isAnswered(t.state))) out.answersChanged.push(chatId);
  }
  return out;
}

/**
 * The chats a change can reach: those whose material names one of the records or sources, and those with an answered
 * turn whose message matches a passage of one of the sources (either way: the source may have become never-send or
 * allowed again), and (ADR-0024 §5 and §7) the chats that read a chat whose message matches (a read sent its messages, a
 * stopped turn's included) or listed a chat whose first message matches (its title is cut from it). Reads only. The message part reads the newest text of the workspace's answered chats: a
 * source's flag changes seldom, and no index of message paragraphs is stored (it would be a schema change).
 */
export async function chatsTouchedBy(exec: Exec, changed: { recordIds: string[]; sourceIds: string[] }): Promise<string[]> {
  const out = new Set<string>();
  const recordIds = [...new Set(changed.recordIds)];
  const sourceIds = [...new Set(changed.sourceIds)];
  const ids = (list: string[]) => sql.join(list.map(id => sql`${id}::uuid`), sql`, `);
  for (const part of chunk(recordIds, IN_LIST)) {
    const rows = await exec.execute<{ chat_id: string }>(sql`
      SELECT DISTINCT t.chat_id FROM chat_material m JOIN chat_turn t ON t.id = m.chat_turn_id WHERE m.record_id IN (${ids(part)})`);
    for (const r of rows.rows) out.add(r.chat_id);
  }
  for (const part of chunk(sourceIds, IN_LIST)) {
    const rows = await exec.execute<{ chat_id: string }>(sql`
      SELECT DISTINCT t.chat_id FROM chat_material m JOIN chat_turn t ON t.id = m.chat_turn_id WHERE m.source_id IN (${ids(part)})`);
    for (const r of rows.rows) out.add(r.chat_id);
    // ADR-0024 §5 and §7: a file a turn read or had attached, and an earlier chat a turn read.
    const read = await exec.execute<{ chat_id: string }>(sql`
      SELECT DISTINCT chat_id FROM chat_read
      WHERE (source_id IN (${ids(part)}) OR target_chat_id IN (${ids(part)})) AND outcome IN ('whole', 'part')`);
    for (const r of read.rows) out.add(r.chat_id);
  }
  if (!sourceIds.length) return [...out];

  const hashesBy = new Map<string, Set<string>>();
  for (const part of chunk(sourceIds, IN_LIST)) {
    const rows = await exec.execute<{ workspace_id: string; h: string }>(sql`
      SELECT DISTINCT workspace_id, normalised_sha256 AS h FROM source_passage WHERE source_id IN (${ids(part)})`);
    for (const r of rows.rows) hashesBy.set(r.workspace_id, (hashesBy.get(r.workspace_id) ?? new Set()).add(r.h));
  }
  for (const [workspaceId, hashes] of hashesBy) {
    const turns = (await exec.execute<{ chat_id: string; turn_no: number; state: string; message_start_char: number; message_end_char: number }>(sql`
      SELECT chat_id, turn_no, state, message_start_char, message_end_char FROM chat_turn
      WHERE workspace_id = ${workspaceId} AND (state IN ('answered', 'answered_without_ai', 'stopped') OR turn_no = 1)`)).rows;
    // A chat another chat read or listed is checked even when it is touched already: those chats are touched through it.
    const read = new Set((await exec.execute<{ target_chat_id: string }>(sql`
      SELECT DISTINCT target_chat_id FROM chat_read
      WHERE workspace_id = ${workspaceId} AND kind = 'read_chat' AND outcome IN ('whole', 'part')`)).rows.map(r => r.target_chat_id));
    const listed = new Set((await exec.execute<{ source_id: string }>(sql`
      SELECT DISTINCT m.source_id FROM chat_material m JOIN chat_turn t ON t.id = m.chat_turn_id JOIN source s ON s.id = m.source_id
      WHERE t.workspace_id = ${workspaceId} AND m.item_kind = 'listed' AND s.kind = 'chat'`)).rows.map(r => r.source_id));
    const spansOf = new Map<string, Array<[number, number]>>();
    const firstOf = new Map<string, [number, number]>();
    for (const t of turns) {
      const span: [number, number] = [Number(t.message_start_char), Number(t.message_end_char)];
      if (Number(t.turn_no) === 1 && listed.has(t.chat_id)) firstOf.set(t.chat_id, span);
      if (!['answered', 'answered_without_ai', 'stopped'].includes(t.state) || (out.has(t.chat_id) && !read.has(t.chat_id))) continue;
      spansOf.set(t.chat_id, [...(spansOf.get(t.chat_id) ?? []), span]);
    }
    const hits: string[] = [];
    const titleHits: string[] = [];
    const matches = (text: string, [start, end]: [number, number]) => messageHashes(unquote(text.slice(start, end))).some(h => hashes.has(h));
    for (const part of chunk([...new Set([...spansOf.keys(), ...firstOf.keys()])], IN_LIST)) {
      const texts = await exec.execute<{ source_id: string; content_text: string }>(sql`
        SELECT DISTINCT ON (source_id) source_id, content_text FROM source_revision
        WHERE source_id IN (${ids(part)}) ORDER BY source_id, revision_no DESC`);
      for (const { source_id: chatId, content_text: text } of texts.rows) {
        if ((spansOf.get(chatId) ?? []).some(span => matches(text, span))) hits.push(chatId);
        const first = firstOf.get(chatId);
        if (first && matches(text, first)) titleHits.push(chatId);
      }
    }
    for (const chatId of hits) out.add(chatId);
    for (const part of chunk(titleHits, IN_LIST)) {
      const listers = await exec.execute<{ chat_id: string }>(sql`
        SELECT DISTINCT t.chat_id FROM chat_material m JOIN chat_turn t ON t.id = m.chat_turn_id
        WHERE m.item_kind = 'listed' AND m.source_id IN (${ids(part)})`);
      for (const r of listers.rows) out.add(r.chat_id);
    }
    for (const part of chunk(hits.filter(id => read.has(id)), IN_LIST)) {
      const readers = await exec.execute<{ chat_id: string }>(sql`
        SELECT DISTINCT chat_id FROM chat_read WHERE target_chat_id IN (${ids(part)}) AND outcome IN ('whole', 'part')`);
      for (const r of readers.rows) out.add(r.chat_id);
    }
  }
  return [...out];
}
