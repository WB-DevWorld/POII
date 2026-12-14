// ADR-0019 (release one, step 6): AI consent modes. A consent (`ai_consent`; "an approval" on screen) is a person's own
// permission to send to one provider and spend within a stated scope without being asked each time: `once` for one
// source, `standing` for the whole workspace. It is to send and to spend, never to confirm a record; it adds no
// capability, and never-send material is never covered by one (disclosure runs on every request, in every mode).
//
// This file holds the rules every send under a consent passes, in the order of ADR-0019 §5:
//   1. consentInForce: the caller's own consent, given in their current membership, not ended, not expired
//      (409 consent_required: `unknown`, `ended` with its end reason, `expired`); read again under the provider's lock
//      in the transaction that reserves, so a withdrawal committed before it stops the request;
//   3. checkScope: task, provider, tier, the tier's model, the price version and the subject, all but the ceiling
//      (409 consent_out_of_scope with `details.reason`); for an Ask POII turn (ADR-0020 §7) the subject is the chat, and
//      its material must lie within the chat's scope;
//   5. checkCeiling: inside the reservation, after the caps (caps.ts reserve): what the consent has spent and reserved
//      (its ledger rows) plus this request's upper estimate. A ceiling never lets AI past a cap.
// It also ends a source's consents when the source becomes never-send or is deleted (sources.service.ts), and computes
// `perRequestMaxUsd`, the most one request of a task can cost at a model within POII's limits, through pricing.ts.
// ADR-0021 §8: a `run` consent (an organising run's own approval, mode `once`, its subject the run's job) covers only the
// requests that job makes, for the sources on the list the job was given when it was approved.
import type { AiConsentCost, AiConsentEndReason, AiConsentRenewal, AiConsentRequiredReason, AiConsentScopeReason, AiConsentState } from '@poii/contracts';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { audit } from '../common/audit.js';
import { AppError } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import { aiConsent, aiUsage, folder, job, recordEvidence, workspaceMember, type AiConsentRow } from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import { scopeWidened } from '../modules/chats/chat-work.js';
import type { AiLedgerTask, AiProviderName, AiTask, AiTier } from '../ports/ai-execution.js';
import { MAX_CONTEXT_RECORDS } from './disclosure.js';
import { organiseMaxInputTokensEstimate } from './organise.js';
import { estimateInputTokens, microToUsd, PRICE_VERSION, reservationMicroUsd, type ModelPrice } from './pricing.js';
import { buildPrompt, CONTEXT_BODY_CHARS, INSTRUCTIONS_VERSION } from './prompt.js';
import { scopeVersion } from './work-reads.js';

export type ConsentRow = AiConsentRow;
export type ConsentMode = 'once' | 'standing';
/** One task a consent covers, at one tier, with that tier's model when it was given. */
export interface ConsentTask {
  task: AiLedgerTask;
  tier: AiTier;
  model: string;
  /**
   * ADR-0024 §3, task `work` under a `once` consent on a chat: the chat's turn limit when it was given. A turn whose
   * limit is higher is outside it (`scope`). Absent for every other task.
   */
  turnLimitMicroUsd?: number;
}

export const consentTasks = (row: Pick<ConsentRow, 'tasks'>): ConsentTask[] => row.tasks as ConsentTask[];

/** `ended` once it has an end; otherwise `expired` from `expires_at` on. Expiry needs no write and is not an event. */
export function consentState(row: Pick<ConsentRow, 'endedAt' | 'expiresAt'>, now: Date): AiConsentState {
  if (row.endedAt) return 'ended';
  return row.expiresAt.getTime() <= now.getTime() ? 'expired' : 'in_force';
}

const REQUIRED_WORDS: Record<AiConsentRequiredReason, string> = {
  unknown: 'There is no approval of yours with this id in this workspace',
  ended: 'This approval has ended',
  expired: 'This approval has expired',
};

/** 409 consent_required: no consent of the caller's in force. `details.reason` is `unknown`, `ended` or `expired`. */
export function consentRequired(reason: AiConsentRequiredReason, consentId: string, extra: Record<string, unknown> = {}): AppError {
  return new AppError(409, 'consent_required', `${REQUIRED_WORDS[reason]}. Nothing was sent; approve again, or ask every time instead.`, {
    reason, consentId, ...extra,
  });
}

