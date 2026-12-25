import { Inject, Injectable } from '@nestjs/common';
import type {
  ApprovalView, ChangesQuery, ChangeView, CurrentDecision, EvidenceView, RecordCurrentFacts, RecordListItem, RecordPlace, RecordSummary,
  WithheldCurrentDecision, WithheldRecord,
} from '@poii/contracts';
import type { z } from 'zod';
import { and, desc, eq, gte, inArray, ne, sql, type SQL } from 'drizzle-orm';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { iso } from '../../common/util.js';
import { requireCapability } from '../../authorization/authorization.js';
import { neverSendRecordIds, withheldRecord } from '../../ai/disclosure.js';
import type { Db } from '../../db/client.js';
import { approval, record, recordVersion } from '../../db/schema/index.js';
import type { Exec, RecordRow } from '../../db/types.js';
import { actorNames, loadApprovals, loadEvidence, toSummaries } from '../records/records.repository.js';
import { asOfState, byRecordedDesc, placesOf, withSuccessorsAsOf, type Successor } from './as-of.js';

/** Most open questions `GET /v1/questions/open` lists. */
export const OPEN_QUESTIONS_LIMIT = 200;

/** The current picture's options (ADR-0015 §3): a past moment ("as it was on") and an area (a project). */
export interface PictureOptions { asOf?: Date; projectId?: string }

/** Rows whose quoted sources are filed in the project (any folder of it), by the places found for them. */
function inArea<T extends { id: string }>(rows: T[], places: Map<string, RecordPlace[]>, projectId: string | undefined): T[] {
  return projectId ? rows.filter(r => (places.get(r.id) ?? []).some(p => p.projectId === projectId)) : rows;
}

export const STALE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

export function stalenessOf(observedAt: Date | null, now = new Date()): CurrentDecision['staleness'] {
  if (!observedAt) return { lastObservedAt: null, label: 'unknown' };
  return { lastObservedAt: iso(observedAt), label: now.getTime() - observedAt.getTime() <= STALE_AFTER_MS ? 'observed' : 'stale' };
}

/**
 * The rule of "counts now" for a query over `record`: confirmed, with no confirmed successor (nothing confirmed
 * supersedes it and no confirmed record's approval names it as antecedent). One place, so the current decisions and
 * the records list's `current=true` (ADR-0023 §5) can never drift apart.
 */
export function confirmedAndNotReplaced(): SQL[] {
  return [
    eq(record.reviewState, 'confirmed'),
    sql`NOT EXISTS (SELECT 1 FROM record s WHERE s.supersedes_record_id = ${record.id} AND s.review_state = 'confirmed')`,
    sql`NOT EXISTS (SELECT 1 FROM approval a JOIN record s ON s.id = a.record_id
      WHERE a.antecedent_record_id = ${record.id} AND s.review_state = 'confirmed' AND s.id <> ${record.id})`,
  ];
}

/**
 * `confirmedAndNotReplaced`, and confirmed through an approval: exactly the records `GET /v1/decisions/current` shows
 * now (a confirmed row without an approval is never shown as current), for `GET /v1/records?current=true`.
 */
export function countsNow(): SQL[] {
  return [...confirmedAndNotReplaced(), sql`EXISTS (SELECT 1 FROM approval a WHERE a.record_id = ${record.id})`];
}

/** The rule of "still open" for a query over `record`: a question not rejected that no confirmed record has replaced. */
export function stillOpen(): SQL[] {
  return [
    eq(record.kind, 'question'),
    ne(record.reviewState, 'rejected'),
    sql`NOT EXISTS (SELECT 1 FROM record s WHERE s.supersedes_record_id = ${record.id} AND s.review_state = 'confirmed')`,
    sql`NOT EXISTS (SELECT 1 FROM approval a JOIN record s ON s.id = a.record_id
      WHERE a.antecedent_record_id = ${record.id} AND s.review_state = 'confirmed' AND s.id <> ${record.id})`,
  ];
}

