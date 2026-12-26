// ADR-0024 §4, §5, §6 and §11, "Work with a model": the first request of a turn, built from POII's own rows, with the
// history in one of its two forms, and rebuilt from the same rows by the job, by "What was sent" and by every later turn.
// Information policy and AI spend. Reads only (the caller writes what a preview adds).
//
// - One turn's requests (§11): the read requests' definitions (`WORK_TOOLS`, work-tools.ts), the instructions
//   (`WORK_INSTRUCTIONS`, work-prompt.ts), every earlier turn, then the person's new message: its attachments as wrapped
//   reads, "Your own instructions" under their fixed heading, the person's words last. The later rounds add the model's
//   reply as received and one result per read request (work-request.ts withRound); they are the turn's own.
// - Two forms of an earlier turn (§11, builder's resolution): "as sent", the same rounds byte for byte, the model's
//   replies included (rebuilt from `chat_round_reply`, the reads' rows and their texts, each proven by its sha256); and
//   "plain", the person's message with every read of that turn in front of it, then the answer's text, from POII's own
//   rows alone. A chat sends its history as sent until something changes it: something left out (never send to AI now,
//   or gone), a trim at the length limit, another provider or model, a reply that is not held (a restore) or a read that
//   no longer rebuilds, a turn that stopped at a limit. Then every turn before the new one goes plain
//   (`chat_turn.history_plain_to`), and that turn pays a fresh cache write. While something stays left out, each new
//   turn's history stays plain (the simplest rule that never sends a changed prefix with the model's reasoning after it).
// - Never-send (§5): a read is left out as a whole when what it holds is never send to AI now or gone: a file read or an
//   attachment by its source's flag, a search when any one of its items is, a list page when any file it names is or any
//   folder or project name it shows is withheld (disclosure.ts withheldNames). Its result is replaced by ADR-0020's
//   fixed line, a withheld answer and a message that matches never-send material too; the history then goes plain, so
//   the model's reasoning items of every earlier turn are dropped (§5).
// - The trim (§4): when the request would pass POII_AI_WORK_MAX_INPUT_CHARS, the oldest whole turns are dropped until
//   it holds at most half of it, with ADR-0020 §3's note on the first message kept; the first turn sent only moves
//   forward. Attachments (§6) share half of the limit, in the order attached, each at most POII_AI_WORK_MAX_READ_CHARS
//   and cut at a paragraph (builder's resolution: what an attachment sends never depends on the history before it).
// - The canonical form (version 2 of ADR-0020's, §11): the sha256 of the canonical JSON of the definitions, the
//   instructions and every message, the model's replies included. The envelope binds what later rounds may be drawn from.
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { AppError, badRequest, conflict } from '../common/errors.js';
import { loadRevisionMaps } from '../common/revision-maps.js';
import { canonicalJson, sha256Hex } from '../common/util.js';
import {
  aiPreview, chatAttachment, chatInstruction, chatKey, chatMaterial, chatRead, chatRound, chatRoundReply, chatTurn, source, sourceRevision,
  type ChatReadRow, type ChatRow, type ChatTurnRow,
} from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import type { MapPart } from '../domain/reading-layout.js';
import { unquote } from '../modules/chats/chat-text.js';
import { spanReaderText, wrapItem } from '../modules/chats/retrieval.js';
import { revisionPartsOf } from '../modules/sources/sources.repository.js';
import type {
  AiAskLeftOut, AiAskSentItem, AiProviderName, AiTier, AiToolResult, AiWorkAttachmentRead, AiWorkLimits, AiWorkMessage, AiWorkRequest,
} from '../ports/ai-execution.js';
import { answerMessageText, itemsFromStore, LEFT_OUT_ANSWER, LEFT_OUT_ITEM, LEFT_OUT_MESSAGE, materialAllowed } from './ask-request.js';
import { chatReadsWithNeverSendMessage, chatsWithNeverSendTitle, messageNeverSend, MESSAGE_NEVER_SEND } from './disclosure-chat.js';
import { aiNotAllowed, splitsSurrogatePair, withheldNames } from './disclosure.js';
import { rebuildChatRead } from './work-chat-read.js';
import {
  fileReadText, knownWorkInstructionsVersion, LAST_READ_NOTE, noTextLine, readMarkerHex, refusalLine, searchResultText, STOPPED_NO_ANSWER,
  workInstructions, workMessageText, wrapList, wrapRead, type WorkRefusal,
} from './work-prompt.js';
import { knownWorkToolsVersion, workTools } from './work-tools.js';

/** ADR-0024 §11: the canonical form of a work request is version 2 of ADR-0020's (version 1 is the first mode's). */
export const WORK_CANONICAL_VERSION = 2;

/** In the plain form of an answered turn whose answer kept no statement: there is no answer block to send. */
export const NO_ANSWER_BLOCK = '(This turn has no answer POII could check.)';

/**
 * What a work preview stores in `ai_preview.task_input` (ids, numbers and versions, never text): enough to rebuild its
 * first request, and for every later turn to rebuild this turn as sent.
 */
export interface WorkTaskInput {
  kind: 'work';
  /** The number of this attempt's first round (a turn sent again after a failure numbers on). */
  firstRoundNo: number;
  toolsVersion: number;
  instructionsVersion: number;
  scopeVersionNo: number;
  scopeSha256: string;
  historyPlainTo: number | null;
  /** The reads of earlier turns this request replaced by the fixed line. */
  leftOutReads: string[];
  /** True when the person's message of this turn carries the trim note (it was the first message the request kept). */
  noteOnMessage: boolean;
  /** The attachments' reads this attempt's first request carries, in order. */
  attachmentReadIds: string[];
  limits: AiWorkLimits;
}

export const workTaskInput = (value: unknown): WorkTaskInput | null =>
  value && typeof value === 'object' && (value as { kind?: unknown }).kind === 'work' ? value as WorkTaskInput : null;

/** Why a stored work request cannot be rebuilt: never send to AI now, gone, or not what was sent. */
export class WorkRebuildError extends Error {
  constructor(readonly reason: 'never_send' | 'not_held' | 'changed', message: string) {
    super(message);
  }
}

// ----- the request as text, hash and size ------------------------------------------------------------------------

