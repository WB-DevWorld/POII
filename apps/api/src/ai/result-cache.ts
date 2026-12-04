// ADR-0018 §6 (release one, step 7): reused results. When finding decisions is asked for on exactly the same text, with
// the same model and the same instructions, POII offers the answer it stored instead of calling the provider again.
//
//   key:     resultKey, the sha256 of the task, the provider, the model id, the output limit (the only setting that
//            changes the answer: the clients send no effort or reasoning level), the instructions' version, the sha256 of
//            the fixed answer format, and the sha256 of the exact text sent. For finding decisions that last sha256 is the
//            prompt's (`promptSha256`), which covers the instructions' wording and the text together. No normalisation:
//            the stored offsets must fit the text byte for byte. A new instructions version or another model never matches.
//   lookup:  after disclosure (and, under a consent, after the scope), in the request's workspace only, and only for an
//            entry younger than AI_RESULT_KEEP_DAYS, so expiry is exact between two daily sweeps.
//   store:   only a complete answer (outcome `ok`, not stopped early), as the provider returned it, linked to every input
//            (ai_result_input); never when the source or a context record became never-send while the provider answered.
//   use:     disclosure again, the inputs read again under share locks, then the stored candidates anchored against the
//            current text; a suggestion of the same model that a person rejected before is left out (ADR-0015 §6).
//   forget:  when a source or a record becomes never send to AI (sources.service.ts, records.repository.ts), in the same
//            transaction; deletion goes through ai_result_input's cascades and its trigger (migration 0019).
//   expire:  AiResultExpiry, once a day (modules/ai/ai-result-expiry.service.ts).
import { and, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import { conflict } from '../common/errors.js';
import { iso, newId, sha256Hex } from '../common/util.js';
import {
  actor, aiResult, aiResultInput, record, recordEvidence, source, sourceRevision, type AiResultRow, type StoredAiAnswer,
} from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import type { AiProviderName, AiReuseOffer, AiSpanTask, AiTask, AiTier, CandidateKind, RawOrganiseSuggestion } from '../ports/ai-execution.js';
import { CANDIDATES_JSON_SCHEMA } from './candidates.js';
import { ORGANISE_JSON_SCHEMA } from './organise.js';
import { microToUsd } from './pricing.js';
import { AI_RESULT_KEEP_DAYS } from './settings.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Names the way the key is built, so that a later change to it can never match an entry built the old way. */
export const RESULT_SCHEME_TAG = 'poii.ai.result.v1';

/** The fixed answer format sent with every finding-decisions request: part of what the model was asked. */
export const ANSWER_FORMAT_SHA256 = sha256Hex(JSON.stringify(CANDIDATES_JSON_SCHEMA));
/**
 * ADR-0021 §8: each task's own answer format; finding decisions' is unchanged, so its keys are too. A turn of an Ask POII
 * chat (`ask`) is never kept for reuse, so it has none.
 */
export const TASK_ANSWER_FORMAT_SHA256: Readonly<Record<AiSpanTask, string>> = {
  find_decisions: ANSWER_FORMAT_SHA256,
  organise: sha256Hex(JSON.stringify(ORGANISE_JSON_SCHEMA)),
};

export interface ResultKeyParts {
  task: AiSpanTask;
  provider: AiProviderName;
  model: string;
  maxOutputTokens: number;
  instructionsVersion: number;
  /** The sha256 of the exact single user message: the instructions' wording and the text, together. */
  promptSha256: string;
}

/** ADR-0018 §6: the exact key of a stored result. */
export function resultKey(parts: ResultKeyParts): string {
  return sha256Hex(JSON.stringify([
    RESULT_SCHEME_TAG, parts.task, parts.provider, parts.model, parts.maxOutputTokens, parts.instructionsVersion,
    TASK_ANSWER_FORMAT_SHA256[parts.task], parts.promptSha256,
  ]));
}

/** Entries made at or before this moment have expired. */
export const resultCutoff = (now: Date): Date => new Date(now.getTime() - AI_RESULT_KEEP_DAYS * DAY_MS);
/** When an entry made at `madeAt` expires. */
export const resultExpiresAt = (madeAt: Date): Date => new Date(madeAt.getTime() + AI_RESULT_KEEP_DAYS * DAY_MS);

/** The workspace's entry for this key that has not expired, locked for update when asked (a use, a replacement). */
export async function findResult(exec: Exec, workspaceId: string, key: string, now: Date, lock = false): Promise<AiResultRow | null> {
  const query = exec.select().from(aiResult)
    .where(and(eq(aiResult.workspaceId, workspaceId), eq(aiResult.key, key), gt(aiResult.createdAt, resultCutoff(now))));
  return (await (lock ? query.for('update') : query))[0] ?? null;
}

/** What a preview says about a stored result (ADR-0018 §6: when, with which provider and model, what it cost then). */
export function reuseOffer(row: AiResultRow): AiReuseOffer {
  return {
    resultId: row.id,
    task: row.task as AiTask,
    provider: row.provider as AiProviderName,
    model: row.model,
    tier: row.tier as AiTier,
    madeAt: row.createdAt,
    expiresAt: resultExpiresAt(row.createdAt),
    lastUsedAt: row.lastUsedAt,
    costThenUsd: microToUsd(row.costMicroUsd),
    costBasis: row.costBasis as AiReuseOffer['costBasis'],
    priceVersion: row.priceVersion,
    // ADR-0021: an organising answer holds suggestions, counted here as its items.
    candidateCount: row.result.candidates.length + ((row.result as StoredOrganiseAnswer).suggestions?.length ?? 0),
    madeWithPreviewId: row.previewId,
  };
}

/** 409 reuse_unavailable: the person chose the stored result, and it is no longer held. Nothing is sent. */
export const reuseUnavailable = (details: Record<string, unknown>) => conflict('reuse_unavailable',
  'The stored result for this text is no longer held (it expired, was replaced, or what it was made from changed). Nothing was sent; '
  + 'run it again to ask the provider, at the usual price.', details);

/** The material of one request: what a stored result is made from, or used for. */
export interface ResultMaterial {
  workspaceId: string;
  sourceId: string;
  revisionId: string;
  startChar: number;
  endChar: number;
  /** Each context record at the version sent, in the order sent. */
  records: Array<{ id: string; versionNo: number }>;
  /** ADR-0021 §8: each passage of the revision an organising request sent. */
  passageIds?: string[];
}

/** ADR-0021 §8: what an organising entry holds in `ai_result.result`: no candidates, and the answer's suggestions as returned. */
export interface StoredOrganiseAnswer extends StoredAiAnswer {
  suggestions: RawOrganiseSuggestion[];
}

/**
 * Whether the material may still go to AI, read under share locks on the source and the context records: a change that
 * makes one of them never-send (which updates that row) either commits first, and then this sees it, or waits until the
 * caller's transaction has committed, and then deletes what the caller stored or linked (forgetResultsOf*).
 */
export async function materialStillAllowed(tx: Exec, material: ResultMaterial): Promise<boolean> {
  const src = (await tx.select({ aiAllowed: source.aiAllowed }).from(source)
    .where(and(eq(source.id, material.sourceId), eq(source.workspaceId, material.workspaceId))).for('share'))[0];
  if (!src?.aiAllowed) return false;
  const revision = (await tx.select({ id: sourceRevision.id }).from(sourceRevision)
    .where(and(eq(sourceRevision.id, material.revisionId), eq(sourceRevision.sourceId, material.sourceId))))[0];
  if (!revision) return false;
  const ids = [...new Set(material.records.map(r => r.id))];
  if (!ids.length) return true;
  const rows = await tx.select({ id: record.id, aiAllowed: record.aiAllowed }).from(record)
    .where(and(eq(record.workspaceId, material.workspaceId), inArray(record.id, ids))).for('share');
  if (rows.length !== ids.length || rows.some(r => !r.aiAllowed)) return false;
  // Defence in depth, as in discloseForAi: every live cited source, whatever the stored flag says.
  const cited = await tx.selectDistinct({ id: recordEvidence.recordId }).from(recordEvidence)
    .innerJoin(source, eq(source.id, recordEvidence.sourceId))
    .where(and(inArray(recordEvidence.recordId, ids), eq(source.aiAllowed, false)));
  return cited.length === 0;
}

/** Links the material to an entry: the revision span and each context record at its version, each once. */
export async function linkInputs(tx: Exec, resultId: string, material: ResultMaterial): Promise<void> {
  const existing = await tx.select().from(aiResultInput).where(eq(aiResultInput.resultId, resultId));
  const rows: Array<typeof aiResultInput.$inferInsert> = [];
  const base = { resultId, workspaceId: material.workspaceId };
  if (!existing.some(i => i.kind === 'revision' && i.revisionId === material.revisionId && i.startChar === material.startChar && i.endChar === material.endChar)) {
    rows.push({
      ...base, id: newId(), kind: 'revision', sourceId: material.sourceId, revisionId: material.revisionId,
      startChar: material.startChar, endChar: material.endChar,
    });
  }
  for (const passageId of new Set(material.passageIds ?? [])) {
    if (existing.some(i => i.kind === 'passage' && i.passageId === passageId)) continue;
    rows.push({ ...base, id: newId(), kind: 'passage', passageId, sourceId: material.sourceId, revisionId: material.revisionId });
  }
  for (const r of material.records) {
    if (existing.some(i => i.kind === 'record' && i.recordId === r.id && i.recordVersionNo === r.versionNo)) continue;
    if (rows.some(i => i.kind === 'record' && i.recordId === r.id && i.recordVersionNo === r.versionNo)) continue;
    rows.push({ ...base, id: newId(), kind: 'record', recordId: r.id, recordVersionNo: r.versionNo });
  }
  if (rows.length) await tx.insert(aiResultInput).values(rows);
}

export interface StoreResultInput {
  key: string;
  task: AiTask;
  provider: AiProviderName;
  model: string;
  tier: AiTier;
  instructionsVersion: number;
  maxOutputTokens: number;
  promptSha256: string;
  priceVersion: string;
  costMicro: number;
  costBasis: 'reported' | 'estimate';
  previewId: string;
  actorId: string;
  answer: StoredAiAnswer;
  material: ResultMaterial;
  now: Date;
}

/**
 * Stores a complete answer for its key, replacing the entry there ("Run again"), and links its inputs. Nothing is stored
 * (null) when the source, its revision or a context record is gone or became never send to AI while the provider
 * answered: a never-send source or record never stores. Calls for one key are taken one at a time.
 */
export async function storeResult(tx: Exec, input: StoreResultInput): Promise<string | null> {
  const { material } = input;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.ai.result:${material.workspaceId}:${input.key}`}))`);
  if (!(await materialStillAllowed(tx, material))) return null;
  await tx.delete(aiResult).where(and(eq(aiResult.workspaceId, material.workspaceId), eq(aiResult.key, input.key)));
  const id = newId();
  await tx.insert(aiResult).values({
    id, workspaceId: material.workspaceId, createdByActorId: input.actorId, key: input.key, task: input.task, provider: input.provider,
    model: input.model, tier: input.tier, instructionsVersion: input.instructionsVersion, maxOutputTokens: input.maxOutputTokens,
    promptSha256: input.promptSha256, priceVersion: input.priceVersion, costMicroUsd: input.costMicro, costBasis: input.costBasis,
    previewId: input.previewId, result: input.answer, createdAt: input.now,
  });
  await linkInputs(tx, id, material);
  return id;
}