/**
 * Confirmed records with no confirmed successor: nothing supersedes them and no confirmed record's approval
 * names them as antecedent. Derived on every call; nothing stores "current".
 */
export async function currentRecordRows(exec: Exec, workspaceId: string, kind: RecordRow['kind'] | null): Promise<RecordRow[]> {
  return exec.select().from(record).where(and(
    eq(record.workspaceId, workspaceId),
    kind ? eq(record.kind, kind) : undefined,
    ...confirmedAndNotReplaced(),
  )).orderBy(desc(record.recordedAt), desc(record.id));
}

/**
 * The passage a record rests on, of its evidence: the first one marked primary, else the first. The current decisions,
 * the rows of `GET /v1/records` and their `current` all pick it here, so they always quote the same words.
 */
export function primaryEvidenceOf(evidence: EvidenceView[]): EvidenceView | null {
  return evidence.find(e => e.role === 'primary') ?? evidence[0] ?? null;
}

/**
 * What is shown beside a record that counts now, besides the record: the approval that confirmed it, the records it
 * replaced, the passage it rests on and whether it was seen in practice lately (as of `now`).
 */
async function currentFacts(
  exec: Exec, workspaceId: string, row: RecordRow, latest: ApprovalView, evidence: EvidenceView[], now: Date,
): Promise<RecordCurrentFacts> {
  return {
    approval: latest,
    replaced: await replacedChain(exec, workspaceId, row, latest.antecedentRecordId),
    primaryEvidence: primaryEvidenceOf(evidence),
    staleness: stalenessOf(row.observedAtStatus === 'known' ? row.observedAt : null, now),
  };
}

/**
 * The rows of `GET /v1/records` (serious gap 10 of the New look, ADR-0023 §6): each summary with the passage it rests
 * on (`primaryEvidence`) and where the sources it quotes are filed (`filedIn`), for every row at once: one read of the
 * evidence and one of the places, whatever the number of rows. `evidence` is that read, also handed to `current`.
 */
export async function withQuotes(
  exec: Exec, workspaceId: string, summaries: RecordSummary[],
): Promise<{ items: RecordListItem[]; evidence: Map<string, EvidenceView[]> }> {
  const ids = summaries.map(r => r.id);
  const [evidence, places] = await Promise.all([loadEvidence(exec, ids), placesOf(exec, workspaceId, ids)]);
  const items = summaries.map(r => ({ ...r, primaryEvidence: primaryEvidenceOf(evidence.get(r.id) ?? []), filedIn: places.get(r.id) ?? [] }));
  return { items, evidence };
}

/**
 * The rows of `GET /v1/records?current=true` (ADR-0023 §5): each row with `current`, the facts
 * `GET /v1/decisions/current` gives for the same record. `rows` and `items` are the same records in the same order;
 * `evidence`, when given, is their evidence already read (`withQuotes`).
 */
export async function withCurrentFacts(
  exec: Exec, workspaceId: string, rows: RecordRow[], items: RecordListItem[], evidence?: Map<string, EvidenceView[]>,
): Promise<RecordListItem[]> {
  if (!rows.length) return [];
  const ids = rows.map(r => r.id);
  evidence ??= await loadEvidence(exec, ids);
  const approvals = await loadApprovals(exec, ids);
  const now = new Date();
  const out: RecordListItem[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const latest = (approvals.get(row.id) ?? []).at(-1);
    out.push(latest
      ? { ...items[i]!, current: await currentFacts(exec, workspaceId, row, latest, evidence.get(row.id) ?? [], now) }
      : items[i]!);
  }
  return out;
}

/**
 * The current decisions (`GET /v1/decisions/current`) of one workspace, without the capability check: the method below
 * checks `read` for a caller, and a share link (modules/sharing, ADR-0016 §6) reads its own workspace's picture.
 * `ai` (#18, X-POII-AI-Context): decisions derived from never-send sources show their title and ids only.
 * `asOf` (ADR-0015 §3, "as it was on"): the decisions that counted at that moment, as they were then, with the
 * approval given by then; without it, as they are now. `projectId` (an area): only those quoting a source filed there.
 */