/** ADR-0024 §11: sha256 of the canonical form (version 2): the definitions, the instructions and every message. */
export function workRequestSha256(request: AiWorkRequest): string {
  return sha256Hex(canonicalJson({ canonical: WORK_CANONICAL_VERSION, tools: request.tools, instructions: request.instructions, messages: request.messages }));
}

const messageText = (m: AiWorkMessage): string => {
  switch (m.kind) {
    case 'user':
    case 'assistant':
      return m.text;
    case 'reply':
      return JSON.stringify(m.reply.items);
    case 'results':
      return [...m.results.map(r => r.text), ...(m.note ? [m.note] : [])].join('\n');
  }
};

/** The request as one text, for its size and the input-token estimate (pricing.ts estimateInputTokens). */
export const workRequestText = (request: AiWorkRequest): string =>
  [JSON.stringify(request.tools), request.instructions, ...request.messages.map(messageText)].join('\n');

/** Characters of a request (UTF-16 code units, like every limit), the definitions and the replies included. */
export const workRequestChars = (request: AiWorkRequest): number => workRequestText(request).length;

/** ADR-0024 §11: what later rounds may be drawn from, bound by the preview. */
export interface WorkEnvelope {
  chatId: string;
  turnId: string;
  turnNo: number;
  scopeVersionNo: number;
  scopeSha256: string;
  toolsVersion: number;
  instructionsVersion: number;
  provider: AiProviderName;
  tier: AiTier;
  model: string;
  priceVersion: string;
  turnLimitMicroUsd: number;
  limits: AiWorkLimits;
}

export const workEnvelopeSha256 = (e: WorkEnvelope): string => sha256Hex(canonicalJson({ envelope: 1, ...e }));

// ----- one read's result text --------------------------------------------------------------------------------------------

/**
 * A file read or an attachment, as sent: the text as a reader sees it from `start` to `end` (the reading layout's slices,
 * so an imported conversation's headers and quote markers are never part of it), POII's line, the markers. The item is
 * what an answer may cite (the citation check maps a quote back to the revision's characters). `parts`: the map of a
 * file that is not text (ADR-0025 §4), so its text is laid out as its Reader shows it, never read as Markdown or as a
 * conversation; every caller that builds or rebuilds a read passes the revision's map (revisionMaps).
 */
export function fileReadResult(input: {
  readId: string; readKey: string; kind: 'attachment' | 'read_file'; fileKey: string; sourceId: string; revisionId: string; start: number; end: number;
  revisionText: string; origin: Record<string, unknown> | null; parts: readonly MapPart[] | null | undefined;
  /** For a file read in part: which of its parts hold no text (noTextLines), said in POII's line. */
  noText?: string | null;
}): { text: string; item: AiAskSentItem } {
  const reader = spanReaderText(input.revisionText, input.origin ?? {}, input.start, input.end, input.parts);
  const inner = fileReadText({
    fileKey: input.fileKey, attached: input.kind === 'attachment', start: input.start, end: input.end, total: input.revisionText.length, reader: reader.text,
    noText: input.noText ?? null,
  });
  return {
    text: wrapRead(input.readKey, readMarkerHex(input.readId), inner.text),
    item: {
      key: input.readKey, kind: 'passage', label: 'source', text: inner.text, record: null,
      passage: {
        sourceId: input.sourceId, revisionId: input.revisionId, startChar: input.start, endChar: input.end, readerStart: inner.readerStart,
        segments: reader.segments, revisionText: input.revisionText,
      },
    },
  };
}

/** ADR-0025 §4: the map of each revision that is a file that is not text (`readState` set), by revision id; none for text. */
export async function revisionMaps(exec: Exec, workspaceId: string, revisions: ReadonlyArray<{ id: string; readState: string | null }>): Promise<Map<string, MapPart[]>> {
  const maps = new Map<string, MapPart[]>();
  for (const rev of revisions) if (rev.readState !== null && !maps.has(rev.id)) maps.set(rev.id, await revisionPartsOf(exec, workspaceId, rev.id));
  return maps;
}

/**
 * ADR-0024 §6: for each of `revisionIds` that is a file with pages, slides or sheets that hold no text (read in part),
 * POII's words for them (work-prompt.ts noTextLine). Read from the revision's map, which never changes, so a request
 * rebuilt later says the same. One query.
 */
export async function noTextLines(exec: Exec, revisionIds: readonly string[]): Promise<Map<string, string | null>> {
  const maps = await loadRevisionMaps(exec, revisionIds);
  return new Map([...maps].map(([id, parts]) => [id, noTextLine(parts)]));
}

/**
 * Where a read of `text` from `start` ends when at most `room` characters may go: the whole rest when it fits, else at
 * the last paragraph break (else line break) inside the room, never splitting a character. Null when nothing fits.
 */
export function cutAtParagraph(text: string, start: number, room: number): number | null {
  const limit = Math.min(text.length, start + Math.max(0, room));
  if (limit <= start) return null;
  if (limit === text.length) return limit;
  const para = text.lastIndexOf('\n\n', limit - 2);
  let end = para > start ? para + 2 : -1;
  if (end < 0) {
    const line = text.lastIndexOf('\n', limit - 1);
    end = line > start ? line + 1 : limit;
  }
  if (splitsSurrogatePair(text, end)) end -= 1;
  return end > start ? end : null;
}

/** The keys a list page shows, from its stored text (each row starts with its key). */
export function listedKeys(listText: string): string[] {
  return [...listText.matchAll(/^([FGC][1-9][0-9]{0,3}) · /gmu)].map(m => m[1]!);
}

export interface ReadResult {
  text: string;
  items: AiAskSentItem[];
}

/**
 * Each served read's result text rebuilt from its row and what is stored and immutable (the revision, the material's
 * record versions and revisions, the list text kept as sent), with the item an answer may cite. Null for a read that no
 * longer rebuilds to the sha256 kept with it (or whose material is gone). Refused reads are not listed: their text is
 * their fixed line. Reads only.
 */
