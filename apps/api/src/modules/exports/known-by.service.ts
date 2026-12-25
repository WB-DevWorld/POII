// "Do your AI tools know?" (ADR-0015 §3, the decision page): what AI tools were last given about one record. Read-only:
// it compares the newest stored export runs with the record's history, and never builds, sends or changes anything.
//
// - Files for coding agents (AGENTS.md and CLAUDE.md, #19): the newest run's manifest names what it included and
//   what it withheld.
// - Context packs made for AI (ADR-0008): the newest few, read back from storage, since a pack's manifest lists its
//   sources but not its records.
// - Tokens: a tool that reads POII through a token sees the record as it is now on its next request.
import { Inject, Injectable } from '@nestjs/common';
import {
  AGENT_INSTRUCTIONS_FORMAT, CONTEXT_PACK_FORMAT, KNOWN_BY_PACKS, type KnownByState, type RecordKnownBy,
} from '@poii/contracts';
import { and, desc, eq, gt, isNull, max, or, sql } from 'drizzle-orm';
import { canManageAccess, requireCapability } from '../../authorization/authorization.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, STORAGE_PORT } from '../../common/tokens.js';
import { iso } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { actor, approval, exportRun, ownerToken, record, recordVersion } from '../../db/schema/index.js';
import type { Exec, RecordRow } from '../../db/types.js';
import { AGENT_INSTRUCTION_KINDS } from '../../domain/agent-instructions-export.js';
import type { StoragePort } from '../../ports/storage.js';
import { findRecord } from '../records/records.repository.js';

/** Newest export runs looked through for the newest agent files and packs for AI (backups are never among them). */
const RUNS_LOOKED_AT = 50;

type ExportRunRow = typeof exportRun.$inferSelect;
interface PackContent { title: string | null; records: Map<string, boolean>; excluded: Set<string> }

/** True when the record counts now: confirmed, and no record confirmed since has replaced it (as views.service). */
async function countsNow(exec: Exec, workspaceId: string, id: string): Promise<boolean> {
  const rows = await exec.select({ id: record.id }).from(record).where(and(
    eq(record.workspaceId, workspaceId),
    eq(record.id, id),
    eq(record.reviewState, 'confirmed'),
    sql`NOT EXISTS (SELECT 1 FROM record s WHERE s.supersedes_record_id = ${record.id} AND s.review_state = 'confirmed')`,
    sql`NOT EXISTS (SELECT 1 FROM approval a JOIN record s ON s.id = a.record_id
      WHERE a.antecedent_record_id = ${record.id} AND s.review_state = 'confirmed' AND s.id <> ${record.id})`,
  ));
  return rows.length > 0;
}

/**
 * The record's last change, or, when a confirmed record replaced it, the confirmation of the replacement if that came
 * later: either way, what a tool must have seen to know the record as it stands.
 */
async function lastChangeOf(exec: Exec, row: RecordRow): Promise<Date> {
  const own = (await exec.select({ at: max(recordVersion.changedAt) }).from(recordVersion).where(eq(recordVersion.recordId, row.id)))[0]?.at;
  const replacedAt = (await exec.select({ at: max(approval.approvedAt) }).from(approval)
    .innerJoin(record, eq(record.id, approval.recordId))
    .where(and(
      eq(record.reviewState, 'confirmed'),
      or(eq(record.supersedesRecordId, row.id), eq(approval.antecedentRecordId, row.id)),
      sql`${record.id} <> ${row.id}`,
    )))[0]?.at;
  const times = [own ?? row.updatedAt, replacedAt].filter((t): t is Date => t instanceof Date);
  return new Date(Math.max(...times.map(t => t.getTime())));
}

/**
 * What one export run, made at `made`, tells a tool about the record. `presentedAsCurrent`: the run presents the record
 * as counting. `leftOutWhenNotCounting`: the run holds exactly the records that count (files for coding agents), so
 * leaving out one that no longer counts is up to date; a pack holds what its selection took, so it is "not included".
 */
export function knownByState(input: {
  withheld: boolean; included: boolean; presentedAsCurrent: boolean; counts: boolean; made: Date; lastChangedAt: Date; leftOutWhenNotCounting: boolean;
}): KnownByState {
  if (input.withheld) return 'withheld';
  if (input.included) {
    return input.made.getTime() >= input.lastChangedAt.getTime() && input.presentedAsCurrent === input.counts ? 'up_to_date' : 'out_of_date';
  }
  if (!input.leftOutWhenNotCounting) return 'not_included';
  return input.counts ? 'out_of_date' : 'up_to_date';
}

