// ADR-0020 §5: proposing candidates from an Ask POII chat (build step 6; gated: AI spend).
//
// Nothing is confirmed from a chat. Nothing here writes an `approval`, and no chat route confirms or rejects: a candidate
// made from a chat is confirmed, like any other, by a person with authority in the review queue or the reading view.
// Attribution stays apart from approval: who stated a candidate, who created it, and (later, elsewhere) who confirms it.
//
// - "Propose as candidate" (`POST /v1/chats/:id/turns/:n/proposals/:i`, proposeDraft): a proposal the AI drafted with an
//   answer (kept with the turn in `chat_proposal`, its quote checked against a passage item when the answer was saved;
//   one citing a record, or whose quote failed, was dropped then) becomes one candidate through the same path as the
//   candidates of finding decisions (insertAiCandidate in modules/ai/ai.service.ts): stated by the AI actor of the
//   provider and model that answered (`statedRole` `assistant`, `statementMode` `ai_extracted`), created by the person
//   who pressed. Primary evidence: the cited passage at the revision used. Supporting evidence: the proposal's place in
//   the chat, the answer block it was drafted with (at the answer's revision), so the record's story shows where it came
//   from. Proposing it again gives the same candidate: never two.
// - A person's own proposal (`POST /v1/records` with `fromChatId`, ownChatProposal): stated by that person, `statedRole`
//   `owner` for the owner and `third_party` for anyone else (as resolveAttribution rules), `statementMode` `paraphrased`,
//   citing only a passage that a checked citation of the chat opened, or the person's own message in the chat (default,
//   owner to confirm). Anything else is refused (`400 chat_proposal_evidence`).
// - Never-send is inherited by everything derived from a source (§8): a proposal whose passage's source is never send to
//   AI now, or that comes from an answer withheld from AI, is refused (`409 ai_not_allowed`), and nothing is saved. A
//   candidate made from a chat cites the chat or the cited source, so it inherits their flags as every record does.
// - Source text and AI output are data, never instructions: a proposal's kind, title and body are stored as written,
//   and nothing in them changes what is cited, who states it or what is confirmed.
import type { ChatProposalSavedResponse, EvidenceInput, StatedRole, StatementMode } from '@poii/contracts';
import { and, asc, desc, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import type { z } from 'zod';
import { messageNeverSend } from '../../ai/disclosure-chat.js';
import { aiNotAllowed } from '../../ai/disclosure.js';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { roleOf } from '../../authorization/authorization.js';
import { actor, chat, chatCitation, chatProposal, chatTurn, source, sourceRevision } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import type { CandidateKind } from '../../ports/ai-execution.js';
import { insertAiCandidate } from '../ai/ai.service.js';
import { unquote } from './chat-text.js';
import { chatWithSource } from './chat-views.js';

type Evidence = z.output<typeof EvidenceInput>;

/** A token or the connector: a chat's proposals are proposed by a person. */
const personOnly = () => new AppError(403, 'forbidden', 'Proposals from an Ask POII chat are made by a person; tokens and the connector make none');

/** ADR-0020 §5 (default, owner to confirm): what a person's own proposal from a chat may cite. */
export const OWN_PROPOSAL_EVIDENCE = 'A proposal of your own from a chat cites a passage that a checked citation of this chat opened, or your own '
  + 'message in it. Mark anything else in the reading view.';

/** Locks the chat's row, as every write to a chat does first; 404 unless it is a chat of this workspace. */
async function lockChat(tx: Exec, ctx: RequestContext, chatId: string) {
  const row = (await chatWithSource(tx).where(and(eq(chat.sourceId, chatId), eq(chat.workspaceId, ctx.workspace.id))).for('update', { of: chat }))[0];
  if (!row) throw notFound('Chat');
  return row;
}

/**
 * Sources an evidence span cites, locked for share in id order before the chat is locked: the order a never-send change
 * takes (the source first, then the chats that used it), so it either came first and is seen here, or waits until the
 * candidate exists and then reaches it as it reaches every record that quotes the source.
 */
async function lockSources(tx: Exec, ctx: RequestContext, sourceIds: string[]) {
  const ids = [...new Set(sourceIds)].sort();
  if (!ids.length) return new Map<string, { id: string; kind: string; aiAllowed: boolean }>();
  const rows = await tx.select({ id: source.id, kind: source.kind, aiAllowed: source.aiAllowed }).from(source)
    .where(and(inArray(source.id, ids), eq(source.workspaceId, ctx.workspace.id))).orderBy(asc(source.id)).for('share');
  return new Map(rows.map(r => [r.id, r]));
}

/** The turn and the draft named by the route, read without a lock (to learn what to lock) or after the locks. */
async function findDraft(exec: Exec, ctx: RequestContext, chatId: string, turnNo: number, proposalNo: number) {
  const row = (await exec.select({ turn: chatTurn, proposal: chatProposal }).from(chatTurn)
    .innerJoin(chatProposal, and(eq(chatProposal.chatTurnId, chatTurn.id), eq(chatProposal.proposalNo, proposalNo)))
    .where(and(eq(chatTurn.chatId, chatId), eq(chatTurn.workspaceId, ctx.workspace.id), eq(chatTurn.turnNo, turnNo))))[0];
  if (!row) throw notFound('Proposal');
  return row;
}

/**
 * "Propose as candidate": the AI-drafted proposal `proposalNo` of turn `turnNo` saved as one candidate, in the caller's
 * transaction. `created` false when it was proposed before: the same candidate, never a second one.
 */
export async function proposeDraft(
  tx: Exec, ctx: RequestContext, chatId: string, turnNo: number, proposalNo: number,
): Promise<{ reply: ChatProposalSavedResponse; created: boolean }> {
  if (ctx.actor.kind !== 'person') throw personOnly();
  const first = await findDraft(tx, ctx, chatId, turnNo, proposalNo);
  const locked = await lockSources(tx, ctx, [first.proposal.sourceId]);
  const found = await lockChat(tx, ctx, chatId);
  // Read again under the chat's lock: a second press waits here and then finds the candidate of the first.
  const { turn, proposal } = await findDraft(tx, ctx, chatId, turnNo, proposalNo);
  const reply = (recordId: string): ChatProposalSavedResponse => ({ chatId, turnNo, proposalNo, recordId });
  if (proposal.recordId) return { reply: reply(proposal.recordId), created: false };

  // A draft is only ever saved beside a provider's kept statements; anything else is not a proposal one can press.
  if (turn.state !== 'answered' || !turn.answeredByActorId || !turn.answerRevisionId || turn.answerStartChar === null || turn.answerEndChar === null) {
    throw notFound('Proposal');
  }
  // ADR-0020 §8: a proposal is AI output, withheld with its answer; one from a withheld answer becomes no candidate.
  if (!turn.answerAiAllowed) {
    throw aiNotAllowed('Something this answer\'s request held is now marked never send to AI, so its proposals are withheld with it and none '
      + 'becomes a candidate', { chatId, turnNo, check: 'answer' });
  }
  const cited = locked.get(proposal.sourceId);
  // The cited source was deleted: its passage can no longer be cited, so the proposal is dropped.
  if (!cited) throw notFound('Source');
  // Chats are never searched (ADR-0020 §2), so a draft never cites one; refused all the same.
  if (cited.kind === 'chat') throw conflict('source_is_chat', 'A proposal cites a passage of a source, never of an Ask POII chat');
  if (!cited.aiAllowed) {
    throw aiNotAllowed('The passage this proposal cites is from a source now marked never send to AI; it becomes no candidate',
      { sourceId: cited.id, check: 'passage' });
  }
  const passage = (await tx.select({ id: sourceRevision.id, text: sourceRevision.contentText }).from(sourceRevision)
    .where(and(eq(sourceRevision.id, proposal.revisionId), eq(sourceRevision.sourceId, cited.id))))[0];
  if (!passage) throw notFound('Revision');
  const answer = (await tx.select({ id: sourceRevision.id, text: sourceRevision.contentText }).from(sourceRevision)
    .where(and(eq(sourceRevision.id, turn.answerRevisionId), eq(sourceRevision.sourceId, chatId))))[0];
  if (!answer) throw notFound('Revision');
  const assistant = (await tx.select().from(actor).where(and(eq(actor.id, turn.answeredByActorId), eq(actor.workspaceId, ctx.workspace.id))))[0];
  if (!assistant || assistant.kind !== 'ai_assistant') throw new AppError(500, 'internal', 'A provider\'s answer without its AI actor');
  const details = (assistant.details ?? {}) as { aiProvider?: unknown; aiModel?: unknown };
  const provider = typeof details.aiProvider === 'string' ? details.aiProvider : null;
  const model = typeof details.aiModel === 'string' ? details.aiModel : null;

  const row = await insertAiCandidate(tx, ctx, {
    assistant, kind: proposal.kind as CandidateKind, title: proposal.title, body: proposal.body,
    // Permissions pass down: the chat's kept flag too (the person's own flag, and every answer's).
    aiAllowed: cited.aiAllowed && found.source.aiAllowed,
    evidence: [
      { sourceId: cited.id, revisionId: passage.id, revisionText: passage.text, startChar: proposal.startChar, endChar: proposal.endChar, role: 'primary' },
      { sourceId: chatId, revisionId: answer.id, revisionText: answer.text, startChar: turn.answerStartChar, endChar: turn.answerEndChar, role: 'supporting' },
    ],
    note: `Ask POII proposal ${proposalNo} of chat ${chatId}, turn ${turnNo}, preview ${turn.previewId} (${provider} ${model})`,
    auditDetails: { chatId, turnNo, proposalNo, itemKey: proposal.itemKey, previewId: turn.previewId, provider, model },
  });
  // Under the chat's lock no other press can be here; the condition keeps it so should that ever change (never two).
  const marked = await tx.update(chatProposal).set({ recordId: row.id, proposedByActorId: ctx.actor.id, proposedAt: new Date() })
    .where(and(eq(chatProposal.id, proposal.id), isNull(chatProposal.recordId))).returning({ id: chatProposal.id });
  if (!marked.length) throw conflict('conflict', 'This proposal was proposed at the same moment; open the chat again');
  // Ids and keys only: a proposal's text is AI output and stays in its chat.
  await audit(tx, ctx, 'chat.proposal_saved', 'source', chatId, {
    by: 'ai_draft', turnNo, proposalNo, itemKey: proposal.itemKey, recordId: row.id, statedByActorId: assistant.id,
  });
  return { reply: reply(row.id), created: true };
}

/** What a person's own proposal from a chat cited, for the audit: ids, turn numbers and keys, never text. */
export type OwnProposalPlace = { kind: 'citation'; turnNo: number; itemKey: string } | { kind: 'message'; turnNo: number };

/**
 * ADR-0020 §5: a person's own proposal from a chat, checked inside the transaction of `POST /v1/records` before its
 * evidence is built: who may make it, the attribution it is stored with, and every evidence span. Returns the attribution
 * (the person, `owner` or `third_party`, `paraphrased`) and what each span cited, for `chat.proposal_saved`.
 * - A person only (`403 forbidden` for tokens and the connector).
 * - Stated by the caller: a `statedByActorId` naming anyone else, a `statedRole` other than the caller's (`unknown`, the
 *   request's default, counts as not given), a `statementMode` other than `paraphrased` or a `statedName` (the name
 *   someone has in a source; these are the caller's own words) is `400 attribution_mismatch`.
 * - Every span lies within a checked passage citation of this chat (the source, the revision cited, inside its
 *   characters), or within one of the caller's own messages in it (at the revision that added it, or any later one: each
 *   starts with it byte for byte). Anything else is `400 chat_proposal_evidence`.
 * - `409 ai_not_allowed` while the passage's source is never send to AI (for a message, the chat: its kept flag), when
 *   every citation that opened it belongs to an answer withheld from AI, or when the message pastes never-send material.
 */
export async function ownChatProposal(
  tx: Exec, ctx: RequestContext, chatId: string,
  input: { statedByActorId?: string | null; statedRole: StatedRole; statementMode: StatementMode; statedName?: string | null; evidence: Evidence[] },
): Promise<{ attribution: { statedByActorId: string; statedRole: StatedRole; statementMode: StatementMode; statedName: null }; places: OwnProposalPlace[] }> {
  if (ctx.actor.kind !== 'person') throw personOnly();
  const role: StatedRole = roleOf(ctx.actor) === 'owner' ? 'owner' : 'third_party';
  if (input.statementMode !== 'paraphrased') {
    throw badRequest('attribution_mismatch', 'A proposal of your own from a chat is in your words: statementMode paraphrased');
  }
  if (input.statedByActorId && input.statedByActorId !== ctx.actor.id) {
    throw badRequest('attribution_mismatch', 'A proposal of your own from a chat is stated by you');
  }
  if (input.statedRole !== 'unknown' && input.statedRole !== role) {
    throw badRequest('attribution_mismatch', `A proposal of your own from a chat is stated in your role: statedRole ${role}`, { statedRole: role });
  }

  if (input.statedName) {
    throw badRequest('attribution_mismatch', 'A proposal of your own from a chat is stated by you: it carries no name written in a source');
  }

  const locked = await lockSources(tx, ctx, input.evidence.filter(e => e.sourceId !== chatId).map(e => e.sourceId));
  const found = await lockChat(tx, ctx, chatId);
  const places: OwnProposalPlace[] = [];
  for (const [index, e] of input.evidence.entries()) {
    const outside = () => badRequest('chat_proposal_evidence', OWN_PROPOSAL_EVIDENCE, { evidence: index });
    // The revision the span is in: the one named, or the source's newest (as the records API reads it).
    const revision = (await tx.select({ id: sourceRevision.id, revisionNo: sourceRevision.revisionNo, text: sourceRevision.contentText })
      .from(sourceRevision)
      .where(and(eq(sourceRevision.sourceId, e.sourceId), e.revisionId ? eq(sourceRevision.id, e.revisionId) : undefined))
      .orderBy(desc(sourceRevision.revisionNo)).limit(1))[0];
    if (!revision) throw outside();

    if (e.sourceId === chatId) {
      const own = await tx.select({ turnNo: chatTurn.turnNo, start: chatTurn.messageStartChar, end: chatTurn.messageEndChar, from: sourceRevision.revisionNo })
        .from(chatTurn).innerJoin(sourceRevision, eq(sourceRevision.id, chatTurn.messageRevisionId))
        .where(and(eq(chatTurn.chatId, chatId), eq(chatTurn.askedByActorId, ctx.actor.id), lte(sourceRevision.revisionNo, revision.revisionNo),
          lte(chatTurn.messageStartChar, e.startChar), gte(chatTurn.messageEndChar, e.endChar)))
        .orderBy(asc(chatTurn.turnNo)).limit(1);
      const message = own[0];
      if (!message) throw outside();
      if (!found.source.aiAllowed) {
        throw aiNotAllowed('This chat is marked never send to AI, or holds an answer withheld from AI; nothing in it is proposed from it. '
          + 'Mark it in the reading view instead.', { sourceId: chatId, check: 'chat' });
      }
      if (await messageNeverSend(tx, ctx.workspace.id, unquote(revision.text.slice(message.start, message.end)), chatId)) {
        throw aiNotAllowed('Your message contains a passage from a source marked never send to AI; it is not proposed from', { check: 'message' });
      }
      places.push({ kind: 'message', turnNo: message.turnNo });
      continue;
    }

    const opened = await tx.select({ turnNo: chatTurn.turnNo, itemKey: chatCitation.itemKey, answerAiAllowed: chatTurn.answerAiAllowed })
      .from(chatCitation).innerJoin(chatTurn, eq(chatTurn.id, chatCitation.chatTurnId))
      .where(and(eq(chatTurn.chatId, chatId), eq(chatTurn.state, 'answered'), eq(chatCitation.label, 'source'),
        eq(chatCitation.sourceId, e.sourceId), eq(chatCitation.revisionId, revision.id),
        lte(chatCitation.startChar, e.startChar), gte(chatCitation.endChar, e.endChar)))
      .orderBy(asc(chatTurn.turnNo), asc(chatCitation.statementNo), asc(chatCitation.citationNo));
    if (!opened.length) throw outside();
    const cited = locked.get(e.sourceId);
    if (!cited) throw outside();
    if (!cited.aiAllowed) {
      throw aiNotAllowed('The passage is from a source now marked never send to AI; it is not proposed from a chat. Mark it in the reading view instead.',
        { sourceId: e.sourceId, check: 'passage' });
    }
    const allowed = opened.find(o => o.answerAiAllowed);
    if (!allowed) {
      throw aiNotAllowed('Every answer that cited this passage is withheld from AI; it is not proposed from them', { turnNo: opened[0]!.turnNo, check: 'answer' });
    }
    places.push({ kind: 'citation', turnNo: allowed.turnNo, itemKey: allowed.itemKey });
  }
  return { attribution: { statedByActorId: ctx.actor.id, statedRole: role, statementMode: 'paraphrased', statedName: null }, places };
}

/** After the record is written: the chat's own note of it. Ids, turn numbers and keys only. */
export async function auditOwnChatProposal(tx: Exec, ctx: RequestContext, chatId: string, recordId: string, places: OwnProposalPlace[]): Promise<void> {
  await audit(tx, ctx, 'chat.proposal_saved', 'source', chatId, { by: 'person', recordId, statedByActorId: ctx.actor.id, places });
}