export async function servedReadResults(exec: Exec, workspaceId: string, chatId: string, rows: ChatReadRow[]): Promise<Map<string, ReadResult | null>> {
  const out = new Map<string, ReadResult | null>();
  const served = rows.filter(r => r.outcome === 'whole' || r.outcome === 'part');
  if (!served.length) return out;
  const keys = await exec.select({ key: chatKey.key, kind: chatKey.kind, targetId: chatKey.targetId }).from(chatKey).where(eq(chatKey.chatId, chatId));
  const fileKeyOf = new Map(keys.filter(k => k.kind === 'file').map(k => [k.targetId, k.key]));
  const revisionIds = [...new Set(served.flatMap(r => (r.revisionId ? [r.revisionId] : [])))];
  const revisions = revisionIds.length
    ? await exec.select({
      id: sourceRevision.id, sourceId: sourceRevision.sourceId, text: sourceRevision.contentText, origin: source.origin, kind: source.kind, readState: sourceRevision.readState,
    }).from(sourceRevision).innerJoin(source, eq(source.id, sourceRevision.sourceId))
      .where(and(inArray(sourceRevision.id, revisionIds), eq(source.workspaceId, workspaceId)))
    : [];
  const maps = await revisionMaps(exec, workspaceId, revisions);
  const noText = await noTextLines(exec, revisions.map(r => r.id));
  const searchIds = served.filter(r => r.kind === 'search').map(r => r.id);
  const material = searchIds.length ? await exec.select().from(chatMaterial).where(inArray(chatMaterial.chatReadId, searchIds)) : [];
  const built = material.length ? await itemsFromStore(exec, workspaceId, material) : new Map<string, AiAskSentItem | null>();
  const keyNo = (key: string) => Number(key.slice(1));
  for (const row of served) {
    let result: ReadResult | null = null;
    if ((row.kind === 'attachment' || row.kind === 'read_file') && row.readKey && row.sourceId && row.revisionId && row.startChar !== null && row.endChar !== null) {
      const rev = revisions.find(r => r.id === row.revisionId && r.sourceId === row.sourceId);
      const fileKey = fileKeyOf.get(row.sourceId);
      if (rev && rev.kind !== 'chat' && fileKey && row.endChar <= rev.text.length) {
        const r = fileReadResult({
          readId: row.id, readKey: row.readKey, kind: row.kind, fileKey, sourceId: row.sourceId, revisionId: row.revisionId, start: row.startChar,
          end: row.endChar, revisionText: rev.text, origin: rev.origin as Record<string, unknown> | null, parts: maps.get(rev.id), noText: noText.get(rev.id) ?? null,
        });
        result = { text: r.text, items: [r.item] };
      }
    } else if (row.kind === 'search') {
      const own = material.filter(m => m.chatReadId === row.id).sort((a, b) => keyNo(a.itemKey) - keyNo(b.itemKey));
      const items = own.map(m => built.get(m.id) ?? null);
      const fileKeys = own.map(m => (m.itemKind === 'passage' && m.sourceId ? fileKeyOf.get(m.sourceId) ?? null : null));
      if (items.every(i => i !== null) && own.every((m, i) => m.itemKind !== 'passage' || fileKeys[i])) {
        const text = searchResultText(own.map((m, i) => ({ fileKey: fileKeys[i] ?? null, wrapped: wrapItem(m.itemKey, items[i]!.text) })));
        result = { text, items: items as AiAskSentItem[] };
      }
    } else if (row.kind === 'list' && row.listText !== null) {
      result = { text: wrapList(readMarkerHex(row.id), row.listText), items: [] };
    } else if (row.kind === 'read_chat' && row.readKey && row.targetChatId && row.fromTurnNo !== null && row.toTurnNo !== null) {
      // ADR-0024 §7: an earlier chat, rebuilt from its turns (work-chat-read.ts).
      const chatKeyOf = keys.find(k => k.kind === 'chat' && k.targetId === row.targetChatId)?.key;
      const r = chatKeyOf ? await rebuildChatRead(exec, {
        workspaceId, readId: row.id, readKey: row.readKey, chatKey: chatKeyOf, targetChatId: row.targetChatId, fromTurnNo: row.fromTurnNo,
        toTurnNo: row.toTurnNo, part: row.outcome === 'part',
      }) : null;
      if (r) result = { text: r.text, items: [r.item] };
    }
    out.set(row.id, result && sha256Hex(result.text) === row.textSha256 ? result : null);
  }
  return out;
}

/** The text a read's request gets back: its result, or the fixed line of its refusal. */
export const resultTextOf = (row: Pick<ChatReadRow, 'outcome' | 'reason'>, served: ReadResult | null | undefined): string | null =>
  row.outcome === 'refused' ? refusalLine(row.reason as WorkRefusal) : served?.text ?? null;

/**
 * Each served read's flag now (ADR-0024 §5): true while everything it holds may go to AI, false when something is never
 * send to AI, null when something is gone. A file read or an attachment: its source. A search: every item (a record by
 * its own flag and the sources it quotes, a passage by its source's). A list page: every file and earlier chat it names
 * (a chat by its kept flag), and every folder or project name it shows must not be withheld. An earlier chat read
 * (§7): its kept flag, and no message it sent may match never-send material now. Reads only.
 */
