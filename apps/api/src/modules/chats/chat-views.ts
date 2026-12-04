// ADR-0020 §10: reads of Ask POII chats shaped into the contract's views (ChatView, ChatTurnView). Reads only.
//
// Every revision of a chat starts with the one before, byte for byte, so every span of every turn (the message, the
// answer, POII's block) is read from the chat's newest revision: one text per chat, however many turns it holds.
import type { ChatProposalView, ChatTurnItemView, ChatTurnView, ChatView } from '@poii/contracts';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { WITHHELD_ANSWER_NOTE } from '../../ai/disclosure-chat.js';
import { iso } from '../../common/util.js';
import {
  actor, chat, chatMaterial, chatProposal, chatTurn, record, source, sourceRevision, type ChatRow, type ChatTurnRow,
} from '../../db/schema/index.js';
import type { Exec, SourceRow } from '../../db/types.js';
import { unquote } from './chat-text.js';

/**
 * The preview whose items a turn shows: the preview sent (an answer from a provider, step 5), or, for an answer without
 * AI, the turn itself: POII sent nothing, so the items it found and listed are kept under the turn's own id.
 */
export const itemsKeyOf = (turn: Pick<ChatTurnRow, 'id' | 'state' | 'previewId'>): string | null =>
  turn.state === 'answered_without_ai' ? turn.id : turn.state === 'answered' ? turn.previewId : null;

/** The chats' list rows: the chat, its source, how many turns, and who started it. */
export async function toChatViews(exec: Exec, rows: Array<{ chat: ChatRow; source: SourceRow }>): Promise<ChatView[]> {
  if (!rows.length) return [];
  const ids = rows.map(r => r.chat.sourceId);
  const counts = await exec.select({ chatId: chatTurn.chatId, n: count() }).from(chatTurn).where(inArray(chatTurn.chatId, ids)).groupBy(chatTurn.chatId);
  const turnCount = new Map(counts.map(r => [r.chatId, Number(r.n)]));
  const names = await displayNames(exec, rows.map(r => r.chat.createdByActorId));
  return rows.map(({ chat: c, source: s }) => ({
    id: c.sourceId,
    title: s.title,
    scope: { kind: c.scopeKind as ChatView['scope']['kind'], sourceId: c.scopeSourceId },
    createdByActorId: c.createdByActorId,
    createdByDisplayName: names.get(c.createdByActorId) ?? null,
    provider: c.provider as ChatView['provider'],
    tier: c.tier as ChatView['tier'],
    aiAllowed: s.aiAllowed,
    aiAllowedRequested: c.aiAllowedRequested,
    archivedAt: iso(s.archivedAt),
    turnCount: turnCount.get(c.sourceId) ?? 0,
    createdAt: iso(c.createdAt),
    updatedAt: iso(c.updatedAt),
  }));
}

async function displayNames(exec: Exec, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const rows = await exec.select({ id: actor.id, displayName: actor.displayName }).from(actor).where(inArray(actor.id, unique));
  return new Map(rows.map(r => [r.id, r.displayName]));
}

/** The chat's newest revision: every span of every turn is read from it. */
export async function newestText(exec: Exec, chatId: string): Promise<string> {
  const row = (await exec.select({ text: sourceRevision.contentText }).from(sourceRevision)
    .where(eq(sourceRevision.sourceId, chatId)).orderBy(desc(sourceRevision.revisionNo)).limit(1))[0];
  return row?.text ?? '';
}

