// ADR-0020 §10: reads of Ask POII chats shaped into the contract's views (ChatView, ChatTurnView). Reads only.
//
// Every revision of a chat starts with the one before, byte for byte, so every span of every turn (the message, the
// answer, POII's block) is read from the chat's newest revision: one text per chat, however many turns it holds.
import type {
  AiReplyCost, ChatCitationView, ChatProposalView, ChatStatementView, ChatTurnItemView, ChatTurnView, ChatTurnWorkView, ChatView, Place,
} from '@poii/contracts';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { statementsOfBlock } from '../../ai/ask-answer.js';
import { strongestWorkLabel, workStatementsOfBlock } from '../../ai/work-answer-check.js';
import { WITHHELD_ANSWER_NOTE } from '../../ai/disclosure-chat.js';
import { microToUsd } from '../../ai/pricing.js';
import { loadRevisionMaps, placesIn } from '../../common/revision-maps.js';
import { iso } from '../../common/util.js';
import {
  actor, chat, chatCitation, chatMaterial, chatProposal, chatTurn, record, source, sourceRevision, type ChatCitationRow, type ChatRow,
  type ChatTurnRow,
} from '../../db/schema/index.js';
import type { Exec, SourceRow } from '../../db/types.js';
import { placeOf } from '../../domain/place.js';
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
    mode: c.mode as ChatView['mode'],
    turnLimitUsd: c.turnLimitMicroUsd === null ? null : microToUsd(c.turnLimitMicroUsd),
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

/**
 * Turns shaped for the person's screen, in the order given. `costs` (ai/ask-cost.ts turnCosts) gives the cost of each
 * turn sent with AI by its preview id, with the chat's running total. `work` (ai/work-read-list.ts turnWorkViews) gives
 * the rounds, reads and items of each turn of "Work with a model" sent with AI, by turn id (ADR-0024 §11).
 */
export async function toTurnViews(
  exec: Exec, chatId: string, turns: ChatTurnRow[], costs: ReadonlyMap<string, AiReplyCost> = new Map(),
  work: ReadonlyMap<string, { view: ChatTurnWorkView; items: ChatTurnItemView[] }> = new Map(),
): Promise<ChatTurnView[]> {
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
  const citationRows = await exec.select().from(chatCitation).where(inArray(chatCitation.chatTurnId, turnIds))
    .orderBy(asc(chatCitation.chatTurnId), asc(chatCitation.statementNo), asc(chatCitation.citationNo));
  const citations = await resolveCitations(exec, citationRows);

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
          // ADR-0020 §4: the kept statements of a provider's answer, in its words, with their checked citations; POII's
          // own answers have none. ADR-0024 §9: a statement of the model's own has its basis and no citation.
          statements: statementsOf(turn, slice(turn.answerStartChar, turn.answerEndChar), citationRows, citations),
          poiiText: slice(turn.poiiStartChar, turn.poiiEndChar),
          answeredAt: iso(turn.answeredAt),
        }
        : null,
      proposals: proposals.filter(p => p.chatTurnId === turn.id).map((p): ChatProposalView => ({
        proposalNo: p.proposalNo, kind: p.kind as ChatProposalView['kind'], title: p.title, body: p.body, itemKey: p.itemKey,
        sourceId: p.sourceId, revisionId: p.revisionId, startChar: p.startChar, endChar: p.endChar, recordId: p.recordId,
        proposedByActorId: p.proposedByActorId, proposedAt: iso(p.proposedAt),
      })),
      items: work.get(turn.id)?.items ?? (key ? materials.filter(m => m.chatTurnId === turn.id && m.previewId === key).map(m => items.get(m.id)!) : []),
      counts: {
        statementsKept: turn.statementsKept, statementsModel: turn.statementsModel, statementsRemoved: turn.statementsRemoved,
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
      // ADR-0020 §7: the cost of the turn's call, with the chat's running total; null for a turn sent without AI.
      cost: turn.previewId ? costs.get(turn.previewId) ?? null : null,
      work: work.get(turn.id)?.view ?? null,
    };
  });
}