export async function readsAllowed(exec: Exec, workspaceId: string, chatId: string, rows: ChatReadRow[]): Promise<Map<string, boolean | null>> {
  const out = new Map<string, boolean | null>();
  const served = rows.filter(r => r.outcome === 'whole' || r.outcome === 'part');
  if (!served.length) return out;
  const fileSources = [...new Set(served.flatMap(r => (r.sourceId ? [r.sourceId] : [])))];
  const lists = served.filter(r => r.kind === 'list');
  const keys = lists.length
    ? await exec.select({ key: chatKey.key, kind: chatKey.kind, targetId: chatKey.targetId }).from(chatKey).where(eq(chatKey.chatId, chatId))
    : [];
  const byKey = new Map(keys.map(k => [k.key, k]));
  const listSources = lists.flatMap(r => listedKeys(r.listText ?? '').flatMap(k => (byKey.get(k)?.kind === 'file' ? [byKey.get(k)!.targetId] : [])));
  const sourceIds = [...new Set([...fileSources, ...listSources])];
  const flags = new Map<string, boolean>();
  if (sourceIds.length) {
    const rowsOf = await exec.select({ id: source.id, aiAllowed: source.aiAllowed, kind: source.kind }).from(source)
      .where(and(inArray(source.id, sourceIds), eq(source.workspaceId, workspaceId)));
    for (const s of rowsOf) flags.set(s.id, s.aiAllowed && s.kind !== 'chat');
  }
  // ADR-0024 §7: earlier chats, listed or read, by their kept flag (a chat holding a withheld answer is never-send); a
  // listed one also by its title (§5: cut from its first message).
  const listedChats = [...new Set(lists.flatMap(r => listedKeys(r.listText ?? '').flatMap(k => (byKey.get(k)?.kind === 'chat' ? [byKey.get(k)!.targetId] : []))))];
  const chatIds = [...new Set([...listedChats, ...served.flatMap(r => (r.kind === 'read_chat' && r.targetChatId ? [r.targetChatId] : []))])];
  const chatFlags = new Map<string, boolean>();
  if (chatIds.length) {
    const rowsOf = await exec.select({ id: source.id, aiAllowed: source.aiAllowed }).from(source)
      .where(and(inArray(source.id, chatIds), eq(source.workspaceId, workspaceId), eq(source.kind, 'chat')));
    for (const s of rowsOf) chatFlags.set(s.id, s.aiAllowed);
  }
  const titles = await chatsWithNeverSendTitle(exec, workspaceId, listedChats.filter(id => chatFlags.get(id) === true));
  const chatReads = served.filter(r => r.kind === 'read_chat' && r.targetChatId && r.fromTurnNo !== null && r.toTurnNo !== null
    && chatFlags.get(r.targetChatId) === true);
  const withNeverSend = await chatReadsWithNeverSendMessage(exec, workspaceId, chatReads.map(r => ({
    id: r.id, targetChatId: r.targetChatId!, fromTurnNo: r.fromTurnNo!, toTurnNo: r.toTurnNo!,
  })));
  const searchIds = served.filter(r => r.kind === 'search').map(r => r.id);
  const material = searchIds.length ? await exec.select({ id: chatMaterial.id, readId: chatMaterial.chatReadId }).from(chatMaterial)
    .where(inArray(chatMaterial.chatReadId, searchIds)) : [];
  const materialFlags = await materialAllowed(exec, workspaceId, material.map(m => m.id));
  const withheld = lists.some(r => listedKeys(r.listText ?? '').some(k => byKey.get(k)?.kind === 'folder' || byKey.get(k)?.kind === 'project'))
    ? await withheldNames(exec, workspaceId) : null;
  const all = (values: Array<boolean | null | undefined>): boolean | null =>
    values.some(v => v === false) ? false : values.some(v => v !== true) ? null : true;
  for (const row of served) {
    if (row.kind === 'attachment' || row.kind === 'read_file') {
      out.set(row.id, row.sourceId ? flags.get(row.sourceId) ?? null : null);
    } else if (row.kind === 'search') {
      out.set(row.id, all(material.filter(m => m.readId === row.id).map(m => materialFlags.get(m.id))));
    } else if (row.kind === 'list') {
      out.set(row.id, all(listedKeys(row.listText ?? '').map(k => {
        const target = byKey.get(k);
        if (!target) return null;
        if (target.kind === 'file') return flags.get(target.targetId) ?? null;
        if (target.kind === 'folder') return !withheld?.folders.has(target.targetId);
        if (target.kind === 'project') return !withheld?.projects.has(target.targetId);
        if (target.kind === 'chat') return titles.has(target.targetId) ? false : chatFlags.get(target.targetId) ?? null;
        return null;
      })));
    } else if (row.kind === 'read_chat' && row.targetChatId) {
      // Its kept flag, then the person's messages it sent against never-send material now.
      const kept = chatFlags.get(row.targetChatId);
      out.set(row.id, kept === undefined ? null : kept && !withNeverSend.has(row.id));
    } else {
      out.set(row.id, null);
    }
  }
  return out;
}

/** The keys a left-out read held, for the person's view ("What was sent", the turn's `leftOut`). */
async function keysOfReads(exec: Exec, rows: ChatReadRow[]): Promise<string[]> {
  const searchIds = rows.filter(r => r.kind === 'search').map(r => r.id);
  const material = searchIds.length ? await exec.select({ key: chatMaterial.itemKey, readId: chatMaterial.chatReadId }).from(chatMaterial)
    .where(inArray(chatMaterial.chatReadId, searchIds)) : [];
  return [...new Set(rows.flatMap(r => {
    if (r.readKey) return [r.readKey];
    if (r.kind === 'search') return material.filter(m => m.readId === r.id).map(m => m.key);
    if (r.kind === 'list') return listedKeys(r.listText ?? '');
    return [];
  }))];
}

// ----- the turn's own message ----------------------------------------------------------------------------------

/** The person's words of a turn, read from the chat's newest text. */
const wordsOf = (text: string, turn: Pick<ChatTurnRow, 'messageStartChar' | 'messageEndChar'>) => unquote(text.slice(turn.messageStartChar, turn.messageEndChar));

async function newestChatText(exec: Exec, chatId: string): Promise<string> {
  const row = (await exec.execute<{ content_text: string }>(sql`
    SELECT content_text FROM source_revision WHERE source_id = ${chatId} ORDER BY revision_no DESC LIMIT 1`)).rows[0];
  return row?.content_text ?? '';
}

async function instructionTexts(exec: Exec, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const rows = await exec.select({ id: chatInstruction.id, text: chatInstruction.text }).from(chatInstruction).where(inArray(chatInstruction.id, unique));
  return new Map(rows.map(r => [r.id, r.text]));
}

/** One attachment's read for a new preview: an existing row of the turn is reused as it is (the same bytes every time). */
export interface PlannedAttachment {
  /** A new row to insert with the preview; null when an earlier preview of the turn made it. */
  insert: typeof chatRead.$inferInsert | null;
  row: Pick<ChatReadRow, 'id' | 'kind' | 'outcome' | 'reason' | 'readKey' | 'sourceId' | 'revisionId' | 'startChar' | 'endChar' | 'totalChars'>;
  fileKey: string | null;
  text: string;
  item: AiAskSentItem | null;
}

/**
 * ADR-0024 §6: the attachments of a turn's message, in the order attached, as its first request sends them: each from its
 * beginning, whole when it fits, otherwise the first part cut at a paragraph (POII's line says which characters), within
 * POII_AI_WORK_MAX_READ_CHARS each and half of POII_AI_WORK_MAX_INPUT_CHARS together; one that no longer fits gets the
 * limit line, one that is gone the line "not available". One that is never send to AI now refuses the turn: it is the
 * person's own material (409 ai_not_allowed, nothing sent).
 */