@Injectable()
export class KnownByService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
  ) {}

  async knownBy(ctx: RequestContext, id: string): Promise<RecordKnownBy> {
    requireCapability(ctx.actor, 'read');
    const exec = this.db.orm;
    const ws = ctx.workspace.id;
    const row = await findRecord(exec, ws, id);
    const counts = await countsNow(exec, ws, id);
    const lastChangedAt = await lastChangeOf(exec, row);

    const runs = await exec.select().from(exportRun)
      .where(and(eq(exportRun.workspaceId, ws), eq(exportRun.kind, 'context_pack')))
      .orderBy(desc(exportRun.createdAt), desc(exportRun.id)).limit(RUNS_LOOKED_AT);
    const formatOf = (run: ExportRunRow) => (run.manifest as { format?: unknown }).format;

    // Files for coding agents: they hold every current decision and requirement, and nothing else.
    const agentRun = runs.find(r => formatOf(r) === AGENT_INSTRUCTIONS_FORMAT);
    let agentFiles: RecordKnownBy['agentFiles'] = null;
    if (agentRun) {
      const manifest = agentRun.manifest as { included?: Array<{ recordId?: unknown }>; withheld?: Array<{ recordId?: unknown }> };
      const agentKind = AGENT_INSTRUCTION_KINDS.includes(row.kind);
      const included = (manifest.included ?? []).some(x => x.recordId === id);
      agentFiles = {
        exportRunId: agentRun.id,
        generatedAt: iso(agentRun.createdAt),
        state: agentKind
          ? knownByState({
            withheld: (manifest.withheld ?? []).some(x => x.recordId === id), included, presentedAsCurrent: true, counts,
            made: agentRun.createdAt, lastChangedAt, leftOutWhenNotCounting: true,
          })
          : 'not_included',
      };
    }

    // Packs made for AI: what each one says about the record, read back from the stored pack.
    const packs: RecordKnownBy['packs'] = [];
    for (const run of runs) {
      if (packs.length >= KNOWN_BY_PACKS) break;
      if (formatOf(run) !== CONTEXT_PACK_FORMAT || (run.manifest as { destination?: unknown }).destination !== 'ai') continue;
      const content = await this.packContent(run);
      if (!content) continue; // its stored file is gone: nothing can be said about it
      const presented = content.records.get(id);
      packs.push({
        exportRunId: run.id,
        title: content.title,
        generatedAt: iso(run.createdAt),
        state: knownByState({
          withheld: content.excluded.has(id), included: presented !== undefined, presentedAsCurrent: presented ?? false, counts,
          made: run.createdAt, lastChangedAt, leftOutWhenNotCounting: false,
        }),
      });
    }

    // Tokens that work now: tools behind them read POII as it is.
    const now = new Date();
    const live = await exec.select({ name: ownerToken.name, lastUsedAt: ownerToken.lastUsedAt })
      .from(ownerToken)
      .innerJoin(actor, eq(actor.id, ownerToken.actorId))
      // ADR-0026: a capture token reads nothing, so no tool reads POII through one.
      .where(and(eq(ownerToken.workspaceId, ws), isNull(ownerToken.revokedAt), isNull(actor.revokedAt), gt(ownerToken.expiresAt, now),
        isNull(ownerToken.captureConnectionId)))
      .orderBy(sql`${ownerToken.lastUsedAt} DESC NULLS LAST`, ownerToken.name);

    return {
      recordId: row.id,
      lastChangedAt: iso(lastChangedAt),
      counts,
      aiAllowed: row.aiAllowed,
      agentFiles,
      packs,
      liveReaders: canManageAccess(ctx.actor) ? live.map(t => ({ name: t.name, lastUsedAt: iso(t.lastUsedAt) })) : [],
      liveReaderCount: live.length,
    };
  }

  /** A stored context pack's records (id → presented as current) and the records it withheld; null when unreadable. */
  private async packContent(run: ExportRunRow): Promise<PackContent | null> {
    if (!run.storageKey) return null;
    let parsed: unknown;
    try {
      const bytes = await this.storage.get(run.storageKey);
      if (!bytes) return null;
      parsed = JSON.parse(Buffer.from(bytes).toString('utf8'));
    } catch {
      return null;
    }
    const json = (parsed as { json?: { title?: unknown; records?: unknown; excludedRecords?: unknown } }).json;
    if (!json || !Array.isArray(json.records)) return null;
    const records = new Map<string, boolean>();
    for (const r of json.records as Array<{ id?: unknown; current?: unknown }>) {
      if (typeof r.id === 'string') records.set(r.id, r.current === true);
    }
    const excluded = new Set<string>();
    for (const r of (Array.isArray(json.excludedRecords) ? json.excludedRecords : []) as Array<{ recordId?: unknown }>) {
      if (typeof r.recordId === 'string') excluded.add(r.recordId);
    }
    const selectionTitle = (run.selection as { title?: unknown }).title;
    const title = typeof json.title === 'string' ? json.title : typeof selectionTitle === 'string' ? selectionTitle : null;
    return { title, records, excluded };
  }
}