/**
 * The statements of an answer from a provider: its answer block (each statement on its own line with its keys, or, for
 * one of the model's own, after "(From the model)") with the checked citations stored for it. The stored rows say which
 * statements are cited; a turn with no statement of the model's own reads as the first mode's. A block that does not
 * hold the turn's kept statements (it cannot happen: both are written together) shows none rather than mismatched ones.
 */
function statementsOf(
  turn: ChatTurnRow, block: string | null, rows: ChatCitationRow[], citations: ReadonlyMap<string, ChatCitationView>,
): ChatStatementView[] {
  if (block === null || !turn.statementsKept) return [];
  const ownOf = (no: number) => rows.filter(r => r.chatTurnId === turn.id && r.statementNo === no).map(r => citations.get(r.id)!);
  const cited = Array.from({ length: turn.statementsKept }, (_, i) => ownOf(i + 1).length > 0);
  if (cited.filter(c => !c).length !== turn.statementsModel) return [];
  const parsed = turn.statementsModel
    ? workStatementsOfBlock(block, cited)
    : statementsOfBlock(block, turn.statementsKept)?.map(st => ({ ...st, basis: 'records' as const }));
  if (!parsed) return [];
  return parsed.map((statement, i): ChatStatementView => {
    const own = ownOf(i + 1);
    return statement.basis === 'model'
      ? { statementNo: i + 1, text: statement.text, basis: 'model', label: null, citations: [] }
      : { statementNo: i + 1, text: statement.text, basis: 'records', label: strongestWorkLabel(own.map(c => c.label)), citations: own };
  });
}

/**
 * Each checked citation as a reader opens it: a passage with its source's title, its revision number and its quote read
 * from the revision at the place (null once the revision is gone); a record with its title read now. A record citation
 * keeps no characters, only the quote's sha256, so its quote is null: the record opens at the version cited.
 * ADR-0025 §3: a passage of a file also names where it lies in the file (`place`), worked out from the revision's map,
 * which never changes, as a locator's is; a text source (and a chat) has no map and its citation no `place` at all.
 */
async function resolveCitations(exec: Exec, rows: ChatCitationRow[]): Promise<Map<string, ChatCitationView>> {
  const recordIds = [...new Set(rows.map(r => r.recordId).filter((id): id is string => !!id))];
  const revisionIds = [...new Set(rows.map(r => r.revisionId).filter((id): id is string => !!id))];
  const records = recordIds.length
    ? await exec.select({ id: record.id, title: record.title }).from(record).where(inArray(record.id, recordIds))
    : [];
  const revisions = revisionIds.length
    ? await exec.select({
      id: sourceRevision.id, sourceId: sourceRevision.sourceId, revisionNo: sourceRevision.revisionNo, title: source.title, text: sourceRevision.contentText,
    }).from(sourceRevision).innerJoin(source, eq(source.id, sourceRevision.sourceId)).where(inArray(sourceRevision.id, revisionIds))
    : [];
  const maps = await loadRevisionMaps(exec, revisions.map(r => r.id));
  const recordBy = new Map(records.map(r => [r.id, r]));
  const revisionBy = new Map(revisions.map(r => [r.id, r]));
  const out = new Map<string, ChatCitationView>();
  for (const c of rows) {
    const rec = c.recordId ? recordBy.get(c.recordId) : undefined;
    const rev = c.revisionId ? revisionBy.get(c.revisionId) : undefined;
    const live = c.recordId ? !!rec : !!rev && rev.sourceId === c.sourceId;
    const quote = live && rev && c.startChar !== null && c.endChar !== null ? rev.text.slice(c.startChar, c.endChar) : null;
    const map = !c.recordId && live && rev ? maps.get(rev.id) : undefined;
    const place = map && c.startChar !== null && c.endChar !== null ? placeOf(map, rev!.text, c.startChar, c.endChar) : null;
    out.set(c.id, {
      citationNo: c.citationNo,
      itemKey: c.itemKey,
      label: c.label as ChatCitationView['label'],
      recordId: c.recordId,
      recordVersionNo: c.recordVersionNo,
      sourceId: c.sourceId,
      revisionId: c.revisionId,
      revisionNo: live && rev ? rev.revisionNo : null,
      startChar: c.startChar,
      endChar: c.endChar,
      title: live ? (rec?.title ?? rev?.title ?? null) : null,
      quote,
      available: live,
      ...(place ? { place } : {}),
    });
  }
  return out;
}