export async function planAttachments(exec: Exec, input: {
  workspaceId: string; chatId: string; turn: ChatTurnRow; limits: AiWorkLimits; nextReadKeyNo: number; newId: () => string;
}): Promise<PlannedAttachment[]> {
  const attached = await exec.select().from(chatAttachment).where(eq(chatAttachment.chatTurnId, input.turn.id))
    .orderBy(asc(chatAttachment.createdAt), asc(chatAttachment.id));
  if (!attached.length) return [];
  const existing = await exec.select().from(chatRead)
    .where(and(eq(chatRead.chatTurnId, input.turn.id), eq(chatRead.roundNo, 0))).orderBy(asc(chatRead.orderNo));
  const keys = await exec.select({ key: chatKey.key, targetId: chatKey.targetId }).from(chatKey)
    .where(and(eq(chatKey.chatId, input.chatId), eq(chatKey.kind, 'file')));
  const fileKeyOf = new Map(keys.map(k => [k.targetId, k.key]));
  const sources = await exec.select({ id: source.id, aiAllowed: source.aiAllowed, kind: source.kind, origin: source.origin }).from(source)
    .where(and(inArray(source.id, attached.map(a => a.sourceId)), eq(source.workspaceId, input.workspaceId)));
  const revisions = await exec.select({ id: sourceRevision.id, sourceId: sourceRevision.sourceId, text: sourceRevision.contentText, readState: sourceRevision.readState })
    .from(sourceRevision).where(inArray(sourceRevision.id, attached.map(a => a.revisionId)));
  const maps = await revisionMaps(exec, input.workspaceId, revisions);
  const noText = await noTextLines(exec, revisions.map(r => r.id));
  let budget = Math.floor(input.limits.maxInputChars / 2);
  let orderNo = existing.reduce((n, r) => Math.max(n, r.orderNo), 0);
  let keyNo = input.nextReadKeyNo;
  const out: PlannedAttachment[] = [];
  for (const a of attached) {
    const src = sources.find(s => s.id === a.sourceId);
    const rev = revisions.find(r => r.id === a.revisionId && r.sourceId === a.sourceId);
    if (src && !src.aiAllowed) {
      throw aiNotAllowed('A file attached to this message is now marked never send to AI; nothing was sent', { check: 'attachment' });
    }
    const fileKey = fileKeyOf.get(a.sourceId) ?? null;
    const reused = existing.find(r => r.sourceId === a.sourceId);
    if (reused) {
      if (reused.outcome === 'refused') {
        out.push({ insert: null, row: reused, fileKey, text: refusalLine(reused.reason as WorkRefusal), item: null });
        continue;
      }
      if (!src || !rev || !fileKey || reused.revisionId !== rev.id || !reused.readKey || reused.startChar === null || reused.endChar === null) {
        throw conflict('preview_stale', 'A file attached to this message is no longer available; ask again in a new message', { check: 'attachment' });
      }
      const r = fileReadResult({
        readId: reused.id, readKey: reused.readKey, kind: 'attachment', fileKey, sourceId: a.sourceId, revisionId: rev.id, start: reused.startChar,
        end: reused.endChar, revisionText: rev.text, origin: src.origin as Record<string, unknown> | null, parts: maps.get(rev.id), noText: noText.get(rev.id) ?? null,
      });
      if (sha256Hex(r.text) !== reused.textSha256) {
        throw conflict('preview_stale', 'A file attached to this message changed; ask again in a new message', { check: 'attachment' });
      }
      budget -= reused.endChar - reused.startChar;
      out.push({ insert: null, row: reused, fileKey, text: r.text, item: r.item });
      continue;
    }
    const id = input.newId();
    orderNo += 1;
    const base = {
      id, chatId: input.chatId, workspaceId: input.workspaceId, chatTurnId: input.turn.id, roundNo: 0, orderNo, callId: null, kind: 'attachment',
      arguments: {}, sourceId: a.sourceId,
    };
    const refuse = (reason: WorkRefusal): PlannedAttachment => {
      const insert = { ...base, outcome: 'refused', reason };
      return { insert, row: { ...insert, readKey: null, revisionId: null, startChar: null, endChar: null, totalChars: null }, fileKey, text: refusalLine(reason), item: null };
    };
    if (!src || src.kind === 'chat' || !rev || !fileKey) {
      out.push(refuse('gone'));
      continue;
    }
    if (!rev.text.length) {
      out.push(refuse('no_text'));
      continue;
    }
    const end = cutAtParagraph(rev.text, 0, Math.min(input.limits.maxReadChars, budget));
    if (end === null) {
      out.push(refuse('limit'));
      continue;
    }
    const readKey = `R${keyNo++}`;
    const r = fileReadResult({
      readId: id, readKey, kind: 'attachment', fileKey, sourceId: a.sourceId, revisionId: rev.id, start: 0, end, revisionText: rev.text,
      origin: src.origin as Record<string, unknown> | null, parts: maps.get(rev.id), noText: noText.get(rev.id) ?? null,
    });
    budget -= end;
    const insert = {
      ...base, outcome: end === rev.text.length ? 'whole' : 'part', reason: null, readKey, revisionId: rev.id, startChar: 0, endChar: end,
      totalChars: rev.text.length, charsSent: r.text.length, textSha256: sha256Hex(r.text),
    };
    out.push({ insert, row: insert, fileKey, text: r.text, item: r.item });
  }
  return out;
}

/** The view of a planned or stored attachment read. */
export const attachmentView = (p: PlannedAttachment): AiWorkAttachmentRead => ({
  readKey: p.row.readKey, fileKey: p.fileKey, sourceId: p.row.sourceId!, revisionId: p.row.revisionId ?? '',
  outcome: p.row.outcome as AiWorkAttachmentRead['outcome'], reason: p.row.reason, startChar: p.row.startChar, endChar: p.row.endChar,
  totalChars: p.row.totalChars,
});

// ----- the history -------------------------------------------------------------------------------------------------

/** An earlier turn the history carries: sent with AI in this mode, answered or stopped at a limit. */
interface EarlierTurn {
  turn: ChatTurnRow;
  provider: string;
  model: string;
  input: WorkTaskInput | null;
  /** This turn's reads of the attempt that ended it: its attachments, then its rounds' reads, in order. */
  reads: ChatReadRow[];
  /** The attempt's rounds, in order, with the reply items as received (null when not held). */
  rounds: Array<{ roundNo: number; endedAs: string | null; reply: string | null }>;
}