const SCOPE_WORDS: Record<AiConsentScopeReason, string> = {
  task: 'it asks for a task the approval does not name',
  provider: 'it goes to another provider',
  tier: 'it uses a model tier the approval does not name',
  model: 'the model of that tier changed in the settings since the approval',
  price_version: 'the AI prices changed since the approval',
  subject: 'it includes material outside what the approval covers',
  ceiling: 'it would pass the approval’s spending limit',
  // ADR-0024 §3: raised only for chats that work with a model, from ADR-0024 §15 PR 4 on.
  scope: 'the chat may now read more than when you approved, or its limit per question was raised',
};

/** 409 consent_out_of_scope: the request is outside the consent's scope. `details.reason` names which part (ADR-0019 §2). */
export function consentOutOfScope(reason: AiConsentScopeReason, consentId: string, extra: Record<string, unknown> = {}): AppError {
  return new AppError(409, 'consent_out_of_scope', `This request is outside your approval: ${SCOPE_WORDS[reason]}. Nothing was sent; approve again with the scope it needs.`, {
    reason, consentId, ...extra,
  });
}

/**
 * True when the consent was given in the person's current membership (ADR-0016 §3: a person removed and invited again
 * starts with none). Consents are a person's own act: any other actor has none.
 */
async function givenInCurrentMembership(exec: Exec, ctx: RequestContext, row: ConsentRow): Promise<boolean> {
  if (ctx.actor.kind !== 'person') return false;
  const member = (await exec.select({ joinedAt: workspaceMember.joinedAt, removedAt: workspaceMember.removedAt }).from(workspaceMember)
    .where(and(eq(workspaceMember.workspaceId, ctx.workspace.id), eq(workspaceMember.actorId, ctx.actor.id))).limit(1))[0];
  return !!member && !member.removedAt && row.createdAt.getTime() >= member.joinedAt.getTime();
}

/**
 * ADR-0019 §5 step 1, and again under the provider's lock: the consent the caller names, when it is their own, given in
 * their current membership, and in force. Another person's id, or one from an earlier membership, is `unknown`: an id
 * reveals nothing.
 */
export async function consentInForce(exec: Exec, ctx: RequestContext, consentId: string, now: Date): Promise<ConsentRow> {
  const row = (await exec.select().from(aiConsent).where(and(
    eq(aiConsent.id, consentId), eq(aiConsent.workspaceId, ctx.workspace.id), eq(aiConsent.grantedByActorId, ctx.actor.id),
  )))[0];
  if (!row || !(await givenInCurrentMembership(exec, ctx, row))) throw consentRequired('unknown', consentId);
  if (row.endedAt) throw consentRequired('ended', consentId, { endReason: row.endReason, endedAt: row.endedAt.toISOString() });
  if (row.expiresAt.getTime() <= now.getTime()) throw consentRequired('expired', consentId, { expiredAt: row.expiresAt.toISOString() });
  return row;
}

/** What a request asks for, as the scope check sees it. `model` is the tier's model in the settings now. */
export interface ScopeRequest {
  provider: AiProviderName;
  task: AiLedgerTask;
  tier: AiTier;
  model: string;
  /** The source the request works on; for an Ask POII turn, the chat (its id is its source's). */
  sourceId: string;
  recordIds: string[];
  /**
   * ADR-0020 §7, an Ask POII turn: the chat's scope and the sources of the passages its request sends (`recordIds` are the
   * records it sends). Absent for every other task.
   */
  chat?: { scopeKind: 'workspace' | 'source'; scopeSourceId: string | null; passageSourceIds: string[] };
  /**
   * ADR-0024 §3, a turn of "Work with a model": the chat's scope version the turn reads within and the chat's turn limit.
   * The subject is the chat; what each read may reach is checked per read (work-reads.ts), not here.
   */
  work?: { scopeVersionNo: number; scopeSha256: string; turnLimitMicroUsd: number };
  /** ADR-0021 §9: the organising run's job making this request, when a run makes it. */
  runJobId?: string | null;
}