/** One suggestion's place: its kind and its span in the revision. */
export const suggestionKey = (kind: CandidateKind, startChar: number, endChar: number): string => `${kind}:${startChar}:${endChar}`;

/**
 * ADR-0015 §6, "rejected suggestions do not come back": the suggestions a person rejected before on this revision that
 * the same model drafted (statement mode `ai_extracted`, stated by the AI actor of this provider and model), by kind and
 * span. A stored result's candidates came from exactly that model on exactly that text, so a candidate with the same kind
 * on the same span is that rejected suggestion again, whichever earlier run or stored result made it.
 */
export async function rejectedSuggestions(
  exec: Exec, workspaceId: string, provider: AiProviderName, model: string, revisionId: string,
): Promise<Set<string>> {
  const rows = await exec.select({
    kind: record.kind,
    startChar: sql<number>`(${recordEvidence.locator} ->> 'startChar')::int`,
    endChar: sql<number>`(${recordEvidence.locator} ->> 'endChar')::int`,
  }).from(record)
    .innerJoin(recordEvidence, eq(recordEvidence.recordId, record.id))
    .innerJoin(actor, eq(actor.id, record.statedByActorId))
    .where(and(
      eq(record.workspaceId, workspaceId), eq(record.reviewState, 'rejected'), eq(record.statementMode, 'ai_extracted'),
      eq(actor.kind, 'ai_assistant'), sql`${actor.details} ->> 'aiProvider' = ${provider}`, sql`${actor.details} ->> 'aiModel' = ${model}`,
      eq(recordEvidence.revisionId, revisionId),
    ));
  return new Set(rows.map(r => suggestionKey(r.kind, Number(r.startChar), Number(r.endChar))));
}