async function earlierTurns(exec: Exec, chatId: string, turnNo: number): Promise<EarlierTurn[]> {
  const turns = (await exec.select().from(chatTurn).where(eq(chatTurn.chatId, chatId)).orderBy(asc(chatTurn.turnNo)))
    .filter(u => u.turnNo < turnNo && (u.state === 'answered' || u.state === 'stopped') && u.previewId);
  if (!turns.length) return [];
  const previews = await exec.select({ id: aiPreview.id, provider: aiPreview.provider, model: aiPreview.model, task: aiPreview.task, taskInput: aiPreview.taskInput })
    .from(aiPreview).where(inArray(aiPreview.id, turns.map(u => u.previewId!)));
  const turnIds = turns.map(u => u.id);
  const reads = await exec.select().from(chatRead).where(inArray(chatRead.chatTurnId, turnIds)).orderBy(asc(chatRead.roundNo), asc(chatRead.orderNo));
  const rounds = await exec.select({ id: chatRound.id, chatTurnId: chatRound.chatTurnId, roundNo: chatRound.roundNo, endedAs: chatRound.endedAs })
    .from(chatRound).where(inArray(chatRound.chatTurnId, turnIds)).orderBy(asc(chatRound.roundNo));
  const replies = rounds.length
    ? await exec.select({ id: chatRoundReply.chatRoundId, items: chatRoundReply.itemsText }).from(chatRoundReply)
      .where(inArray(chatRoundReply.chatRoundId, rounds.map(r => r.id)))
    : [];
  const out: EarlierTurn[] = [];
  for (const u of turns) {
    const p = previews.find(x => x.id === u.previewId);
    // A turn answered in the first mode never is in this mode's history (a chat keeps its mode, ADR-0024 §1).
    if (!p || p.task !== 'work') continue;
    const input = workTaskInput(p.taskInput);
    const first = input?.firstRoundNo ?? 1;
    const attachments = new Set(input?.attachmentReadIds ?? []);
    out.push({
      turn: u, provider: p.provider, model: p.model, input,
      reads: reads.filter(r => r.chatTurnId === u.id && ((r.roundNo === 0 && attachments.has(r.id)) || r.roundNo >= first)),
      rounds: rounds.filter(r => r.chatTurnId === u.id && r.roundNo >= first)
        .map(r => ({ roundNo: r.roundNo, endedAs: r.endedAs, reply: replies.find(x => x.id === r.id)?.items ?? null })),
    });
  }
  return out;
}

/** What one earlier turn holds now: each read's flag, its message's and its answer's. */
interface TurnNow {
  earlier: EarlierTurn;
  results: Map<string, ReadResult | null>;
  allowed: Map<string, boolean | null>;
  messageNeverSend: boolean;
  answerWithheld: boolean;
}

/** The reads of a turn in the order a request sends them: attachments first (by order), then each round's. */
const readOrder = (a: ChatReadRow, b: ChatReadRow) => a.roundNo - b.roundNo || a.orderNo - b.orderNo;

/**
 * The plain form of an earlier turn (ADR-0024 §11): the person's message with every read of that turn served in front of
 * it (a read left out is its fixed line), "Your own instructions", the words; then the answer's text.
 */
function plainMessages(now: TurnNow, text: string, own: string | null, firstTrimmed: boolean, leftOutReads: ReadonlySet<string>, l: AiAskLeftOut | undefined): AiWorkMessage[] {
  const u = now.earlier.turn;
  const reads = now.earlier.reads.filter(r => r.outcome === 'whole' || r.outcome === 'part').sort(readOrder).map(r => {
    if (leftOutReads.has(r.id)) return `${r.readKey ?? (r.kind === 'search' ? 'Search results' : r.kind === 'list' ? 'List' : 'Read')}: ${LEFT_OUT_ITEM}`;
    return now.results.get(r.id)!.text;
  });
  const user = workMessageText({
    trimmed: firstTrimmed, reads, readsHeading: 'read', ownInstructions: own, words: l?.message ? null : wordsOf(text, u), leftOutMessage: LEFT_OUT_MESSAGE,
  });
  let answer: string;
  if (u.state === 'stopped') answer = STOPPED_NO_ANSWER;
  else if (l?.answer) answer = LEFT_OUT_ANSWER;
  else if (u.answerStartChar !== null && u.answerEndChar !== null) answer = answerMessageText(unquote(text.slice(u.answerStartChar, u.answerEndChar)));
  else answer = NO_ANSWER_BLOCK;
  return [{ kind: 'user', text: user }, { kind: 'assistant', text: answer }];
}

/**
 * The "as sent" form of an earlier turn: its first message as its own first request sent it, then each round's reply as
 * received and its results in the order asked (the last-read note where it was). Null when it cannot be rebuilt exactly
 * (a reply not held, a read that no longer hashes as sent, another provider or model, a turn that stopped at a limit).
 */
function asSentMessages(now: TurnNow, text: string, own: string | null, provider: AiProviderName, model: string): AiWorkMessage[] | null {
  const e = now.earlier;
  const input = e.input;
  if (!input || e.turn.state !== 'answered' || e.provider !== provider || e.model !== model) return null;
  if (!e.rounds.length || e.rounds.some(r => r.reply === null) || e.rounds.at(-1)!.endedAs !== 'answer') return null;
  const attachments = e.reads.filter(r => r.roundNo === 0).sort(readOrder);
  if (attachments.length !== input.attachmentReadIds.length) return null;
  const attachmentTexts = attachments.map(r => resultTextOf(r, now.results.get(r.id)));
  if (attachmentTexts.some(t => t === null)) return null;
  const messages: AiWorkMessage[] = [{
    kind: 'user', text: workMessageText({
      trimmed: input.noteOnMessage, reads: attachmentTexts as string[], readsHeading: 'attached', ownInstructions: own, words: wordsOf(text, e.turn),
      leftOutMessage: LEFT_OUT_MESSAGE,
    }),
  }];
  for (const [index, round] of e.rounds.entries()) {
    let items: unknown;
    try {
      items = JSON.parse(round.reply!);
    } catch {
      return null;
    }
    if (!Array.isArray(items)) return null;
    messages.push({ kind: 'reply', reply: { provider, model, items } });
    if (round.endedAs === 'answer') break;
    if (round.endedAs !== 'reads') return null;
    const reads = e.reads.filter(r => r.roundNo === round.roundNo).sort(readOrder);
    const results: AiToolResult[] = [];
    for (const r of reads) {
      const t = resultTextOf(r, now.results.get(r.id));
      if (t === null || !r.callId) return null;
      results.push({ callId: r.callId, text: t });
    }
    if (!results.length) return null;
    messages.push({ kind: 'results', results, note: index + 1 === input.limits.maxRounds - 1 ? LAST_READ_NOTE : null });
  }
  return messages;
}

