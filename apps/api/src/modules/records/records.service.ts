import { Inject, Injectable } from '@nestjs/common';
import type {
  ConfirmRecordRequest, CountRecordsQuery, CreateRecordRequest, EvidenceInput, ListRecordsQuery, RecordCountResponse, RecordDetail,
  RecordListItem, RecordSummary, RejectRecordRequest, SetRecordEndRequest, SetStatusRequest, StatedRole, StatementMode, SupersedeRecordRequest, UpdateRecordRequest,
} from '@poii/contracts';
import type { WithheldRecord } from '@poii/contracts';
import { assertSourceReadableByAi, neverSendRecordIds, recordsForAi, withheldRecord } from '../../ai/disclosure.js';
import { and, asc, count, desc, eq, inArray, ne, or, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, SETTINGS } from '../../common/tokens.js';
import type { Settings } from '../../config.js';
import { newId } from '../../common/util.js';
import { approvalAuthority, requireCapability, roleOf } from '../../authorization/authorization.js';
import { activeRoleOf } from '../../common/membership.js';
import type { Db } from '../../db/client.js';
import { actor, approval, record, recordEvidence, source, sourceRevision } from '../../db/schema/index.js';
import type { Exec, RecordRow } from '../../db/types.js';
import { computeLocator } from '../../domain/locator.js';
import { DEFAULT_TIMES, mergeTimes, type TimeConflictValue, type Times } from '../../domain/times.js';
import { auditOwnChatProposal, ownChatProposal } from '../chats/chat-proposals.js';
import { findSource } from '../sources/sources.repository.js';
import { countsNow, withCurrentFacts, withQuotes } from '../views/views.service.js';
import {
  appendVersion, changeRecord, findRecord, loadDetail, recomputeRecordAiAllowed, toSummaries,
} from './records.repository.js';

type CreateRecord = z.output<typeof CreateRecordRequest>;
type UpdateRecord = z.output<typeof UpdateRecordRequest>;
type Evidence = z.output<typeof EvidenceInput>;
type Confirm = z.output<typeof ConfirmRecordRequest>;
type Reject = z.output<typeof RejectRecordRequest>;
type SetStatus = z.output<typeof SetStatusRequest>;
type Supersede = z.output<typeof SupersedeRecordRequest>;
type ListRecords = z.output<typeof ListRecordsQuery>;
type RecordFilters = z.output<typeof CountRecordsQuery>;

/** How exact the two times are, as sent or as stored. */
type PrecisionInput = { effectiveAtPrecision?: string | null; observedAtPrecision?: string | null };

const timesOf = (row: RecordRow): Times => ({
  effectiveAt: row.effectiveAt,
  effectiveAtStatus: row.effectiveAtStatus,
  observedAt: row.observedAt,
  observedAtStatus: row.observedAtStatus,
  timeConflicts: (row.timeConflicts as Times['timeConflicts']) ?? null,
  effectiveAtPrecision: row.effectiveAtPrecision,
  observedAtPrecision: row.observedAtPrecision,
});

/** The sources a record's competing time values name, lower-cased (ids are compared as PostgreSQL compares uuids). */
const conflictSourceIds = (conflicts: TimeConflictValue[] | null | undefined): Set<string> =>
  new Set((conflicts ?? []).flatMap(c => (c.sourceId ? [c.sourceId.toLowerCase()] : [])));

