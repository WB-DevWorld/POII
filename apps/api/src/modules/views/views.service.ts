import { Inject, Injectable } from '@nestjs/common';
import type {
  ApprovalView, ChangesQuery, ChangeView, CurrentDecision, EvidenceView, RecordCurrentFacts, RecordListItem, RecordPlace, RecordSummary,
  ReplacedByEntry, WithheldCurrentDecision, WithheldRecord,
} from '@poii/contracts';
import { DECISIONS_PAGE_DEFAULT, REPLACE_FOUND, REPLACE_SHOWN } from '@poii/contracts';
import type { z } from 'zod';
import { and, count, desc, eq, getTableColumns, gte, ilike, inArray, lt, ne, sql, type SQL } from 'drizzle-orm';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { chunk, iso } from '../../common/util.js';
import { requireCapability } from '../../authorization/authorization.js';
import { neverSendRecordIds, withheldRecord } from '../../ai/disclosure.js';
import type { Db } from '../../db/client.js';
import { approval, record, recordVersion } from '../../db/schema/index.js';
import type { Exec, RecordRow } from '../../db/types.js';
import { actorNames, loadApprovals, loadEvidence, toSummaries } from '../records/records.repository.js';
import { asOfState, byRecordedDesc, endOfMillisecond, placesOf, withSuccessorsAsOf, type Successor } from './as-of.js';
import { CHAIN_SHOWN, CHAIN_WHOLE, decisionsThatReplaced, replacedChains, type ReplacedChain } from './chains.js';
import { decodeCursor, encodeCursor, type Cursor } from './cursor.js';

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

/** How many records a read that must be complete takes at a time. */
const BATCH = 500;

/** Newest first; the id settles records made at the same moment, so the order is the same on every read. */
const NEWEST_FIRST = [desc(record.recordedAt), desc(record.id)];
/** The recorded time to the microsecond, as the database compares it: a `Date` keeps only milliseconds. */
const EXACT_TIME = sql<string>`to_char(${record.recordedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const afterCursor = (cursor: Cursor | null): SQL | undefined =>
  (cursor ? sql`(${record.recordedAt}, ${record.id}) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : undefined);

interface PlacedRow { row: RecordRow; cursor: Cursor }

/** The records matching `where` after `cursor`, newest first, each with its own place in that order. */
async function rowsAfter(exec: Exec, where: Array<SQL | undefined>, cursor: Cursor | null, limit: number): Promise<PlacedRow[]> {
  const rows = await exec.select({ ...getTableColumns(record), exactTime: EXACT_TIME }).from(record)
    .where(and(...where, afterCursor(cursor))).orderBy(...NEWEST_FIRST).limit(limit);
  return rows.map(({ exactTime, ...row }) => ({ row, cursor: { at: exactTime, id: row.id } }));
}

/** Every record matching `where`, newest first, read BATCH at a time. */
async function* batches(exec: Exec, where: Array<SQL | undefined>): AsyncGenerator<RecordRow[]> {
  for (let cursor: Cursor | null = null; ;) {
    const found: PlacedRow[] = await rowsAfter(exec, where, cursor, BATCH);
    if (found.length) yield found.map(f => f.row);
    if (found.length < BATCH) return;
    cursor = found.at(-1)!.cursor;
  }
}

/**
 * Confirmed records with no confirmed successor: nothing supersedes them and no confirmed record's approval
 * names them as antecedent. Derived on every call; nothing stores "current". Every one of them, a batch at a time.
 */
export function currentRecordBatches(exec: Exec, workspaceId: string, kinds: ReadonlyArray<RecordRow['kind']> | null): AsyncGenerator<RecordRow[]> {
  return batches(exec, [eq(record.workspaceId, workspaceId), kinds ? inArray(record.kind, [...kinds]) : undefined, ...confirmedAndNotReplaced()]);
}