// ----- the first request of a turn -----------------------------------------------------------------------------

/** The decisions a preview stores, with which its first request is rebuilt exactly. */
export interface WorkHistoryDecisions {
  historyFrom: number;
  historyPlainTo: number | null;
  leftOut: AiAskLeftOut[];
  leftOutReads: string[];
}

export interface BuiltWorkRequest {
  request: AiWorkRequest;
  decisions: WorkHistoryDecisions;
  noteOnMessage: boolean;
  /** Everything the request sends and does not leave out, by key: what an answer may cite. */
  items: AiAskSentItem[];
}

/**
 * ADR-0024 §11: the first request of a turn. Without `fixed` (a new preview) it decides which earlier turns it sends, in
 * which form and what it leaves out; with `fixed` (the job, a later round's check) it rebuilds exactly that, and refuses
 * (WorkRebuildError `never_send`) when anything it sends is never send to AI now. Disclosure first: the person's flag, the
 * message, "Your own instructions", the attachments, then every earlier turn it carries.
 */
export async function buildWorkRequest(exec: Exec, input: {
  workspaceId: string; chat: ChatRow; turn: ChatTurnRow; provider: AiProviderName; model: string; limits: AiWorkLimits; toolsVersion: number;
  instructionsVersion: number; attachments: PlannedAttachment[]; fixed: (WorkHistoryDecisions & { noteOnMessage: boolean }) | null;
}): Promise<BuiltWorkRequest> {
  const { workspaceId: ws, chat, turn } = input;
  if (!knownWorkToolsVersion(input.toolsVersion) || !knownWorkInstructionsVersion(input.instructionsVersion)) {
    throw new WorkRebuildError('changed', 'Unknown version of the definitions or the instructions');
  }
  const never = (message: string) => (input.fixed ? new WorkRebuildError('never_send', message) : aiNotAllowed(`${message}; nothing was sent`, { check: 'history' }));
  if (!chat.aiAllowedRequested) {
    throw input.fixed ? new WorkRebuildError('never_send', 'The chat is marked never send to AI')
      : aiNotAllowed('This chat is marked never send to AI; it sends nothing more to an AI provider', { sourceId: chat.sourceId, chat: 'never_send' });
  }
  const text = await newestChatText(exec, chat.sourceId);
  const words = wordsOf(text, turn);
  if (await messageNeverSend(exec, ws, words, chat.sourceId)) {
    throw input.fixed ? new WorkRebuildError('never_send', MESSAGE_NEVER_SEND) : aiNotAllowed(MESSAGE_NEVER_SEND, { check: 'message' });
  }
  const earlier = await earlierTurns(exec, chat.sourceId, turn.turnNo);
  const own = await instructionTexts(exec, [turn.instructionId, ...earlier.map(e => e.turn.instructionId)].filter((x): x is string => !!x));
  const ownOf = (u: Pick<ChatTurnRow, 'instructionId'>) => (u.instructionId ? own.get(u.instructionId) || null : null);
  const ownNow = ownOf(turn);
  if (ownNow && await messageNeverSend(exec, ws, ownNow, chat.sourceId)) {
    throw input.fixed ? new WorkRebuildError('never_send', 'Your own instructions match a never-send source')
      : aiNotAllowed('Your own instructions contain a passage from a source marked never send to AI. Nothing was sent.', { check: 'instructions' });
  }

  // What each earlier turn holds now.
  const allReads = earlier.flatMap(e => e.reads);
  const results = await servedReadResults(exec, ws, chat.sourceId, allReads);
  const allowed = await readsAllowed(exec, ws, chat.sourceId, allReads);
  const states = await exec.select({ id: chatTurn.id, answerAiAllowed: chatTurn.answerAiAllowed }).from(chatTurn).where(eq(chatTurn.chatId, chat.sourceId));
  const nowOf: TurnNow[] = [];
  for (const e of earlier) {
    const answerAllowed = states.find(s => s.id === e.turn.id)?.answerAiAllowed ?? false;
    nowOf.push({
      earlier: e, results, allowed, messageNeverSend: await messageNeverSend(exec, ws, wordsOf(text, e.turn), chat.sourceId),
      answerWithheld: e.turn.state === 'answered' && !answerAllowed,
    });
  }
  const servedOf = (n: TurnNow) => n.earlier.reads.filter(r => r.outcome === 'whole' || r.outcome === 'part');

  // The first turn sent only moves forward (ADR-0020 §3): the newest earlier turn's own first turn.
  const newest = earlier.at(-1);
  const newestPreview = newest ? (await exec.select({ historyFrom: aiPreview.historyFrom }).from(aiPreview).where(eq(aiPreview.id, newest.turn.previewId!)))[0] : undefined;
  const floor = input.fixed?.historyFrom ?? newestPreview?.historyFrom ?? 1;

  const assemble = (from: number, plainTo: number | null, leftOutReads: ReadonlySet<string>, leftOutBy: Map<number, AiAskLeftOut>): {
    request: AiWorkRequest; items: AiAskSentItem[]; noteOnMessage: boolean; asSentFailed: boolean;
  } => {
    const kept = nowOf.filter(n => n.earlier.turn.turnNo >= from);
    const messages: AiWorkMessage[] = [];
    const items: AiAskSentItem[] = [];
    let asSentFailed = false;
    for (const n of kept) {
      const u = n.earlier.turn;
      const l = leftOutBy.get(u.turnNo);
      const firstTrimmed = from > 1 && messages.length === 0;
      let form: AiWorkMessage[] | null = null;
      if (plainTo === null || u.turnNo > plainTo) {
        form = asSentMessages(n, text, ownOf(u), input.provider, input.model);
        // A turn sent as sent must start the request with the trim note exactly when the request is trimmed.
        if (form && firstTrimmed !== (n.earlier.input?.noteOnMessage ?? false)) form = null;
        if (!form) asSentFailed = true;
      }
      if (!form) form = plainMessages(n, text, ownOf(u), firstTrimmed, leftOutReads, l);
      messages.push(...form);
      for (const r of servedOf(n)) if (!leftOutReads.has(r.id)) items.push(...(n.results.get(r.id)?.items ?? []));
    }
    const noteOnMessage = from > 1 && messages.length === 0;
    messages.push({
      kind: 'user', text: workMessageText({
        trimmed: noteOnMessage, reads: input.attachments.map(a => a.text), readsHeading: 'attached', ownInstructions: ownNow, words,
        leftOutMessage: LEFT_OUT_MESSAGE,
      }),
    });
    for (const a of input.attachments) if (a.item) items.push(a.item);
    return {
      request: { tools: workTools(input.toolsVersion), instructions: workInstructions(input.instructionsVersion), messages }, items, noteOnMessage, asSentFailed,
    };
  };

  if (input.fixed) {
    const fixed = input.fixed;
    const leftOutReads = new Set(fixed.leftOutReads);
    const leftOutBy = new Map(fixed.leftOut.map(l => [l.turnNo, l]));
    for (const n of nowOf.filter(x => x.earlier.turn.turnNo >= fixed.historyFrom)) {
      const l = leftOutBy.get(n.earlier.turn.turnNo);
      if (!l?.message && n.messageNeverSend) throw never('An earlier message is never send to AI now');
      if (!l?.answer && n.answerWithheld) throw never('An earlier answer is withheld from AI now');
      for (const r of servedOf(n)) {
        if (leftOutReads.has(r.id)) continue;
        const flag = n.allowed.get(r.id);
        if (flag === false) throw never('A read of an earlier turn is never send to AI now');
        if (flag !== true) throw new WorkRebuildError('not_held', 'A read of an earlier turn is gone');
        if (!n.results.get(r.id)) throw new WorkRebuildError('changed', 'A read of an earlier turn no longer rebuilds as sent');
      }
    }
    const built = assemble(fixed.historyFrom, fixed.historyPlainTo, leftOutReads, leftOutBy);
    if (built.asSentFailed) throw new WorkRebuildError('changed', 'An earlier turn can no longer be sent as it was sent');
    if (built.noteOnMessage !== fixed.noteOnMessage) throw new WorkRebuildError('changed', 'The trim note moved');
    return { request: built.request, decisions: fixed, noteOnMessage: built.noteOnMessage, items: built.items };
  }

  // A new preview: what is left out now, by turn.
  const leftOutReads = new Set<string>();
  const leftOut: AiAskLeftOut[] = [];
  for (const n of nowOf) {
    const out = servedOf(n).filter(r => n.allowed.get(r.id) !== true || !n.results.get(r.id));
    for (const r of out) leftOutReads.add(r.id);
    if (out.length || n.messageNeverSend || n.answerWithheld) {
      leftOut.push({ turnNo: n.earlier.turn.turnNo, itemKeys: await keysOfReads(exec, out), answer: n.answerWithheld, message: n.messageNeverSend });
    }
  }
  const leftOutBy = new Map(leftOut.map(l => [l.turnNo, l]));
  const plainBefore = newest?.turn.historyPlainTo ?? null;
  const changedNow = (from: number) => {
    const kept = nowOf.filter(n => n.earlier.turn.turnNo >= from);
    return kept.some(n => leftOutBy.has(n.earlier.turn.turnNo) || n.earlier.provider !== input.provider || n.earlier.model !== input.model
      || (n.earlier.turn.state === 'stopped' && n.earlier.turn.turnNo > (plainBefore ?? 0))
      // A turn sent under other definitions or instructions (ADR-0024 §15 PR 5 brought version 2): a provider checks the
      // reasoning items it returned against what came before them, so that history goes plain.
      || (n.earlier.input !== null && (n.earlier.input.toolsVersion !== input.toolsVersion || n.earlier.input.instructionsVersion !== input.instructionsVersion)));
  };
  const plainAll = turn.turnNo > 1 ? turn.turnNo - 1 : null;
  let from = floor;
  let plainTo = earlier.length ? (changedNow(from) ? plainAll : plainBefore) : null;
  let built = assemble(from, plainTo, leftOutReads, leftOutBy);
  if (built.asSentFailed) {
    plainTo = plainAll;
    built = assemble(from, plainTo, leftOutReads, leftOutBy);
  }
  // The trim (ADR-0024 §4 with ADR-0020 §3): the oldest whole turns go, until the request holds at most half the limit.
  const keptFrom = () => nowOf.filter(n => n.earlier.turn.turnNo >= from);
  if (workRequestChars(built.request) > input.limits.maxInputChars) {
    plainTo = plainAll;
    for (;;) {
      built = assemble(from, plainTo, leftOutReads, leftOutBy);
      const kept = keptFrom();
      if (workRequestChars(built.request) <= Math.floor(input.limits.maxInputChars / 2) || !kept.length) break;
      from = kept.length > 1 ? kept[1]!.earlier.turn.turnNo : turn.turnNo;
    }
  }
  const chars = workRequestChars(built.request);
  if (chars > input.limits.maxInputChars) {
    throw badRequest('span_too_large', `At most ${input.limits.maxInputChars} characters can be sent in one request of this chat; this message and its attachments are longer`, {
      maxInputChars: input.limits.maxInputChars, requestChars: chars,
    });
  }
  const kept = keptFrom();
  const keptLeftOut = leftOut.filter(l => l.turnNo >= from);
  const keptLeftOutReads = kept.flatMap(n => servedOf(n).filter(r => leftOutReads.has(r.id)).map(r => r.id));
  return {
    request: built.request,
    decisions: {
      historyFrom: kept.length ? kept[0]!.earlier.turn.turnNo : from > 1 ? turn.turnNo : 1,
      historyPlainTo: kept.length ? plainTo : null,
      leftOut: keptLeftOut,
      leftOutReads: keptLeftOutReads,
    },
    noteOnMessage: built.noteOnMessage,
    items: built.items,
  };
}

/** True when a refusal of the rebuild means the request is never send to AI now. */
export const isNeverSend = (error: unknown): boolean =>
  (error instanceof WorkRebuildError && error.reason === 'never_send') || (error instanceof AppError && error.code === 'ai_not_allowed');
