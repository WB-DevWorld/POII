// The audit log, read and exported (ADR-0016 §4, docs/api.md "Audit log"). Every mutation already writes one
// append-only audit_event row in its own transaction (common/audit.ts); this module only reads them, scoped to the
// request's workspace. Both ways walk (at, id) by key, so a page or a batch costs the same however long the log is.
import { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import type { AuditArea, AuditExportQuery, AuditListQuery, AuditListResponse } from '@poii/contracts';
import { and, asc, desc, eq, gte, inArray, lt, notInArray, sql, type SQL } from 'drizzle-orm';
import { requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { badRequest } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import type { Db } from '../../db/client.js';
import { actor, auditEvent } from '../../db/schema/index.js';
import { csvLine } from './audit-csv.js';

/** The first word of an action (`member.removed` → `member`) decides its area; whatever is not listed is `content`. */
const AREA_PREFIXES: Record<Exclude<AuditArea, 'content'>, readonly string[]> = {
  access: ['auth', 'identity', 'member', 'invitation', 'token', 'connector', 'settings'],
  ai: ['ai'],
  out: ['export', 'share_link', 'workspace', 'backup', 'audit'],
};
const LISTED_PREFIXES = Object.values(AREA_PREFIXES).flat();

/** How much of an event's details a list shows; the export has all of it. */
const DETAILS_SHOWN = 300;
const EXPORT_BATCH = 1000;
const CSV_COLUMNS = ['at', 'actorId', 'actorDisplayName', 'action', 'targetType', 'targetId', 'requestId', 'id', 'details'] as const;

/** `at` with its microseconds: a JavaScript Date would drop them, and a cursor would then repeat or skip events. */
const atText = sql<string>`to_char(${auditEvent.at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
type Position = { at: string; id: string };

const CURSOR = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const encodeCursor = (p: Position) => Buffer.from(`${p.at}|${p.id}`).toString('base64url');
function decodeCursor(cursor: string): Position {
  const match = CURSOR.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (!match || Number.isNaN(Date.parse(match[1]!))) throw badRequest('invalid_cursor', 'This page of the audit log cannot be found; start again from the first page');
  return { at: match[1]!, id: match[2]! };
}

type Filter = Pick<AuditListQuery, 'from' | 'to' | 'area' | 'actorId'>;

@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: Db) {}

  private where(ctx: RequestContext, filter: Filter): SQL[] {
    const prefix = sql`split_part(${auditEvent.action}, '.', 1)`;
    return [
      eq(auditEvent.workspaceId, ctx.workspace.id),
      ...(filter.from ? [gte(auditEvent.at, new Date(filter.from))] : []),
      ...(filter.to ? [lt(auditEvent.at, new Date(filter.to))] : []),
      ...(filter.actorId ? [eq(auditEvent.actorId, filter.actorId)] : []),
      ...(filter.area ? [filter.area === 'content' ? notInArray(prefix, LISTED_PREFIXES) : inArray(prefix, [...AREA_PREFIXES[filter.area]])] : []),
    ];
  }

  /** One page, newest first. */
  async list(ctx: RequestContext, query: AuditListQuery): Promise<AuditListResponse> {
    requireCapability(ctx.actor, 'view_audit');
    const after = query.cursor ? decodeCursor(query.cursor) : null;
    const rows = await this.db.orm.select({
      id: auditEvent.id, at: atText, actorId: auditEvent.actorId, actorDisplayName: actor.displayName, action: auditEvent.action,
      targetType: auditEvent.targetType, targetId: auditEvent.targetId,
      details: sql<string>`left(${auditEvent.details}::text, ${DETAILS_SHOWN})`,
      detailsCut: sql<boolean>`length(${auditEvent.details}::text) > ${DETAILS_SHOWN}`,
    }).from(auditEvent)
      .leftJoin(actor, eq(actor.id, auditEvent.actorId))
      .where(and(
        ...this.where(ctx, query),
        ...(after ? [sql`(${auditEvent.at}, ${auditEvent.id}) < (${after.at}::timestamptz, ${after.id}::uuid)`] : []),
      ))
      .orderBy(desc(auditEvent.at), desc(auditEvent.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    return {
      events: page.map(row => ({ ...row, at: new Date(row.at).toISOString() })),
      nextCursor: rows.length > query.limit ? encodeCursor(page.at(-1)!) : null,
    };
  }

  /**
   * Every event of the range, oldest first, up to the moment the export was asked for. The event that records the
   * export comes after that moment, so a file never lists its own export. A failure part way breaks the download off.
   */
  async export(ctx: RequestContext, query: AuditExportQuery): Promise<{ stream: Readable; contentType: string; fileName: string }> {
    requireCapability(ctx.actor, 'view_audit');
    const now = new Date();
    const to = query.to && new Date(query.to) < now ? query.to : now.toISOString();
    const { format, ...filter } = query;
    await audit(this.db.orm, ctx, 'audit.exported', 'workspace', ctx.workspace.id, { format, ...filter, to });
    return {
      stream: Readable.from(this.lines(ctx, { ...filter, to }, format)),
      contentType: format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8',
      fileName: `poii-audit-log-${to.slice(0, 10)}.${format}`,
    };
  }

  private async *lines(ctx: RequestContext, filter: Filter, format: AuditExportQuery['format']): AsyncGenerator<string> {
    if (format === 'csv') yield csvLine(CSV_COLUMNS);
    let after: Position | null = null;
    for (;;) {
      const rows: Array<Record<(typeof CSV_COLUMNS)[number], unknown> & Position> = await this.db.orm.select({
        at: atText, actorId: auditEvent.actorId, actorDisplayName: actor.displayName, action: auditEvent.action,
        targetType: auditEvent.targetType, targetId: auditEvent.targetId, requestId: auditEvent.requestId, id: auditEvent.id,
        details: auditEvent.details,
      }).from(auditEvent)
        .leftJoin(actor, eq(actor.id, auditEvent.actorId))
        .where(and(
          ...this.where(ctx, filter),
          ...(after ? [sql`(${auditEvent.at}, ${auditEvent.id}) > (${after.at}::timestamptz, ${after.id}::uuid)`] : []),
        ))
        .orderBy(asc(auditEvent.at), asc(auditEvent.id))
        .limit(EXPORT_BATCH);
      if (rows.length) {
        yield rows.map(row => format === 'csv'
          ? csvLine(CSV_COLUMNS.map(c => (c === 'details' ? JSON.stringify(row.details) : row[c])))
          : `${JSON.stringify(row)}\n`).join('');
      }
      if (rows.length < EXPORT_BATCH) return;
      after = rows.at(-1)!;
    }
  }
}
