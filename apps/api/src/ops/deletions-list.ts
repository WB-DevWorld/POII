// The list of deletions and never-send marks kept outside the database, beside the backups (docs/runbooks/deletions-list.md).
// A restore brings back what was deleted after its backup and loses never-send marks made after it; when the old database
// is gone too, only this list knows. It is copied from the audit log, which every such change writes in its own
// transaction, so no deletion waits for the backup target or fails with it. Ids and times only: no text, title or name.
import { Inject, Injectable, Optional, type OnApplicationShutdown } from '@nestjs/common';
import { asc, sql } from 'drizzle-orm';
import { backgroundFailed } from '../common/background-failure.js';
import { DB, SETTINGS } from '../common/tokens.js';
import { newId } from '../common/util.js';
import type { Settings } from '../config.js';
import type { Db } from '../db/client.js';
import { workspace } from '../db/schema/index.js';
import { ErrorReporter } from '../error-tracking/reporter.js';
import type { BackupTarget } from './backup-target.js';
import { backupSettings, createBackupTarget } from './ops-config.js';

export const DELETIONS_LIST_FORMAT = 'poii.deletions-list';
export const DELETIONS_LIST_VERSION = 1;
/** How often new audit events are looked for: the most that can be lost with the database, plus the time of one write. */
export const DELETIONS_LIST_SWEEP_MS = 5_000;
/**
 * Every sweep looks this far back again: an audit event gets its id before its transaction commits, so a long
 * transaction can add one behind newer ones. What was already written is remembered and not written twice.
 */
export const LOOK_BACK_MS = 2 * 60 * 60 * 1000;
const PAGE = 1000;

export const listedChanges = [
  'source_deleted', 'record_deleted', 'source_never_send', 'source_allowed', 'project_never_send', 'project_allowed',
] as const;
export type ListedChange = typeof listedChanges[number];

export interface ListEntry {
  /** The audit event's id (UUID v7): entries are in the order of these ids, and the same id twice is one change. */
  id: string;
  at: string;
  what: ListedChange;
  target: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIRST_ID = '00000000-0000-0000-0000-000000000000';

const partPrefix = (workspaceId: string) => `deletions-${workspaceId}-`;
/** Never the same name twice: after a restart the look-back is written again, and must not replace an earlier, longer part. */
const partName = (workspaceId: string) => `${partPrefix(workspaceId)}${newId()}.ndjson`;
const positionName = (workspaceId: string) => `deletions-position-${workspaceId}.json`;

/** The time inside a UUID v7, in milliseconds. */
const timeOf = (id: string) => Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16);