/** ADR-0021 §9: the sources on an organising run's list, fixed when the run started (its job's payload). */
export async function runSourceIds(exec: Exec, workspaceId: string, jobId: string): Promise<string[]> {
  const row = (await exec.select({ payload: job.payload }).from(job).where(and(eq(job.id, jobId), eq(job.workspaceId, workspaceId))))[0];
  const ids = (row?.payload as { sourceIds?: unknown } | undefined)?.sourceIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

/**
 * ADR-0019 §5 step 3: everything but the ceiling, in the order of §2's table: the task, the provider, the tier (the top
 * tier only when named), the tier's model, the price version, and the subject (for a source: that source, and context
 * records that quote it; for a run: a request its own job makes, for a source on its list). A task added to POII later
 * is never covered by a consent given before it existed, because a consent names its tasks.
 */
export async function checkScope(exec: Exec, consent: ConsentRow, request: ScopeRequest): Promise<void> {
  const tasks = consentTasks(consent);
  const id = consent.id;
  if (!tasks.some(t => t.task === request.task)) {
    throw consentOutOfScope('task', id, { task: request.task, consentTasks: [...new Set(tasks.map(t => t.task))] });
  }
  if (consent.provider !== request.provider) throw consentOutOfScope('provider', id, { provider: request.provider, consentProvider: consent.provider });
  const named = tasks.find(t => t.task === request.task && t.tier === request.tier);
  if (!named) {
    throw consentOutOfScope('tier', id, { task: request.task, tier: request.tier, consentTiers: tasks.filter(t => t.task === request.task).map(t => t.tier) });
  }
  if (named.model !== request.model) {
    throw consentOutOfScope('model', id, { tier: request.tier, model: request.model, consentModel: named.model });
  }
  if (consent.priceVersion !== PRICE_VERSION) {
    throw consentOutOfScope('price_version', id, { priceVersion: consent.priceVersion, currentPriceVersion: PRICE_VERSION });
  }
  if (request.work) return checkWorkSubject(exec, consent, request, request.work, named);
  if (request.chat) return checkChatSubject(exec, consent, request, request.chat);
  if (consent.subjectKind === 'workspace') return;
  const subject = { kind: consent.subjectKind, id: consent.subjectId };
  if (consent.subjectKind === 'run') {
    // ADR-0021 §8: only the requests the run's own job makes, for sources on its list; no context records.
    const onList = request.runJobId === consent.subjectId
      && (await runSourceIds(exec, consent.workspaceId, consent.subjectId!)).includes(request.sourceId);
    if (!onList || request.recordIds.length) {
      throw consentOutOfScope('subject', id, { subject, sourceId: request.sourceId, ...(request.recordIds.length ? { recordIds: request.recordIds } : {}) });
    }
    return;
  }
  if (consent.subjectKind !== 'source' || request.sourceId !== consent.subjectId) {
    throw consentOutOfScope('subject', id, { subject, sourceId: request.sourceId });
  }
  const recordIds = [...new Set(request.recordIds)];
  if (!recordIds.length) return;
  const quoting = new Set((await exec.selectDistinct({ id: recordEvidence.recordId }).from(recordEvidence)
    .where(and(inArray(recordEvidence.recordId, recordIds), eq(recordEvidence.sourceId, consent.subjectId!)))).map(r => r.id));
  const outside = recordIds.filter(r => !quoting.has(r));
  if (outside.length) throw consentOutOfScope('subject', id, { subject, recordIds: outside });
}

/**
 * ADR-0020 §7, the subject check for a chat: a `standing` consent covers every chat of the workspace; a `once` consent
 * only the chat it names (a consent on a source never covers a chat, nor one chat another). Under a chat's own consent the
 * material must lie within the chat's scope: anything allowed for a whole-workspace chat; for a one-source chat, passages
 * of that source and records that quote it. Otherwise `subject`.
 */
async function checkChatSubject(exec: Exec, consent: ConsentRow, request: ScopeRequest, chat: NonNullable<ScopeRequest['chat']>): Promise<void> {
  if (consent.subjectKind === 'workspace') return;
  const id = consent.id;
  const subject = { kind: consent.subjectKind, id: consent.subjectId };
  if (consent.subjectKind !== 'chat' || request.sourceId !== consent.subjectId) {
    throw consentOutOfScope('subject', id, { subject, chatId: request.sourceId });
  }
  if (chat.scopeKind === 'workspace') return;
  const scopeSourceId = chat.scopeSourceId;
  if (!scopeSourceId) throw consentOutOfScope('subject', id, { subject, chatId: request.sourceId, scope: 'gone' });
  const passagesOutside = [...new Set(chat.passageSourceIds.filter(s => s !== scopeSourceId))];
  if (passagesOutside.length) throw consentOutOfScope('subject', id, { subject, sourceIds: passagesOutside });
  const recordIds = [...new Set(request.recordIds)];
  if (!recordIds.length) return;
  const quoting = new Set((await exec.selectDistinct({ id: recordEvidence.recordId }).from(recordEvidence)
    .where(and(inArray(recordEvidence.recordId, recordIds), eq(recordEvidence.sourceId, scopeSourceId)))).map(r => r.id));
  const outside = recordIds.filter(r => !quoting.has(r));
  if (outside.length) throw consentOutOfScope('subject', id, { subject, recordIds: outside });
}

/**
 * ADR-0024 §3, the subject check for a turn of "Work with a model". A `standing` consent covers it when it names the task
 * `work` (checked before): the scope is the chat's own, chosen in "Look in". A `once` consent covers only the chat it
 * names, and only while the chat may read no more than when it was given and the turn limit is not higher: the scope
 * version it names must still be the one it hashed (`scope` otherwise), and a newer version that widens it in any way
 * (chat-work.ts scopeWidened: a file, folder or chat added, `named` to `folder`, `none` to `named`) is `scope`; a narrower
 * one is not. A turn limit above the one it was given with is `scope` too.
 */
async function checkWorkSubject(
  exec: Exec, consent: ConsentRow, request: ScopeRequest, work: NonNullable<ScopeRequest['work']>, named: ConsentTask,
): Promise<void> {
  if (consent.subjectKind === 'workspace') return;
  const id = consent.id;
  const subject = { kind: consent.subjectKind, id: consent.subjectId };
  if (consent.subjectKind !== 'chat' || request.sourceId !== consent.subjectId) {
    throw consentOutOfScope('subject', id, { subject, chatId: request.sourceId });
  }
  if (consent.scopeVersionNo === null || consent.scopeSha256 === null) {
    throw consentOutOfScope('scope', id, { subject, scopeVersionNo: work.scopeVersionNo, consentScopeVersionNo: null });
  }
  if (named.turnLimitMicroUsd === undefined || work.turnLimitMicroUsd > named.turnLimitMicroUsd) {
    throw consentOutOfScope('scope', id, {
      subject, turnLimitRaised: true, turnLimitUsd: microToUsd(work.turnLimitMicroUsd),
      consentTurnLimitUsd: named.turnLimitMicroUsd === undefined ? null : microToUsd(named.turnLimitMicroUsd),
    });
  }
  if (consent.scopeVersionNo === work.scopeVersionNo && consent.scopeSha256 === work.scopeSha256) return;
  const before = await scopeVersion(exec, request.sourceId, consent.scopeVersionNo);
  const after = await scopeVersion(exec, request.sourceId, work.scopeVersionNo);
  if (!before || before.scopeSha256 !== consent.scopeSha256 || !after) {
    throw consentOutOfScope('scope', id, { subject, scopeVersionNo: work.scopeVersionNo, consentScopeVersionNo: consent.scopeVersionNo });
  }
  let projectOfFolder: string | null = null;
  if (after.scope.files.kind === 'folder') {
    projectOfFolder = (await exec.select({ projectId: folder.projectId }).from(folder).where(eq(folder.id, after.scope.files.folderId)))[0]?.projectId ?? null;
  }
  if (scopeWidened(before.scope, after.scope, projectOfFolder)) {
    throw consentOutOfScope('scope', id, { subject, widened: true, scopeVersionNo: work.scopeVersionNo, consentScopeVersionNo: consent.scopeVersionNo });
  }
}

// ----- the ceiling ------------------------------------------------------------------------------------------------------

export interface ConsentTotals {
  settledMicro: number;
  reservedMicro: number;
  /** Settled calls whose provider reported no usage: their reserved estimate stayed counted. */
  unreportedMicro: number;
  calls: number;
}

/** The ledger of one consent: every `ai_usage` row sent under it, settled or in progress, across days and months. */
export async function consentTotals(exec: Exec, consentId: string): Promise<ConsentTotals> {
  return (await consentTotalsOf(exec, [consentId])).get(consentId) ?? { settledMicro: 0, reservedMicro: 0, unreportedMicro: 0, calls: 0 };
}

/** consentTotals for several consents in one query. */
export async function consentTotalsOf(exec: Exec, consentIds: string[]): Promise<Map<string, ConsentTotals>> {
  const out = new Map<string, ConsentTotals>();
  if (!consentIds.length) return out;
  const rows = await exec.select({
    consentId: aiUsage.consentId,
    settled: sql<string>`coalesce(sum(${aiUsage.actualMicroUsd}) filter (where ${aiUsage.state} = 'settled'), 0)`,
    reserved: sql<string>`coalesce(sum(${aiUsage.reservedMicroUsd}) filter (where ${aiUsage.state} = 'reserved'), 0)`,
    unreported: sql<string>`coalesce(sum(${aiUsage.actualMicroUsd}) filter (where ${aiUsage.state} = 'settled' and ${aiUsage.inputTokens} is null), 0)`,
    calls: sql<string>`count(*)`,
  }).from(aiUsage).where(inArray(aiUsage.consentId, consentIds)).groupBy(aiUsage.consentId);
  for (const row of rows) {
    out.set(row.consentId!, {
      settledMicro: Number(row.settled), reservedMicro: Number(row.reserved), unreportedMicro: Number(row.unreported), calls: Number(row.calls),
    });
  }
  return out;
}

/** ADR-0019 §7, the consent's part of the cost on every reply. */
export function consentCost(ceilingMicro: number | null, totals: ConsentTotals): AiConsentCost {
  const spent = totals.settledMicro + totals.reservedMicro;
  return {
    ceilingUsd: ceilingMicro === null ? null : microToUsd(ceilingMicro),
    spentUsd: microToUsd(spent),
    estimatedUsd: microToUsd(totals.reservedMicro + totals.unreportedMicro),
    remainingUsd: ceilingMicro === null ? null : microToUsd(Math.max(0, ceilingMicro - spent)),
  };
}

/** The consent a reservation counts against: its ceiling is checked after the caps (caps.ts reserve). */
export interface ConsentReservation {
  id: string;
  mode: ConsentMode;
  ceilingMicro: number | null;
}

/**
 * ADR-0019 §7: inside the reservation, under the provider's lock, after the caps: refused (409 consent_out_of_scope,
 * `ceiling`) when what the consent has spent and reserved, plus this request's upper estimate, would pass its ceiling.
 */
export async function checkCeiling(exec: Exec, consent: ConsentReservation, estimateMicro: number): Promise<void> {
  if (consent.ceilingMicro === null) return;
  const totals = await consentTotals(exec, consent.id);
  const committed = totals.settledMicro + totals.reservedMicro;
  if (committed >= consent.ceilingMicro || committed + estimateMicro > consent.ceilingMicro) {
    throw consentOutOfScope('ceiling', consent.id, {
      ceilingUsd: microToUsd(consent.ceilingMicro),
      spentUsd: microToUsd(committed),
      remainingUsd: microToUsd(Math.max(0, consent.ceilingMicro - committed)),
      estimatedCostUsd: microToUsd(estimateMicro),
    });
  }
}

// ----- what a consent in force would need renewed ----------------------------------------------------------------------

/** Why a request under this consent would be out of scope although it is in force: a tier's model or the prices changed. */
export function needsRenewal(consent: ConsentRow, models: Readonly<Record<AiTier, string>>): AiConsentRenewal | null {
  if (consentTasks(consent).some(t => models[t.tier] !== t.model)) return 'model';
  if (consent.priceVersion !== PRICE_VERSION) return 'price_version';
  return null;
}

// ----- the most one request can cost ------------------------------------------------------------------------------------

/** A record's title is at most 500 characters (the contract and the candidates both cut it there). */
const MAX_RECORD_TITLE_CHARS = 500;
/** Three UTF-8 bytes for one UTF-16 code unit: the most any code unit takes, so the largest estimate. */
const WIDEST = '一';
const widestInput = new Map<string, number>();

/**
 * The largest input-token estimate a request can have within POII's limits: a span of `maxInputChars` code units of
 * three bytes each, with as many context records as allowed, each with the longest title and a body cut at its limit.
 */
export function maxInputTokensEstimate(maxInputChars: number, version: number = INSTRUCTIONS_VERSION): number {
  const key = `${version}:${maxInputChars}`;
  let tokens = widestInput.get(key);
  if (tokens === undefined) {
    const records = Array.from({ length: MAX_CONTEXT_RECORDS }, () => ({
      kind: 'requirement' as const, title: WIDEST.repeat(MAX_RECORD_TITLE_CHARS), body: WIDEST.repeat(CONTEXT_BODY_CHARS + 1),
    }));
    tokens = estimateInputTokens(buildPrompt(WIDEST.repeat(maxInputChars), records, version));
    widestInput.set(key, tokens);
  }
  return tokens;
}

/**
 * ADR-0019 §5, `perRequestMaxUsd`: the most one request of a task can cost at this model within POII's limits on input
 * and output, in micro-USD: the largest upper estimate it can reserve (pricing.ts reservationMicroUsd at the largest
 * input estimate and the whole output limit, at the long-prompt rates where they apply). ADR-0021: an organising request
 * holds a vocabulary as well as its passages, and its parts stay under the model's long-prompt threshold.
 */
export function perRequestMaxMicro(
  price: ModelPrice, limits: { maxInputChars: number; maxOutputTokens: number }, mayWriteCache: boolean, task: AiTask = 'find_decisions',
): number {
  const tokens = task === 'organise'
    ? organiseMaxInputTokensEstimate(limits.maxInputChars, price.longContext?.overInputTokens ?? null)
    : maxInputTokensEstimate(limits.maxInputChars);
  return reservationMicroUsd(price, tokens, limits.maxOutputTokens, mayWriteCache);
}

// ----- POII ends a source's consents -------------------------------------------------------------------------------------

/**
 * ADR-0019 §4 and §8: every consent on a source ends in the transaction that marks the source never send to AI
 * (`never_send`) or deletes it (`subject_deleted`). POII ends it, so it has no `ended_by_actor_id`; the audit event names
 * the person whose change caused it. Allowing the source again later brings none back. Returns how many ended.
 * ADR-0020 §1 and §8: a chat's id is its source's id, so the consents on the chat (subject `chat`) end here too: when the
 * person's own flag (or a never-send project) marks it never send to AI, and when it is deleted. No caller comes here
 * for a chat's kept flag alone: a withheld answer does not end a chat's consent.
 */
export async function endSourceConsents(
  tx: Exec, ctx: RequestContext, sourceId: string, reason: Extract<AiConsentEndReason, 'never_send' | 'subject_deleted'>,
  cause: Record<string, unknown> = {},
): Promise<number> {
  const ended = await tx.update(aiConsent).set({ endedAt: new Date(), endedByActorId: null, endReason: reason })
    .where(and(
      eq(aiConsent.workspaceId, ctx.workspace.id), inArray(aiConsent.subjectKind, ['source', 'chat']), eq(aiConsent.subjectId, sourceId),
      isNull(aiConsent.endedAt),
    ))
    .returning({
      id: aiConsent.id, grantedByActorId: aiConsent.grantedByActorId, provider: aiConsent.provider, mode: aiConsent.mode,
      subjectKind: aiConsent.subjectKind,
    });
  for (const row of ended) {
    await audit(tx, ctx, 'ai.consent_ended', 'ai_consent', row.id, {
      reason, endedBy: 'poii', grantedByActorId: row.grantedByActorId, provider: row.provider, mode: row.mode,
      subject: { kind: row.subjectKind, id: sourceId }, ...cause,
    });
  }
  return ended.length;
}