/** What resolveItems reads of a material row (a read of a file of "Work with a model" is shaped the same way). */
type ItemRow = Pick<typeof chatMaterial.$inferSelect,
  'id' | 'itemKey' | 'itemKind' | 'label' | 'recordId' | 'recordVersionNo' | 'sourceId' | 'revisionId' | 'startChar' | 'endChar'>;

/**
 * Each material row as an item a reader opens: its title and revision number read now, or unavailable once gone. ADR-0025
 * §3: a passage of a file also names where it lies in the file (`place`), from the revision's map, as a citation does.
 */
export async function resolveItems(exec: Exec, rows: ItemRow[]): Promise<Map<string, ChatTurnItemView>> {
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
  const places = await itemPlaces(exec, rows.filter(m => {
    const rev = m.itemKind === 'passage' && m.revisionId ? revisionBy.get(m.revisionId) : undefined;
    return !!rev && rev.sourceId === m.sourceId;
  }));
  const out = new Map<string, ChatTurnItemView>();
  for (const m of rows) {
    const rec = m.recordId ? recordBy.get(m.recordId) : undefined;
    const rev = m.revisionId ? revisionBy.get(m.revisionId) : undefined;
    const live = m.itemKind === 'record' ? !!rec : !!rev && rev.sourceId === m.sourceId;
    const place = places.get(m.id);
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
      ...(place ? { place } : {}),
    });
  }
  return out;
}

/**
 * The places of the passage items that lie in files, by material row id: one query for the maps, and for each file at
 * most one read of as much of its text as a sheet's cells or a paragraph's number need (placesIn). Text sources and
 * chats have no map and cost no read.
 */
async function itemPlaces(exec: Exec, passages: ItemRow[]): Promise<Map<string, Place>> {
  const out = new Map<string, Place>();
  const spans = passages.filter(m => m.revisionId && m.startChar !== null && m.endChar !== null);
  const maps = await loadRevisionMaps(exec, spans.map(m => m.revisionId!));
  for (const [revisionId, map] of maps) {
    const inFile = spans.filter(m => m.revisionId === revisionId);
    const found = await placesIn(exec, revisionId, map, inFile.map(m => ({ startChar: m.startChar!, endChar: m.endChar! })));
    inFile.forEach((m, i) => {
      if (found[i]) out.set(m.id, found[i]);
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

/**
 * When a chat was last used (`ChatView.lastUsedAt`, ADR-0023 §9 item 2): the newest moment one of its turns was asked
 * (`chat_turn.created_at`) or answered (`answered_at`); when it has no turn, when it was started. Read from the turns,
 * not from `chat.updated_at`, which also moves when the chat is renamed, its model chosen or its never-send flag changed
 * (a rule or another person can do that). One lookup per chat on `chat_turn_no_unique` (chat_id, turn_no): at most 50 turns.
 */
export const chatLastUsedAt = () => sql<Date>`greatest(${chat.createdAt}, (select max(coalesce(t.answered_at, t.created_at)) from chat_turn t where t.chat_id = ${chat.sourceId}))`
  .mapWith(chat.createdAt);

/** chatWithSource, with when each chat was last used (`chatLastUsedAt`). */
export function chatWithSourceAndLastUse(exec: Exec) {
  return exec.select({ chat, source, lastUsedAt: chatLastUsedAt() }).from(chat)
    .innerJoin(source, and(eq(source.id, chat.sourceId), eq(source.kind, 'chat'), eq(source.workspaceId, chat.workspaceId)));
}