/** The smallest UUID v7 of a moment, so that the audit log is read by its primary key. */
export function firstIdAt(ms: number): string {
  const hex = Math.max(0, Math.floor(ms)).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-0000-0000-000000000000`;
}

type AuditRow = { id: string; at: string | Date; what: ListedChange; target: string };

/** One page of the listed changes in the audit log, after `after`, oldest first. */
async function readChanges(db: Db, workspaceId: string, after: string): Promise<ListEntry[]> {
  const { rows } = await db.orm.execute<AuditRow>(sql`
    SELECT id, at, target_id AS target, CASE
        WHEN action = 'source.deleted' THEN 'source_deleted'
        WHEN action = 'record.deleted' THEN 'record_deleted'
        WHEN action = 'source.updated' THEN CASE details #> '{changes,aiAllowed}' WHEN 'false' THEN 'source_never_send' ELSE 'source_allowed' END
        ELSE CASE details #> '{changes,neverSendDefault}' WHEN 'true' THEN 'project_never_send' ELSE 'project_allowed' END
      END AS what
    FROM audit_event
    WHERE id > ${after}::uuid AND workspace_id = ${workspaceId} AND target_id IS NOT NULL AND (
      action IN ('source.deleted', 'record.deleted')
      OR (action = 'source.updated' AND jsonb_typeof(details #> '{changes,aiAllowed}') = 'boolean')
      OR (action = 'project.updated' AND jsonb_typeof(details #> '{changes,neverSendDefault}') = 'boolean'))
    ORDER BY id LIMIT ${PAGE}`);
  return rows.map(r => ({ id: r.id, at: new Date(r.at).toISOString(), what: r.what, target: r.target }));
}

function encodePart(workspaceId: string, entries: ListEntry[]): Uint8Array {
  const header = { format: DELETIONS_LIST_FORMAT, formatVersion: DELETIONS_LIST_VERSION, workspaceId };
  return Buffer.from([header, ...entries].map(line => `${JSON.stringify(line)}\n`).join(''), 'utf8');
}

/** Reads one part. Throws on anything it does not know: a list that cannot be read must not look like an empty one. */
export function decodePart(key: string, workspaceId: string, bytes: Uint8Array): ListEntry[] {
  const bad = (why: string) => new Error(`The deletions list part ${key} cannot be read: ${why}`);
  let lines: Array<Record<string, unknown>>;
  try {
    lines = Buffer.from(bytes).toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
  } catch {
    throw bad('it is not one JSON document per line');
  }
  const [header, ...entries] = lines;
  if (header?.format !== DELETIONS_LIST_FORMAT || header.formatVersion !== DELETIONS_LIST_VERSION) throw bad('unknown format or version');
  if (header.workspaceId !== workspaceId) throw bad('it belongs to another workspace');
  return entries.map(e => {
    if (typeof e.id !== 'string' || !UUID.test(e.id) || typeof e.target !== 'string' || !UUID.test(e.target)
      || typeof e.at !== 'string' || !(listedChanges as readonly unknown[]).includes(e.what)) throw bad('a line is not a change this version knows');
    return { id: e.id, at: e.at, what: e.what as ListedChange, target: e.target };
  });
}

/** The whole list of one workspace, oldest change first, each change once. */
export async function readList(target: BackupTarget, workspaceId: string): Promise<ListEntry[]> {
  const byId = new Map<string, ListEntry>();
  for (const { key } of await target.list()) {
    if (!key.startsWith(partPrefix(workspaceId)) || !key.endsWith('.ndjson')) continue;
    const bytes = await target.get(key);
    if (!bytes) throw new Error(`The deletions list part ${key} was listed but is not there`);
    for (const entry of decodePart(key, workspaceId, bytes)) byId.set(entry.id, entry);
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Copies new changes to the target. One instance per process; two processes only write some lines twice. */
export class DeletionsListWriter {
  /** Per workspace: how far the list goes, and the ids written within the look-back. */
  private readonly positions = new Map<string, { through: string; written: Set<string> }>();

  constructor(private readonly db: Db, private readonly target: BackupTarget) {}

  /** Adds what is new. Answers how many changes were written; a failure leaves the position where it was. */
  async sweep(): Promise<number> {
    let added = 0;
    for (const { id } of await this.db.orm.select({ id: workspace.id }).from(workspace).orderBy(asc(workspace.id))) {
      const position = this.positions.get(id) ?? { through: await this.storedPosition(id), written: new Set<string>() };
      this.positions.set(id, position);
      let after = firstIdAt(timeOf(position.through) - LOOK_BACK_MS);
      for (;;) {
        const page = await readChanges(this.db, id, after);
        const fresh = page.filter(e => !position.written.has(e.id));
        if (fresh.length) {
          const last = fresh[fresh.length - 1]!.id;
          await this.target.put(partName(id), encodePart(id, fresh), 'application/x-ndjson');
          for (const entry of fresh) position.written.add(entry.id);
          added += fresh.length;
          if (last > position.through) {
            position.through = last;
            await this.target.put(positionName(id), Buffer.from(`${JSON.stringify({ workspaceId: id, through: last })}\n`, 'utf8'), 'application/json');
          }
        }
        if (page.length < PAGE) break;
        after = page[page.length - 1]!.id;
      }
      const oldest = firstIdAt(timeOf(position.through) - LOOK_BACK_MS);
      for (const written of position.written) if (written < oldest) position.written.delete(written);
    }
    return added;
  }

  /** Where the list ended when it was last written; from the beginning when it was never written or cannot be told. */
  private async storedPosition(workspaceId: string): Promise<string> {
    const bytes = await this.target.get(positionName(workspaceId));
    if (!bytes) return FIRST_ID;
    try {
      const { through } = JSON.parse(Buffer.from(bytes).toString('utf8')) as { through?: unknown };
      return typeof through === 'string' && UUID.test(through) ? through : FIRST_ID;
    } catch {
      return FIRST_ID;
    }
  }
}

const logLine = (event: Record<string, unknown>) => console.info(JSON.stringify(event));

/** Runs the writer inside the API while POII_DELETIONS_LIST_ENABLED=true. It never stops the API from starting or answering. */
@Injectable()
export class DeletionsList implements OnApplicationShutdown {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<number | null> | null = null;
  private writer: DeletionsListWriter | null = null;
  private failing = false;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Pick<Settings, 'deletionsListEnabled'>,
    @Optional() @Inject(ErrorReporter) private readonly reporter?: ErrorReporter,
  ) {}

  /** For /health/version, which is public: a word and nothing else. */
  get state(): 'off' | 'on' | 'failing' {
    return !this.settings.deletionsListEnabled ? 'off' : this.failing ? 'failing' : 'on';
  }

  start(env: NodeJS.ProcessEnv = process.env, log: (event: Record<string, unknown>) => void = logLine): void {
    if (!this.settings.deletionsListEnabled || this.timer) return;
    try {
      this.writer = new DeletionsListWriter(this.db, createBackupTarget(backupSettings(env)));
    } catch (error) {
      // The settings' own message: it names the setting, never its value.
      this.failing = true;
      log({ event: 'deletions_list.failed', reason: error instanceof Error ? error.message : 'the backup target cannot be used' });
      return;
    }
    void this.sweep(log);
    this.timer = setInterval(() => { void this.sweep(log); }, DELETIONS_LIST_SWEEP_MS);
    this.timer.unref();
  }

  /** Never rejects. A failure is logged when it starts, not every five seconds, and the next sweep tries again. */
  sweep(log: (event: Record<string, unknown>) => void = logLine): Promise<number | null> {
    if (this.running) return this.running;
    if (!this.writer) return Promise.resolve(null);
    this.running = this.writer.sweep()
      .then(added => {
        if (this.failing) log({ event: 'deletions_list.recovered' });
        this.failing = false;
        if (added) log({ event: 'deletions_list.written', changes: added });
        return added;
      })
      .catch((error: unknown) => {
        if (!this.failing) backgroundFailed(error, { event: 'deletions_list.failed', kind: 'deletions.list', code: 'write_failed' }, this.reporter, log);
        this.failing = true;
        return null;
      })
      .finally(() => { this.running = null; });
    return this.running;
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
    await this.sweep(); // what the last requests changed
  }
}