export async function currentDecisionsOf(
  exec: Exec, workspaceId: string, ai = false, options: PictureOptions = {},
): Promise<Array<CurrentDecision | WithheldCurrentDecision>> {
  const { asOf, projectId } = options;
  let rows: RecordRow[];
  let successorsThen: Map<string, Successor> | null = null;
  if (asOf) {
    const then = await asOfState(exec, workspaceId, asOf);
    rows = then.rows.filter(r => r.kind === 'decision' && r.reviewState === 'confirmed' && !then.replaced.has(r.id)).sort(byRecordedDesc);
    successorsThen = then.successors;
  } else {
    rows = await currentRecordRows(exec, workspaceId, 'decision');
  }
  const places = await placesOf(exec, workspaceId, rows.map(r => r.id));
  rows = inArea(rows, places, projectId);
  if (!rows.length) return [];
  const ids = rows.map(r => r.id);
  const built = await toSummaries(exec, rows);
  const summaries = successorsThen ? withSuccessorsAsOf(built, successorsThen) : built;
  const evidence = await loadEvidence(exec, ids);
  const approvals = await loadApprovals(exec, ids);
  const withheld = ai ? await neverSendRecordIds(exec, ids) : new Set<string>();
  const now = asOf ?? new Date();
  const out: Array<CurrentDecision | WithheldCurrentDecision> = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const recordApprovals = (approvals.get(row.id) ?? []).filter(a => !asOf || Date.parse(a.approvedAt) <= asOf.getTime());
    const latest = recordApprovals[recordApprovals.length - 1];
    if (!latest) continue; // confirmed only through an approval; a row without one is not shown as current
    if (withheld.has(row.id)) {
      out.push({ record: withheldRecord(summaries[i]!), contentWithheld: true });
      continue;
    }
    out.push({
      record: summaries[i]!,
      ...await currentFacts(exec, workspaceId, row, latest, evidence.get(row.id) ?? [], now),
      filedIn: places.get(row.id) ?? [],
    });
  }
  return out;
}

/** The records this decision replaced, nearest first (oldest last). */
export async function replacedChain(exec: Exec, workspaceId: string, row: RecordRow, antecedent: string | null) {
  const chain: CurrentDecision['replaced'] = [];
  const seen = new Set([row.id]);
  let nextId = row.supersedesRecordId ?? antecedent;
  while (nextId && !seen.has(nextId)) {
    seen.add(nextId);
    const prev = (await exec.select().from(record).where(and(eq(record.id, nextId), eq(record.workspaceId, workspaceId))))[0];
    if (!prev) break;
    const prevApproval = (await exec.select().from(approval).where(eq(approval.recordId, prev.id))
      .orderBy(desc(approval.approvedAt)).limit(1))[0];
    chain.push({ id: prev.id, title: prev.title, approvedAt: iso(prevApproval?.approvedAt ?? null) });
    nextId = prev.supersedesRecordId ?? prevApproval?.antecedentRecordId ?? null;
  }
  return chain;
}