@Injectable()
export class RecordsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Pick<Settings, 'reopenWhenEnabled' | 'datePrecisionEnabled'>,
  ) {}

  /** ADR-0027: refused rather than dropped, so nobody believes something was kept that was not. */
  private checkPrecisionOn(input: PrecisionInput, had: PrecisionInput = {}) {
    // What the record, or the one it replaces, already says may be sent back after the setting was switched off.
    const added = (['effectiveAtPrecision', 'observedAtPrecision'] as const).some(key => input[key] && input[key] !== had[key]);
    if (added && !this.settings.datePrecisionEnabled) {
      throw badRequest('not_switched_on', 'How exact a time is cannot be recorded: POII_DATE_PRECISION_ENABLED is off');
    }
  }

  /**
   * A new candidate. `ai` (#18, X-POII-AI-Context; always for the connector, ADR-0015 §13): the caller is an AI, which
   * never sees never-send material, so evidence citing a never-send source is refused (409 ai_not_allowed), and so is a
   * competing time value naming one.
   * `fromChatId` (ADR-0020 §5): a person's own proposal from an Ask POII chat, stated by that person (`owner` or
   * `third_party`, `paraphrased`) and citing only what the chat opened (modules/chats/chat-proposals.ts). Never confirmed.
   */
  async create(ctx: RequestContext, input: CreateRecord, changeKind: 'create' | 'supersede' = 'create', ai = false): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    const id = await this.db.orm.transaction(async tx => {
      const fromChat = input.fromChatId ? await ownChatProposal(tx, ctx, input.fromChatId, input) : null;
      const attribution = await this.resolveAttribution(tx, ctx, fromChat?.attribution ?? {
        statedByActorId: input.statedByActorId ?? null, statedRole: input.statedRole, statementMode: input.statementMode,
      }, true);
      const times = mergeTimes(DEFAULT_TIMES, input, true);
      let replaced: PrecisionInput | undefined;
      // A replacement may keep the sources its predecessor's competing values name (the supersede form starts from them).
      let alreadyNamed = new Set<string>();
      if (input.supersedesRecordId) {
        const predecessor = await findRecord(tx, ctx.workspace.id, input.supersedesRecordId);
        if (predecessor.reviewState === 'rejected') throw conflict('cannot_supersede_rejected', 'A rejected record cannot be superseded');
        alreadyNamed = conflictSourceIds(timesOf(predecessor).timeConflicts);
        replaced = predecessor;
      }
      this.checkPrecisionOn(input, replaced);
      await this.checkTimeConflictSources(tx, ctx, times.timeConflicts, alreadyNamed, ai);
      const evidence = [];
      for (const item of input.evidence) evidence.push(await this.buildEvidence(tx, ctx, item, ai));
      const recordId = newId();
      const row = (await tx.insert(record).values({
        id: recordId, workspaceId: ctx.workspace.id, kind: input.kind, title: input.title, body: input.body,
        reviewState: 'candidate', lifecycleStatus: input.lifecycleStatus, ...attribution, ...times,
        supersedesRecordId: input.supersedesRecordId ?? null, aiAllowed: evidence.every(e => e.sourceAiAllowed),
        versionNo: 1, createdByActorId: ctx.actor.id,
      }).returning())[0]!;
      await tx.insert(recordEvidence).values(evidence.map(e => ({ ...e.values, recordId })));
      await appendVersion(tx, row, changeKind, ctx.actor.id, null);
      await audit(tx, ctx, changeKind === 'supersede' ? 'record.superseded' : 'record.created', 'record', recordId, {
        kind: input.kind, supersedesRecordId: input.supersedesRecordId ?? null, evidenceCount: evidence.length,
        ...(input.fromChatId ? { fromChatId: input.fromChatId } : {}),
      });
      if (fromChat) await auditOwnChatProposal(tx, ctx, input.fromChatId!, recordId, fromChat.places);
      return recordId;
    });
    return loadDetail(this.db.orm, ctx.workspace.id, id);
  }

  /** Attribution is not approval: validates who said it, in what role, and how it reached POII. */
  private async resolveAttribution(
    exec: Exec,
    ctx: RequestContext,
    wanted: { statedByActorId: string | null; statedRole: StatedRole; statementMode: StatementMode },
    statementModeChanged: boolean,
  ) {
    // ADR-0015 §13: an assistant acting through the connector states only its own candidates: stated by itself, in role
    // assistant. It can never record that the owner, or anyone else, said something.
    const assistantActing = ctx.actor.kind === 'ai_assistant';
    if (assistantActing && (wanted.statedByActorId !== ctx.actor.id || wanted.statedRole !== 'assistant')) {
      throw badRequest('attribution_mismatch', 'An assistant acting through the connector can only state its own candidates, in role assistant');
    }
    // AI output only: the AI-execution path (the system actor) and an assistant acting through the connector.
    if (wanted.statementMode === 'ai_extracted' && statementModeChanged && ctx.actor.kind !== 'system' && !assistantActing) {
      throw badRequest('ai_extracted_not_allowed', 'statementMode ai_extracted is reserved for AI output');
    }
    let statedByActorId = wanted.statedByActorId;
    // ADR-0016: "the owner" is the person whose active membership has the owner role, never an actor-row field.
    if (!statedByActorId && wanted.statedRole === 'owner' && roleOf(ctx.actor) === 'owner') {
      statedByActorId = ctx.actor.id;
    }
    // Role assistant says which assistant it was. Without one the record read "stated by unknown, role assistant"
    // (staff test, 26 Nov 2026); the form already says the assistant must be named.
    if (!statedByActorId && wanted.statedRole === 'assistant') {
      throw badRequest('attribution_mismatch', 'statedRole assistant must name an ai_assistant actor');
    }
    if (statedByActorId) {
      const stated = (await exec.select().from(actor).where(and(eq(actor.id, statedByActorId), eq(actor.workspaceId, ctx.workspace.id))))[0];
      if (!stated) throw notFound('Stated-by actor');
      if (wanted.statedRole === 'assistant' && stated.kind !== 'ai_assistant') {
        throw badRequest('attribution_mismatch', 'statedRole assistant must name an ai_assistant actor');
      }
      if (wanted.statedRole === 'owner' && !(stated.kind === 'person' && await activeRoleOf(exec, ctx.workspace.id, stated.id) === 'owner')) {
        throw badRequest('attribution_mismatch', 'statedRole owner must name the owner');
      }
      if (stated.kind === 'ai_assistant' && wanted.statedRole !== 'assistant' && wanted.statedRole !== 'unknown') {
        throw badRequest('attribution_mismatch', 'An ai_assistant actor can only be stated in role assistant');
      }
    }
    return { statedByActorId, statedRole: wanted.statedRole, statementMode: wanted.statementMode };
  }

  /**
   * The sources that competing time values name (`timeConflicts[].sourceId`). An id the record does not already name
   * (`alreadyNamed`: its own list on an edit, its predecessor's on a replacement, none on a new record) must be a source
   * of this workspace, archived ones included, as for evidence: otherwise 400 time_conflict_source_unknown, the same for
   * a deleted source and for one of another workspace, which are never told apart. An id already named is kept as it
   * is, so a record whose source was deleted since still loads and saves (its page links to a source page saying it is
   * gone). `ai`: an AI caller may not name a never-send source, already named or not (409 ai_not_allowed), as it may not cite
   * one: never-send is inherited by everything derived from a source.
   */
  private async checkTimeConflictSources(
    exec: Exec, ctx: RequestContext, conflicts: TimeConflictValue[] | null, alreadyNamed: ReadonlySet<string>, ai: boolean,
  ): Promise<void> {
    // Lower-cased id → the id as sent, first occurrence.
    const named = new Map<string, string>();
    for (const c of conflicts ?? []) if (c.sourceId && !named.has(c.sourceId.toLowerCase())) named.set(c.sourceId.toLowerCase(), c.sourceId);
    if (!named.size) return;
    const found = await exec.select({ id: source.id, aiAllowed: source.aiAllowed }).from(source)
      .where(and(eq(source.workspaceId, ctx.workspace.id), inArray(source.id, [...named.keys()])));
    const live = new Map(found.map(s => [s.id.toLowerCase(), s]));
    for (const [id, asSent] of named) {
      const src = live.get(id);
      if (!src && !alreadyNamed.has(id)) {
        throw badRequest('time_conflict_source_unknown',
          'A competing time value names a source that does not exist in this workspace: name one of its sources, or leave sourceId out',
          { sourceId: asSent });
      }
      if (src && ai) assertSourceReadableByAi(src);
    }
  }

  /** `ai`: an AI caller may not cite a never-send source, checked before anything about its text is computed. */
  private async buildEvidence(exec: Exec, ctx: RequestContext, input: Evidence, ai = false) {
    const src = await findSource(exec, ctx.workspace.id, input.sourceId);
    if (ai) assertSourceReadableByAi(src);
    const revision = input.revisionId
      ? (await exec.select({ id: sourceRevision.id, text: sourceRevision.contentText }).from(sourceRevision)
        .where(and(eq(sourceRevision.id, input.revisionId), eq(sourceRevision.sourceId, src.id))))[0]
      : (await exec.select({ id: sourceRevision.id, text: sourceRevision.contentText }).from(sourceRevision)
        .where(eq(sourceRevision.sourceId, src.id)).orderBy(desc(sourceRevision.revisionNo)).limit(1))[0];
    if (!revision) throw notFound('Revision');
    const locator = computeLocator(revision.text, revision.id, input.startChar, input.endChar);
    return {
      sourceAiAllowed: src.aiAllowed,
      values: {
        id: newId(), sourceId: src.id, originalSourceId: src.id, revisionId: revision.id, locator, role: input.role,
        anchorResult: 'exact' as const,
      },
    };
  }

  /**
   * The records of this workspace that match the list's filters, as one condition; null when nothing can match (the
   * source named by `sourceId` is quoted by no record). The list and its count share it, so they never disagree.
   */
  private async matching(ctx: RequestContext, query: RecordFilters): Promise<SQL | null> {
    let idFilter;
    if (query.sourceId) {
      const ids = (await this.db.orm.selectDistinct({ id: recordEvidence.recordId }).from(recordEvidence)
        .where(or(eq(recordEvidence.sourceId, query.sourceId), eq(recordEvidence.originalSourceId, query.sourceId)))).map(r => r.id);
      if (!ids.length) return null;
      idFilter = inArray(record.id, ids);
    }
    return and(
      eq(record.workspaceId, ctx.workspace.id),
      query.kind ? eq(record.kind, query.kind) : undefined,
      query.reviewState ? eq(record.reviewState, query.reviewState) : undefined,
      query.lifecycleStatus ? eq(record.lifecycleStatus, query.lifecycleStatus) : undefined,
      idFilter,
      ...(query.current === 'true' ? countsNow() : []),
    )!;
  }

  /**
   * `ai` (#18, X-POII-AI-Context): records derived from never-send sources show their title and ids only.
   * `current=true` (ADR-0023 §5, "Decided now"): only records that count now, exactly those of
   * `GET /v1/decisions/current` when `kind` is `decision`, each with what that view says about it (`current`).
   */
  async list(ctx: RequestContext, query: ListRecords, ai = false): Promise<Array<RecordListItem | WithheldRecord>> {
    requireCapability(ctx.actor, 'read');
    const where = await this.matching(ctx, query);
    if (!where) return [];
    const rows = await this.db.orm.select().from(record).where(where)
      .orderBy(desc(record.recordedAt), desc(record.id)).limit(query.limit).offset(query.offset);
    const summaries = await toSummaries(this.db.orm, rows);
    // In AI context the never-send ones are cut down to title and ids first, so nothing is worked out for them.
    const shown = ai ? await recordsForAi(this.db.orm, summaries) : summaries;
    const open = shown.filter((r): r is RecordSummary => !('contentWithheld' in r));
    // Serious gap 10 (ADR-0023 §6): every open row quotes the passage it rests on and says where its sources are filed.
    const { items, evidence } = await withQuotes(this.db.orm, ctx.workspace.id, open);
    let byId = new Map(items.map(r => [r.id, r]));
    if (query.current === 'true') {
      const openIds = new Set(open.map(r => r.id));
      const withFacts = await withCurrentFacts(this.db.orm, ctx.workspace.id, rows.filter(r => openIds.has(r.id)), items, evidence);
      byId = new Map(withFacts.map(r => [r.id, r]));
    }
    return shown.map(r => ('contentWithheld' in r ? r : byId.get(r.id)!));
  }

  /**
   * How many records match the list's filters: exact, one count over the same condition as the list, whatever the
   * number (the list itself gives at most 200 a page). For the menu's "Waiting for review" on every page
   * (`reviewState=candidate`). The same in AI context: the list shows a never-send record in place, so it counts.
   */
  async count(ctx: RequestContext, query: RecordFilters): Promise<RecordCountResponse> {
    requireCapability(ctx.actor, 'read');
    const where = await this.matching(ctx, query);
    if (!where) return { total: 0 };
    const row = (await this.db.orm.select({ n: count() }).from(record).where(where))[0];
    return { total: Number(row?.n ?? 0) };
  }

  /**
   * `ai` (#18, X-POII-AI-Context): a record derived from a never-send source shows its title and ids only; for any
   * other record the version snapshots are left empty, because an earlier version can hold content of evidence
   * that has since been removed.
   */
  async get(ctx: RequestContext, id: string, ai = false): Promise<RecordDetail | WithheldRecord> {
    requireCapability(ctx.actor, 'read');
    const detail = await loadDetail(this.db.orm, ctx.workspace.id, id);
    if (!ai) return detail;
    if ((await neverSendRecordIds(this.db.orm, [id])).has(id)) return withheldRecord(detail);
    return { ...detail, versions: detail.versions.map(v => ({ ...v, snapshot: {} })) };
  }

  /**
   * Edits append a version. A confirmed record's content and attribution are immutable: supersede instead. `ai`
   * (X-POII-AI-Context): a competing time value may not name a never-send source (409 ai_not_allowed).
   */
  async update(ctx: RequestContext, id: string, input: UpdateRecord, ai = false): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    await this.db.orm.transaction(async tx => {
      const row = await findRecord(tx, ctx.workspace.id, id, true);
      const changed = <K extends keyof RecordRow>(key: K, value: RecordRow[K] | undefined) => value !== undefined && value !== row[key];
      const contentChanged = changed('title', input.title) || changed('body', input.body) || changed('kind', input.kind)
        || changed('statedByActorId', input.statedByActorId) || changed('statedRole', input.statedRole)
        || changed('statementMode', input.statementMode);
      if (row.reviewState === 'confirmed') {
        requireCapability(ctx.actor, 'confirm');
        if (contentChanged) {
          throw conflict('confirmed_record_immutable', 'A confirmed record\'s title, body, kind and attribution cannot change; supersede it instead');
        }
      }
      const patch: Partial<typeof record.$inferInsert> = {};
      if (changed('title', input.title)) patch.title = input.title!;
      if (changed('body', input.body)) patch.body = input.body!;
      if (changed('kind', input.kind)) patch.kind = input.kind!;
      if (changed('statedByActorId', input.statedByActorId) || changed('statedRole', input.statedRole) || changed('statementMode', input.statementMode)) {
        const attribution = await this.resolveAttribution(tx, ctx, {
          statedByActorId: input.statedByActorId !== undefined ? input.statedByActorId : row.statedByActorId,
          statedRole: input.statedRole ?? row.statedRole,
          statementMode: input.statementMode ?? row.statementMode,
        }, changed('statementMode', input.statementMode));
        Object.assign(patch, attribution);
      }
      const statusOnly = !Object.keys(patch).length;
      if (changed('lifecycleStatus', input.lifecycleStatus)) patch.lifecycleStatus = input.lifecycleStatus!;
      const before = timesOf(row);
      this.checkPrecisionOn(input, row);
      const times = mergeTimes(before, input);
      // Only a list sent now is checked: a record whose list is left alone keeps it, whatever it names.
      if (input.timeConflicts) await this.checkTimeConflictSources(tx, ctx, input.timeConflicts, conflictSourceIds(before.timeConflicts), ai);
      if (JSON.stringify(times) !== JSON.stringify(before)) Object.assign(patch, times);
      if (!Object.keys(patch).length) return;
      await changeRecord(tx, id, patch, statusOnly ? 'status' : 'edit', ctx.actor.id, input.note ?? null);
      await audit(tx, ctx, 'record.updated', 'record', id, { fields: Object.keys(patch) });
    });
    return loadDetail(this.db.orm, ctx.workspace.id, id);
  }

  async addEvidence(ctx: RequestContext, id: string, input: Evidence, ai = false): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    await this.db.orm.transaction(async tx => {
      const row = await findRecord(tx, ctx.workspace.id, id, true);
      if (row.reviewState === 'confirmed') requireCapability(ctx.actor, 'confirm');
      const evidence = await this.buildEvidence(tx, ctx, input, ai);
      await tx.insert(recordEvidence).values({ ...evidence.values, recordId: id });
      await recomputeRecordAiAllowed(tx, [id]);
      await changeRecord(tx, id, {}, 'evidence', ctx.actor.id, `Evidence ${evidence.values.id} added`);
      await audit(tx, ctx, 'record.evidence_added', 'record', id, { evidenceId: evidence.values.id, sourceId: input.sourceId });
    });
    return loadDetail(this.db.orm, ctx.workspace.id, id);
  }

  async removeEvidence(ctx: RequestContext, id: string, evidenceId: string): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    await this.db.orm.transaction(async tx => {
      const row = await findRecord(tx, ctx.workspace.id, id, true);
      if (row.reviewState === 'confirmed') requireCapability(ctx.actor, 'confirm');
      const all = await tx.select({ id: recordEvidence.id }).from(recordEvidence).where(eq(recordEvidence.recordId, id));
      if (!all.some(e => e.id === evidenceId)) throw notFound('Evidence');
      if (all.length <= 1) throw conflict('last_evidence', 'A record keeps at least one evidence row');
      await tx.delete(recordEvidence).where(eq(recordEvidence.id, evidenceId));
      await recomputeRecordAiAllowed(tx, [id]);
      await changeRecord(tx, id, {}, 'evidence', ctx.actor.id, `Evidence ${evidenceId} removed`);
      await audit(tx, ctx, 'record.evidence_removed', 'record', id, { evidenceId });
    });
    return loadDetail(this.db.orm, ctx.workspace.id, id);
  }

  /**
   * The only way a record becomes confirmed: an approval by a person with authority, naming the antecedent. The
   * approval names who confirmed and carries the authority of their role: `owner`, or `delegated` for an approver.
   */
  async confirm(ctx: RequestContext, id: string, input: Confirm): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'confirm');
    const authority = approvalAuthority(ctx.actor);
    if (ctx.actor.kind !== 'person' || !authority) throw new AppError(403, 'authority_required', 'Only a person with authority can confirm');
    await this.db.orm.transaction(async tx => {
      const row = await findRecord(tx, ctx.workspace.id, id, true);
      if (row.reviewState === 'rejected') throw conflict('record_rejected', 'A rejected record cannot be confirmed');
      if (row.reviewState === 'confirmed') throw conflict('already_confirmed', 'The record is already confirmed');
      const antecedentRecordId = input.antecedentRecordId ?? row.supersedesRecordId ?? null;
      if (antecedentRecordId) {
        if (antecedentRecordId === id) throw badRequest('invalid_antecedent', 'A record cannot replace itself');
        await findRecord(tx, ctx.workspace.id, antecedentRecordId);
      }
      const approvalId = newId();
      await tx.insert(approval).values({
        id: approvalId, recordId: id, approvedByActorId: ctx.actor.id, authority, antecedentRecordId, note: input.note ?? null,
      });
      await changeRecord(tx, id, { reviewState: 'confirmed' }, 'confirm', ctx.actor.id, input.note ?? null);
      await audit(tx, ctx, 'record.confirmed', 'record', id, { approvalId, authority, antecedentRecordId });
    });
    return loadDetail(this.db.orm, ctx.workspace.id, id);
  }

  async reject(ctx: RequestContext, id: string, input: Reject): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'confirm');
    if (input.reopenWhen !== undefined && !this.settings.reopenWhenEnabled) {
      throw badRequest('not_switched_on', 'What would reopen a record cannot be recorded: POII_REOPEN_WHEN_ENABLED is off');
    }
    await this.db.orm.transaction(async tx => {
      const row = await findRecord(tx, ctx.workspace.id, id, true);
      if (row.reviewState === 'rejected') throw conflict('already_rejected', 'The record is already rejected');
      if (row.reviewState === 'confirmed') throw conflict('already_confirmed', 'A confirmed record cannot be rejected; supersede it instead');
      await changeRecord(tx, id, { reviewState: 'rejected', rejectedAt: new Date(), rejectionReason: input.reason, reopenWhen: input.reopenWhen ?? null }, 'reject', ctx.actor.id, input.reason);
      await audit(tx, ctx, 'record.rejected', 'record', id, {
        reason: input.reason, ...(input.reopenWhen ? { reopenWhen: input.reopenWhen } : {}), authority: approvalAuthority(ctx.actor),
      });
    });
    return loadDetail(this.db.orm, ctx.workspace.id, id);
  }

  async setStatus(ctx: RequestContext, id: string, input: SetStatus): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    await this.db.orm.transaction(async tx => {
      const row = await findRecord(tx, ctx.workspace.id, id, true);
      if (row.reviewState === 'confirmed') requireCapability(ctx.actor, 'confirm');
      this.checkPrecisionOn(input, row);
      const times = mergeTimes(timesOf(row), {
        observedAt: input.observedAt, observedAtStatus: input.observedAtStatus, observedAtPrecision: input.observedAtPrecision,
      });
      await changeRecord(tx, id, {
        lifecycleStatus: input.lifecycleStatus, observedAt: times.observedAt, observedAtStatus: times.observedAtStatus,
        observedAtPrecision: times.observedAtPrecision,
      }, 'status', ctx.actor.id, input.note ?? null);
      await audit(tx, ctx, 'record.status_set', 'record', id, {
        from: row.lifecycleStatus, to: input.lifecycleStatus, observedAtStatus: times.observedAtStatus,
      });
    });
    return loadDetail(this.db.orm, ctx.workspace.id, id);
  }

  /**
   * ADR-0027: when it stopped being true, and until when it is meant to be. Whether the record counts as current does not
   * change: only a confirmed replacement does that. The page and every pack say the date beside it.
   */
  async setEnd(ctx: RequestContext, id: string, input: SetRecordEndRequest): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    await this.db.orm.transaction(async tx => {
      const row = await findRecord(tx, ctx.workspace.id, id, true);
      if (row.reviewState === 'rejected') throw conflict('already_rejected', 'A rejected record never held, so it cannot end');
      if (row.reviewState === 'confirmed') requireCapability(ctx.actor, 'confirm');
      const pick = (value: string | null | undefined, had: Date | null) => (value === undefined ? had : value === null ? null : new Date(value));
      const endedAt = pick(input.endedAt, row.endedAt);
      const trueUntil = pick(input.trueUntil, row.trueUntil);
      if (input.endedAt && endedAt!.getTime() > Date.now()) {
        throw badRequest('end_in_the_future', 'endedAt is in the future: use trueUntil for a date still to come');
      }
      const start = row.effectiveAtStatus === 'known' ? row.effectiveAt : null;
      for (const [name, value, asked] of [['endedAt', endedAt, input.endedAt], ['trueUntil', trueUntil, input.trueUntil]] as const) {
        if (asked && start && value! < start) throw badRequest('end_before_start', `${name} is before the time the record holds from`);
      }
      if (endedAt?.getTime() === row.endedAt?.getTime() && trueUntil?.getTime() === row.trueUntil?.getTime()) return;
      await changeRecord(tx, id, { endedAt, trueUntil }, 'edit', ctx.actor.id, input.note ?? null);
      await audit(tx, ctx, 'record.end_set', 'record', id, { endedAt: endedAt?.toISOString() ?? null, trueUntil: trueUntil?.toISOString() ?? null });
    });
    return loadDetail(this.db.orm, ctx.workspace.id, id);
  }

  /** A new candidate that replaces :id once confirmed. The old record is unaffected until then. */
  async supersede(ctx: RequestContext, id: string, input: Supersede, ai = false): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    return this.create(ctx, { ...input, supersedesRecordId: id }, 'supersede', ai);
  }

  async remove(ctx: RequestContext, id: string): Promise<void> {
    requireCapability(ctx.actor, 'delete');
    await this.db.orm.transaction(async tx => {
      const row = await findRecord(tx, ctx.workspace.id, id, true);
      const confirmedSuccessors = await tx.select({ id: record.id }).from(record)
        .where(and(eq(record.supersedesRecordId, id), eq(record.reviewState, 'confirmed')));
      const citingApprovals = await tx.select({ id: approval.id, recordId: approval.recordId }).from(approval)
        .where(and(eq(approval.antecedentRecordId, id), ne(approval.recordId, id)));
      if (confirmedSuccessors.length || citingApprovals.length) {
        throw conflict('record_has_confirmed_successor', 'A confirmed successor cites this record; it cannot be deleted', {
          successorIds: [...new Set([...confirmedSuccessors.map(r => r.id), ...citingApprovals.map(a => a.recordId)])],
        });
      }
      const pendingSuccessors = await tx.select({ id: record.id }).from(record).where(eq(record.supersedesRecordId, id))
        .orderBy(asc(record.recordedAt));
      for (const successor of pendingSuccessors) {
        await changeRecord(tx, successor.id, { supersedesRecordId: null }, 'edit', ctx.actor.id, `Predecessor ${id} was deleted`);
      }
      await tx.delete(record).where(eq(record.id, id));
      await audit(tx, ctx, 'record.deleted', 'record', id, {
        kind: row.kind, reviewState: row.reviewState, detachedSuccessorIds: pendingSuccessors.map(s => s.id),
      });
    });
  }

}