/**
 * ADR-0018 §6: every entry whose input included this source (a span of one of its revisions, or one of its passages) is
 * deleted, in the caller's transaction, when the source becomes never send to AI. Returns how many went.
 */
export async function forgetResultsOfSource(tx: Exec, workspaceId: string, sourceId: string): Promise<number> {
  const gone = await tx.delete(aiResult).where(and(
    eq(aiResult.workspaceId, workspaceId),
    inArray(aiResult.id, tx.select({ id: aiResultInput.resultId }).from(aiResultInput).where(eq(aiResultInput.sourceId, sourceId))),
  )).returning({ id: aiResult.id });
  return gone.length;
}

/**
 * ADR-0018 §6: every entry whose input included one of these records, where the record is now never send to AI, is
 * deleted in the caller's transaction (records.repository.ts recomputeRecordAiAllowed). Returns how many went.
 */
export async function forgetResultsOfNeverSendRecords(tx: Exec, recordIds: string[]): Promise<number> {
  const ids = [...new Set(recordIds)];
  if (!ids.length) return 0;
  const gone = await tx.delete(aiResult).where(inArray(aiResult.id, tx.select({ id: aiResultInput.resultId }).from(aiResultInput)
    .innerJoin(record, eq(record.id, aiResultInput.recordId))
    .where(and(inArray(aiResultInput.recordId, ids), eq(record.aiAllowed, false)))))
    .returning({ id: aiResult.id });
  return gone.length;
}

/** ADR-0018 §6: removes every entry made AI_RESULT_KEEP_DAYS or more before `now`, in every workspace. Returns how many. */
export async function expireResults(exec: Exec, now: Date): Promise<number> {
  const gone = await exec.delete(aiResult).where(lte(aiResult.createdAt, resultCutoff(now))).returning({ id: aiResult.id });
  return gone.length;
}

/** The offer as the contract carries it: times as ISO strings. */
export function reuseOfferView<T extends AiReuseOffer>(offer: T): Omit<T, 'madeAt' | 'expiresAt' | 'lastUsedAt'> & {
  madeAt: string; expiresAt: string; lastUsedAt: string | null;
} {
  return { ...offer, madeAt: iso(offer.madeAt), expiresAt: iso(offer.expiresAt), lastUsedAt: iso(offer.lastUsedAt) };
}
