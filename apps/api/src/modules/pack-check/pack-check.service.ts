// Is this pack still current? Compares a stored context pack with the records as they are now. Read only: the pack is
// never changed, and no new one is made.
import { Inject, Injectable } from '@nestjs/common';
import {
  CONTEXT_PACK_FORMAT, ContextPackRequest, type PackChange, type PackCheckQuery, type PackCheckRecord, type PackCheckResponse,
  packCheckNotLookedAt,
} from '@poii/contracts';
import { and, count, eq, inArray, notInArray } from 'drizzle-orm';
import { requireCapability } from '../../authorization/authorization.js';
import { conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { canonicalJson, iso } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { exportRun, record } from '../../db/schema/index.js';
import type { PackRecord } from '../../domain/context-pack.js';
import { packChangesOf, type RecordNow } from '../../domain/pack-check.js';
import { currentIds, ExportsService, packSelection } from '../exports/exports.service.js';
import { loadEvidence, toSummaries } from '../records/records.repository.js';

@Injectable()
export class PackCheckService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ExportsService) private readonly exportsService: ExportsService,
  ) {}

  async check(ctx: RequestContext, id: string, query: PackCheckQuery, ai: boolean): Promise<PackCheckResponse> {
    requireCapability(ctx.actor, 'read');
    const exec = this.db.orm;
    const ws = ctx.workspace.id;
    const run = (await exec.select().from(exportRun).where(and(eq(exportRun.id, id), eq(exportRun.workspaceId, ws))))[0];
    if (!run) throw notFound('Export');
    if (run.kind !== 'context_pack' || run.manifest.format !== CONTEXT_PACK_FORMAT) {
      throw conflict('not_a_context_pack', 'Only a context pack can be compared with the records as they are now', { exportRunId: run.id });
    }
    // The same door as opening the pack: in AI context a pack that an AI may no longer read is refused here too.
    const stored = await this.exportsService.get(ctx, id, ai) as { json: { records: PackRecord[] } };
    const packed = stored.json.records;
    const ids = packed.map(r => r.id);

    const rows = ids.length ? await exec.select().from(record).where(and(eq(record.workspaceId, ws), inArray(record.id, ids))) : [];
    const found = rows.map(r => r.id);
    const summaries = await toSummaries(exec, rows);
    const evidence = await loadEvidence(exec, found);
    const current = await currentIds(exec, found);
    const now = new Map<string, RecordNow>(rows.map((row, i) => [row.id, {
      summary: summaries[i]!, body: row.body, statedByActorId: row.statedByActorId, timeConflicts: row.timeConflicts ?? null,
      evidence: evidence.get(row.id) ?? [], current: current.has(row.id),
    }]));

    const request = ContextPackRequest.parse(run.selection);
    const forAi = request.destination === 'ai';
    const changed: PackCheckRecord[] = [];
    for (const was of packed) {
      const is = now.get(was.id);
      const changes: PackChange[] = packChangesOf(was, is, forAi, canonicalJson);
      if (!changes.length) continue;
      const replacedBy = changes.includes('replaced') && is?.summary.supersededByReviewState === 'confirmed' ? is.summary.supersededByRecordId : null;
      changed.push({ recordId: was.id, title: is?.summary.title ?? null, changes, replacedByRecordId: replacedBy });
    }

    const selection = await packSelection(exec, ws, request);
    const addedCount = selection === null ? 0 : (await exec.select({ n: count() }).from(record).where(and(
      selection,
      ids.length ? notInArray(record.id, ids) : undefined,
      // A pack for an AI would leave these out again.
      forAi ? eq(record.aiAllowed, true) : undefined,
    )))[0]!.n;

    return {
      exportRunId: run.id,
      madeAt: iso(run.createdAt),
      checkedAt: new Date().toISOString(),
      contentSha256: run.contentSha256,
      stillCurrent: changed.length === 0 && addedCount === 0,
      recordCount: packed.length,
      changedCount: changed.length,
      addedCount,
      changed: changed.slice(query.offset, query.offset + query.limit),
      notLookedAt: [...packCheckNotLookedAt],
    };
  }
}