/** Turns shaped for the person's screen, in the order given. */
export async function toTurnViews(exec: Exec, chatId: string, turns: ChatTurnRow[]): Promise<ChatTurnView[]> {
  if (!turns.length) return [];
  const text = await newestText(exec, chatId);
  const actors = await exec.select({ id: actor.id, kind: actor.kind, displayName: actor.displayName, details: actor.details }).from(actor)
    .where(inArray(actor.id, [...new Set(turns.flatMap(t => [t.askedByActorId, t.answeredByActorId]).filter((id): id is string => !!id))]));
  const actorBy = new Map(actors.map(a => [a.id, a]));
  const turnIds = turns.map(t => t.id);
  // Keys number on across the chat (M9, M10): in their number's order, not as text.
  const materials = await exec.select().from(chatMaterial).where(inArray(chatMaterial.chatTurnId, turnIds))
    .orderBy(asc(chatMaterial.chatTurnId), asc(sql`length(${chatMaterial.itemKey})`), asc(chatMaterial.itemKey));
  const proposals = await exec.select().from(chatProposal).where(inArray(chatProposal.chatTurnId, turnIds))
    .orderBy(asc(chatProposal.chatTurnId), asc(chatProposal.proposalNo));
  const items = await resolveItems(exec, materials);

  return turns.map(turn => {
    const answeredBy = turn.answeredByActorId ? actorBy.get(turn.answeredByActorId) : undefined;
    const details = (answeredBy?.details ?? {}) as Record<string, unknown>;
    const isAi = answeredBy?.kind === 'ai_assistant';
    const key = itemsKeyOf(turn);
    const slice = (start: number | null, end: number | null) => (start !== null && end !== null ? unquote(text.slice(start, end)) : null);
    return {
      turnNo: turn.turnNo,
      state: turn.state as ChatTurnView['state'],
      failureCode: turn.failureCode,
      askedByActorId: turn.askedByActorId,
      askedByDisplayName: actorBy.get(turn.askedByActorId)?.displayName ?? null,
      askedAt: iso(turn.createdAt),
      message: {
        revisionId: turn.messageRevisionId, startChar: turn.messageStartChar, endChar: turn.messageEndChar,
        text: unquote(text.slice(turn.messageStartChar, turn.messageEndChar)),
      },
      answer: turn.answerRevisionId && turn.answeredByActorId && turn.answeredAt
        ? {
          answeredByActorId: turn.answeredByActorId,
          answeredByDisplayName: answeredBy?.displayName ?? null,
          provider: isAi && (details.aiProvider === 'anthropic' || details.aiProvider === 'openai') ? details.aiProvider : null,
          model: isAi && typeof details.aiModel === 'string' ? details.aiModel : null,
          revisionId: turn.answerRevisionId,
          coverage: turn.coverage as NonNullable<ChatTurnView['answer']>['coverage'],
          // ADR-0020 §12 step 5 builds the answers of a provider, with their statements and checked citations; POII's own
          // answers (step 3) have none.
          statements: [],
          poiiText: slice(turn.poiiStartChar, turn.poiiEndChar),
          answeredAt: iso(turn.answeredAt),
        }
        : null,
      proposals: proposals.filter(p => p.chatTurnId === turn.id).map((p): ChatProposalView => ({
        proposalNo: p.proposalNo, kind: p.kind as ChatProposalView['kind'], title: p.title, body: p.body, itemKey: p.itemKey,
        sourceId: p.sourceId, revisionId: p.revisionId, startChar: p.startChar, endChar: p.endChar, recordId: p.recordId,
        proposedByActorId: p.proposedByActorId, proposedAt: iso(p.proposedAt),
      })),
      items: key ? materials.filter(m => m.chatTurnId === turn.id && m.previewId === key).map(m => items.get(m.id)!) : [],
      counts: {
        statementsKept: turn.statementsKept, statementsRemoved: turn.statementsRemoved,
        citationsKept: turn.citationsKept, citationsRemoved: turn.citationsRemoved,
        found: { confirmed: turn.foundConfirmed, replaced: turn.foundReplaced, candidate: turn.foundCandidate, source: turn.foundSource },
        sent: { confirmed: turn.sentConfirmed, replaced: turn.sentReplaced, candidate: turn.sentCandidate, source: turn.sentSource },
        neverSendLeftOut: turn.neverSendLeftOut,
      },
      searchWords: turn.searchWords,
      answerAiAllowed: turn.answerAiAllowed,
      // ADR-0020 §8: a withheld answer stays readable by people, with a note.
      withheldNote: turn.answerRevisionId && !turn.answerAiAllowed ? WITHHELD_ANSWER_NOTE : null,
      previewId: turn.previewId,
      jobId: turn.jobId,
      // ADR-0020 §7: the cost of a turn's call and the chat's running total come with the answer path (step 5).
      cost: null,
    };
  });
}

/** Each material row as an item a reader opens: its title and revision number read now, or unavailable once gone. */
async function resolveItems(exec: Exec, rows: Array<typeof chatMaterial.$inferSelect>): Promise<Map<string, ChatTurnItemView>> {
  const recordIds = [...new Set(rows.map(r => r.recordId).filter((id): id is string => !!id))];
  const revisionIds = [...new Set(rows.map(r => r.revisionId).filter((id): id is string => !!id))];
  const records = recordIds.length
    ? await exec.select({ id: record.id, title: record.title }).from(record).where(inArray(record.id, recordIds))
    : [];
  const revisions = revisionIds.length
    ? await exec.select({ id: sourceRevision.id, sourceId: sourceRevision.sourceId, revisionNo: sourceRevision.revisionNo, title: source.title })
      .from(sourceRevision).innerJoin(source, eq(source.id, sourceRevision.sourceId)).where(inArray(sourceRevision.id, revisionIds))
    : [];
  const recordBy = new Map(records.map(r => [r.id, r]));
  const revisionBy = new Map(revisions.map(r => [r.id, r]));
  const out = new Map<string, ChatTurnItemView>();
  for (const m of rows) {
    const rec = m.recordId ? recordBy.get(m.recordId) : undefined;
    const rev = m.revisionId ? revisionBy.get(m.revisionId) : undefined;
    const live = m.itemKind === 'record' ? !!rec : !!rev && rev.sourceId === m.sourceId;
    out.set(m.id, {
      key: m.itemKey,
      kind: m.itemKind as ChatTurnItemView['kind'],
      label: m.label as ChatTurnItemView['label'],
      recordId: m.recordId,
      recordVersionNo: m.recordVersionNo,
      sourceId: m.sourceId,
      revisionId: m.revisionId,
      startChar: m.startChar,
      endChar: m.endChar,
      revisionNo: live && rev ? rev.revisionNo : null,
      title: live ? (rec?.title ?? rev?.title ?? null) : null,
      available: live,
    });
  }
  return out;
}

/**
 * The chat rows with their sources, only where the source is of kind `chat`. ADR-0020 §1: a chat's id is the id of its
 * source, of kind `chat`; no database check says so, so every read and write of a chat goes through this join, and a
 * chat row naming a source of any other kind (only a hand-made backup could hold one) is never served or written to.
 */
export function chatWithSource(exec: Exec) {
  return exec.select({ chat, source }).from(chat).innerJoin(source, and(eq(source.id, chat.sourceId), eq(source.kind, 'chat'), eq(source.workspaceId, chat.workspaceId)));
}