/** `currentRecordBatches` as one list, for a reader that needs them all at once. */
export async function currentRecordRows(exec: Exec, workspaceId: string, kind: RecordRow['kind'] | null): Promise<RecordRow[]> {
  const out: RecordRow[] = [];
  for await (const rows of currentRecordBatches(exec, workspaceId, kind ? [kind] : null)) out.push(...rows);
  return out;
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
function currentFacts(row: RecordRow, latest: ApprovalView, chain: ReplacedChain, evidence: EvidenceView[], now: Date): RecordCurrentFacts {
  return {
    approval: latest,
    replaced: chain.replaced,
    ...(chain.more ? { replacedMore: true } : {}),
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
  const latestOf = new Map(rows.map(r => [r.id, (approvals.get(r.id) ?? []).at(-1)]));
  const chains = await replacedChains(exec, workspaceId, rows.map(r => ({ id: r.id, next: firstLink(r, latestOf.get(r.id)) })));
  const now = new Date();
  return rows.map((row, i) => {
    const latest = latestOf.get(row.id);
    return latest ? { ...items[i]!, current: currentFacts(row, latest, chains.get(row.id)!, evidence.get(row.id) ?? [], now) } : items[i]!;
  });
}

/** The first record a decision replaced: its own predecessor, else the one its approval names. */
const firstLink = (row: RecordRow, latest: ApprovalView | undefined): string | null => row.supersedesRecordId ?? latest?.antecedentRecordId ?? null;

/** The rule of a decision in force now, over `record`: what every read of the current decisions below shares. */
const decisionInForce = (): SQL => and(eq(record.kind, 'decision'), ...countsNow())!;

/** The records quoting a source filed in the project, or in a folder of it, while the project is in use (as `placesOf`). */
function quotesFrom(workspaceId: string, projectId: string): SQL {
  return sql`${record.id} IN (SELECT e.record_id FROM record_evidence e
    WHERE EXISTS (SELECT 1 FROM project p WHERE p.id = ${projectId} AND p.archived_at IS NULL)
      AND (e.source_id IN (SELECT source_id FROM source_project WHERE workspace_id = ${workspaceId} AND project_id = ${projectId})
        OR e.source_id IN (SELECT fs.source_id FROM folder_source fs JOIN folder f ON f.id = fs.folder_id
          WHERE fs.workspace_id = ${workspaceId} AND f.project_id = ${projectId})))`;
}

const inForceIn = (workspaceId: string, projectId?: string): SQL[] =>
  [eq(record.workspaceId, workspaceId), decisionInForce(), ...(projectId ? [quotesFrom(workspaceId, projectId)] : [])];

interface AsOfDecisions { rows: RecordRow[]; successors: Map<string, Successor> }

/** The decisions that counted at `asOf`, as they were then, newest first; in an area, those quoting a source filed there now. */
async function decisionsAsOf(exec: Exec, workspaceId: string, asOf: Date, projectId?: string): Promise<AsOfDecisions> {
  const then = await asOfState(exec, workspaceId, asOf);
  // Confirmed only through an approval; a row without one by then is not shown as current.
  const approved = new Set((await exec.selectDistinct({ id: approval.recordId }).from(approval)
    .innerJoin(record, eq(record.id, approval.recordId))
    .where(and(eq(record.workspaceId, workspaceId), lt(approval.approvedAt, endOfMillisecond(asOf))))).map(r => r.id));
  const here = projectId
    ? new Set((await exec.select({ id: record.id }).from(record).where(and(eq(record.workspaceId, workspaceId), quotesFrom(workspaceId, projectId)))).map(r => r.id))
    : null;
  const rows = then.rows
    .filter(r => r.kind === 'decision' && r.reviewState === 'confirmed' && !then.replaced.has(r.id) && approved.has(r.id) && (!here || here.has(r.id)))
    .sort(byRecordedDesc);
  return { rows, successors: then.successors };
}

interface BuildOptions { ai?: boolean; asOf?: Date; successors?: Map<string, Successor>; chain?: number; now?: Date }

/** The rows as the current decisions show them, in their order: one read of each part for all of them. */
async function decisionViews(
  exec: Exec, workspaceId: string, rows: RecordRow[], { ai = false, asOf, successors, chain = CHAIN_SHOWN, now = asOf ?? new Date() }: BuildOptions = {},
): Promise<Array<CurrentDecision | WithheldCurrentDecision>> {
  if (!rows.length) return [];
  const ids = rows.map(r => r.id);
  const built = await toSummaries(exec, rows);
  const summaries = successors ? withSuccessorsAsOf(built, successors) : built;
  const places = await placesOf(exec, workspaceId, ids);
  const evidence = await loadEvidence(exec, ids);
  const approvals = await loadApprovals(exec, ids);
  const withheld = ai ? await neverSendRecordIds(exec, ids) : new Set<string>();
  const latestOf = new Map(rows.map(r => [r.id, (approvals.get(r.id) ?? []).filter(a => !asOf || Date.parse(a.approvedAt) <= asOf.getTime()).at(-1)]));
  const open = rows.filter(r => latestOf.get(r.id) && !withheld.has(r.id));
  const chains = await replacedChains(exec, workspaceId, open.map(r => ({ id: r.id, next: firstLink(r, latestOf.get(r.id)) })), chain);
  return rows.flatMap((row, i): Array<CurrentDecision | WithheldCurrentDecision> => {
    const latest = latestOf.get(row.id);
    if (!latest) return [];
    if (withheld.has(row.id)) return [{ record: withheldRecord(summaries[i]!), contentWithheld: true }];
    return [{
      record: summaries[i]!,
      ...currentFacts(row, latest, chains.get(row.id)!, evidence.get(row.id) ?? [], now),
      filedIn: places.get(row.id) ?? [],
    }];
  });
}

/**
 * Every current decision (the rule of `GET /v1/decisions/current`) of one workspace, for a read that must be complete,
 * without the capability check: a share link (modules/sharing, ADR-0016 §6) reads its own workspace's picture. Read a
 * batch at a time, each decision with its whole chain. A page or a client reads `currentDecisionsPageOf` instead.
 * `ai`, `asOf` and `projectId` as there.
 */
export async function currentDecisionsOf(
  exec: Exec, workspaceId: string, ai = false, options: PictureOptions = {},
): Promise<Array<CurrentDecision | WithheldCurrentDecision>> {
  const { asOf, projectId } = options;
  const out: Array<CurrentDecision | WithheldCurrentDecision> = [];
  if (asOf) {
    const { rows, successors } = await decisionsAsOf(exec, workspaceId, asOf, projectId);
    for (const part of chunk(rows, BATCH)) out.push(...await decisionViews(exec, workspaceId, part, { ai, asOf, successors, chain: CHAIN_WHOLE }));
    return out;
  }
  for await (const part of batches(exec, inForceIn(workspaceId, projectId))) {
    out.push(...await decisionViews(exec, workspaceId, part, { ai, chain: CHAIN_WHOLE }));
  }
  return out;
}

/** The most a page of current decisions weighs as JSON (owner's page budget: 150 KB): a page of long ones ends earlier. */
export const DECISIONS_PAGE_BYTES = 140_000;

export interface DecisionsPageOptions extends PictureOptions { limit?: number; cursor?: string }
export interface DecisionsPage<T = CurrentDecision | WithheldCurrentDecision> {
  items: T[];
  /** How many there are in all, whatever the page. */
  total: number;
  /** Where the next page starts; null when this is the last. */
  nextCursor: string | null;
}

/**
 * One page of the current decisions (`GET /v1/decisions/current`), newest first, without the capability check.
 * `ai` (#18, X-POII-AI-Context): decisions derived from never-send sources show their title and ids only.
 * `asOf` (ADR-0015 §3, "as it was on"): the decisions that counted at that moment, as they were then, with the
 * approval given by then; without it, as they are now. `projectId` (an area): only those quoting a source filed there.
 * A page holds at most `limit` decisions and DECISIONS_PAGE_BYTES of them (always one); `nextCursor` goes on after the
 * last one given, so a walk meets every decision once.
 */
export async function currentDecisionsPageOf(
  exec: Exec, workspaceId: string, ai = false, options: DecisionsPageOptions = {},
): Promise<DecisionsPage> {
  const { asOf, projectId, limit = DECISIONS_PAGE_DEFAULT } = options;
  const cursor = options.cursor === undefined ? null : decodeCursor(options.cursor);
  let found: PlacedRow[];
  let total: number;
  let successors: Map<string, Successor> | undefined;
  if (asOf) {
    const then = await decisionsAsOf(exec, workspaceId, asOf, projectId);
    successors = then.successors;
    total = then.rows.length;
    const from = cursor ? { recordedAt: new Date(cursor.at), id: cursor.id } as RecordRow : null;
    found = then.rows.filter(r => !from || byRecordedDesc(from, r) < 0).slice(0, limit + 1)
      .map(row => ({ row, cursor: { at: iso(row.recordedAt), id: row.id } }));
  } else {
    const where = inForceIn(workspaceId, projectId);
    total = Number((await exec.select({ n: count() }).from(record).where(and(...where)))[0]?.n ?? 0);
    found = limit > 0 ? await rowsAfter(exec, where, cursor, limit + 1) : [];
  }
  const page = found.slice(0, limit);
  const items = await decisionViews(exec, workspaceId, page.map(f => f.row), { ai, asOf, successors });
  let kept = 0;
  for (let bytes = 0; kept < items.length; kept++) {
    bytes += Buffer.byteLength(JSON.stringify(items[kept])) + 1;
    if (kept > 0 && bytes > DECISIONS_PAGE_BYTES) break;
  }
  const last = kept < items.length ? page.find(f => f.row.id === items[kept - 1]!.record.id) : found.length > limit ? page.at(-1) : undefined;
  return { items: items.slice(0, kept), total, nextCursor: last ? encodeCursor(last.cursor) : null };
}

/** The records this decision replaced, nearest first (oldest last): the whole chain of one record. */
export async function replacedChain(exec: Exec, workspaceId: string, row: RecordRow, antecedent: string | null) {
  const chains = await replacedChains(exec, workspaceId, [{ id: row.id, next: row.supersedesRecordId ?? antecedent }], CHAIN_WHOLE);
  return chains.get(row.id)!.replaced;
}

@Injectable()
export class ViewsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** One page of the current decisions, with how many there are and where the next page starts (`currentDecisionsPageOf`). */
  async currentDecisionsPage(ctx: RequestContext, ai = false, options: DecisionsPageOptions = {}): Promise<DecisionsPage> {
    requireCapability(ctx.actor, 'read');
    return currentDecisionsPageOf(this.db.orm, ctx.workspace.id, ai, options);
  }

  /** How many decisions count now. */
  async countCurrentDecisions(ctx: RequestContext): Promise<number> {
    requireCapability(ctx.actor, 'read');
    return Number((await this.db.orm.select({ n: count() }).from(record).where(and(...inForceIn(ctx.workspace.id))))[0]?.n ?? 0);
  }

  /**
   * For a person's page: of the current decisions, those among `ids` and, with `staleLimit`, the first ones last seen in
   * practice too long ago; each newest first, all read together.
   */
  async currentDecisionsAmong(ctx: RequestContext, ids: Iterable<string>, staleLimit = 0): Promise<{ among: CurrentDecision[]; stale: CurrentDecision[] }> {
    requireCapability(ctx.actor, 'read');
    const exec = this.db.orm;
    const now = new Date();
    const where = inForceIn(ctx.workspace.id);
    const wanted = [...new Set(ids)];
    const [amongRows, staleRows] = await Promise.all([
      wanted.length ? exec.select().from(record).where(and(...where, inArray(record.id, wanted))).orderBy(...NEWEST_FIRST) : [],
      staleLimit > 0
        ? exec.select().from(record).where(and(...where, eq(record.observedAtStatus, 'known'), lt(record.observedAt, new Date(now.getTime() - STALE_AFTER_MS))))
          .orderBy(...NEWEST_FIRST).limit(staleLimit)
        : [],
    ]);
    const rows = [...new Map([...amongRows, ...staleRows].map(r => [r.id, r])).values()];
    const byId = new Map((await decisionViews(exec, ctx.workspace.id, rows, { now }) as CurrentDecision[]).map(d => [d.record.id, d]));
    return { among: amongRows.flatMap(r => byId.get(r.id) ?? []), stale: staleRows.flatMap(r => byId.get(r.id) ?? []) };
  }

  /**
   * What the decisions in force replaced: for each of `records` (ids, or every record quoting a passage of `sourceId`)
   * that one of them replaced, the decision that took its place. `named`: see `decisionsThatReplaced`.
   */
  async replacedBy(ctx: RequestContext, records: string[] | { sourceId: string }, named = true): Promise<ReplacedByEntry[]> {
    requireCapability(ctx.actor, 'read');
    const targets = Array.isArray(records)
      ? records
      : sql`SELECT DISTINCT e.record_id FROM record_evidence e JOIN record r ON r.id = e.record_id
          WHERE e.source_id = ${records.sourceId} AND r.workspace_id = ${ctx.workspace.id}`;
    return decisionsThatReplaced(this.db.orm, ctx.workspace.id, targets, decisionInForce(), named);
  }

  /**
   * The decisions a record may replace: every decision in force but itself. With words, those whose title holds each of
   * them (REPLACE_FOUND of them); without, the newest (REPLACE_SHOWN). `total`: how many there are besides the record.
   */
  async replaceChoices(ctx: RequestContext, recordId: string, query = ''): Promise<{ total: number; shown: CurrentDecision[] }> {
    requireCapability(ctx.actor, 'read');
    const exec = this.db.orm;
    const others = [...inForceIn(ctx.workspace.id), ne(record.id, recordId)];
    const words = query.split(/\s+/).filter(Boolean);
    const [counted, rows] = await Promise.all([
      exec.select({ n: count() }).from(record).where(and(...others)),
      exec.select().from(record)
        .where(and(...others, ...words.map(w => ilike(record.title, `%${w.replace(/[\\%_]/g, c => `\\${c}`)}%`))))
        .orderBy(...NEWEST_FIRST).limit(words.length ? REPLACE_FOUND : REPLACE_SHOWN),
    ]);
    return { total: Number(counted[0]?.n ?? 0), shown: await decisionViews(exec, ctx.workspace.id, rows) as CurrentDecision[] };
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