@Injectable()
export class ViewsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * `ai` (#18, X-POII-AI-Context): decisions derived from never-send sources show their title and ids only.
   * `asOf` (ADR-0015 §3, "as it was on"): the decisions that counted at that moment, as they were then, with the
   * approval given by then; without it, as they are now. `projectId` (an area): only those quoting a source filed there.
   */
  async currentDecisions(ctx: RequestContext, ai = false, options: PictureOptions = {}): Promise<Array<CurrentDecision | WithheldCurrentDecision>> {
    requireCapability(ctx.actor, 'read');
    return currentDecisionsOf(this.db.orm, ctx.workspace.id, ai, options);
  }

  /**
   * ADR-0015 §3, "what is still open": questions that are not rejected and that no confirmed record has replaced,
   * newest first, suggested ones included (they are open until someone answers them). `asOf`: as they stood then.
   * `projectId` (an area): only those quoting a source filed there. `ai` (#18): questions derived from never-send
   * sources show their title and ids only.
   */
  async openQuestions(ctx: RequestContext, ai = false, options: PictureOptions = {}): Promise<Array<RecordSummary | WithheldRecord>> {
    requireCapability(ctx.actor, 'read');
    const exec = this.db.orm;
    const { asOf, projectId } = options;
    let rows: RecordRow[];
    let successorsThen: Map<string, Successor> | null = null;
    if (asOf) {
      const then = await asOfState(exec, ctx.workspace.id, asOf);
      rows = then.rows.filter(r => r.kind === 'question' && r.reviewState !== 'rejected' && !then.replaced.has(r.id)).sort(byRecordedDesc);
      successorsThen = then.successors;
    } else {
      const open = exec.select().from(record).where(and(
        eq(record.workspaceId, ctx.workspace.id),
        ...stillOpen(),
      )).orderBy(desc(record.recordedAt), desc(record.id));
      rows = projectId ? await open : await open.limit(OPEN_QUESTIONS_LIMIT);
    }
    // An area keeps the questions filed there, so the limit applies after it.
    if (projectId) rows = inArea(rows, await placesOf(exec, ctx.workspace.id, rows.map(r => r.id)), projectId);
    rows = rows.slice(0, OPEN_QUESTIONS_LIMIT);
    if (!rows.length) return [];
    const built = await toSummaries(exec, rows);
    const summaries = successorsThen ? withSuccessorsAsOf(built, successorsThen) : built;
    const withheld = ai ? await neverSendRecordIds(exec, rows.map(r => r.id)) : new Set<string>();
    return summaries.map(s => (withheld.has(s.id) ? withheldRecord(s) : s));
  }

  /**
   * ADR-0015 §3, "what changed since": every change to a record from `since` on, newest first, with the record as it
   * is now. `ai` (#18): records that may not go to AI are left out. `mine=1` (ADR-0023 §9 item 2, Home's "Where you
   * stopped"): only the changes the caller's own actor made (a token's or an assistant's own actor, never the person
   * behind it), each with where its record is filed. Read-only; without it the answer is as before.
   */
  async changes(ctx: RequestContext, query: z.output<typeof ChangesQuery>, ai = false): Promise<ChangeView[]> {
    requireCapability(ctx.actor, 'read');
    const exec = this.db.orm;
    const mine = query.mine === '1';
    const rows = await exec.select({ version: recordVersion }).from(recordVersion)
      .innerJoin(record, eq(record.id, recordVersion.recordId))
      .where(and(
        eq(record.workspaceId, ctx.workspace.id),
        gte(recordVersion.changedAt, new Date(query.since)),
        mine ? eq(recordVersion.changedByActorId, ctx.actor.id) : undefined,
        ai ? eq(record.aiAllowed, true) : undefined,
      ))
      .orderBy(desc(recordVersion.changedAt), desc(recordVersion.versionNo), desc(recordVersion.id))
      .limit(query.limit);
    if (!rows.length) return [];
    const ids = [...new Set(rows.map(r => r.version.recordId))];
    const records = await exec.select().from(record).where(and(eq(record.workspaceId, ctx.workspace.id), inArray(record.id, ids)));
    const summaries = new Map((await toSummaries(exec, records)).map(s => [s.id, s]));
    const names = await actorNames(exec, rows.map(r => r.version.changedByActorId));
    const places = mine ? await placesOf(exec, ctx.workspace.id, ids) : null;
    return rows.map(({ version }) => ({
      changeKind: version.changeKind,
      versionNo: version.versionNo,
      changedAt: iso(version.changedAt)!,
      changedByDisplayName: names.get(version.changedByActorId) ?? 'Unknown',
      note: version.note,
      record: summaries.get(version.recordId)!,
      ...(places ? { filedIn: places.get(version.recordId) ?? [] } : {}),
    }));
  }
}


