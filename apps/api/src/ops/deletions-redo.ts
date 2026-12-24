// After a restore: what the deletions list says and the restored database does not (docs/runbooks/deletions-list.md).
// Only ever stricter: it deletes what was deleted and marks never-send what was marked, through the same services as the
// buttons, each change with its own audit event. It never allows anything and never writes the list.
import { and, eq, inArray, sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { RequestContext } from '../common/request-context.js';
import type { Db } from '../db/client.js';
import { chat, project, record, source } from '../db/schema/index.js';
import type { OrganiseService } from '../modules/organise/organise.service.js';
import type { RecordsService } from '../modules/records/records.service.js';
import type { SourcesService } from '../modules/sources/sources.service.js';
import type { ListEntry } from './deletions-list.js';

export interface ToRedo {
  what: 'delete_record' | 'delete_source' | 'never_send_project' | 'never_send_source';
  target: string;
  /** When it was first done. */
  at: string;
}

const chunks = <T>(items: T[], size = 500): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** What is still to do, in the order it is done. */
export async function stillToDo(db: Db, workspaceId: string, entries: ListEntry[]): Promise<ToRedo[]> {
  const deletedRecords = new Map<string, ListEntry>();
  const deletedSources = new Map<string, ListEntry>();
  const projects = new Map<string, ListEntry>();
  const sources = new Map<string, ListEntry>();
  // Oldest first, so the latest mark stays; a deletion is final, as an id is never used again.
  for (const entry of entries) {
    if (entry.what === 'record_deleted') deletedRecords.set(entry.target, entry);
    else if (entry.what === 'source_deleted') deletedSources.set(entry.target, entry);
    else if (entry.what === 'project_never_send' || entry.what === 'project_allowed') projects.set(entry.target, entry);
    else sources.set(entry.target, entry);
  }
  for (const id of deletedSources.keys()) sources.delete(id);
  const marked = (all: Map<string, ListEntry>, what: ListEntry['what']) => new Map([...all].filter(([, e]) => e.what === what));

  const out: ToRedo[] = [];
  const add = async (what: ToRedo['what'], wanted: Map<string, ListEntry>, find: (ids: string[]) => Promise<Array<{ id: string }>>) => {
    for (const ids of chunks([...wanted.keys()])) for (const { id } of await find(ids)) out.push({ what, target: id, at: wanted.get(id)!.at });
  };
  await add('delete_record', deletedRecords, ids =>
    db.orm.select({ id: record.id }).from(record).where(and(eq(record.workspaceId, workspaceId), inArray(record.id, ids))));
  await add('delete_source', deletedSources, ids =>
    db.orm.select({ id: source.id }).from(source).where(and(eq(source.workspaceId, workspaceId), inArray(source.id, ids))));
  await add('never_send_project', marked(projects, 'project_never_send'), ids =>
    db.orm.select({ id: project.id }).from(project)
      .where(and(eq(project.workspaceId, workspaceId), inArray(project.id, ids), eq(project.neverSendDefault, false))));
  // An Ask POII chat keeps its person's own mark (ADR-0020 §8); every other source has one flag.
  await add('never_send_source', marked(sources, 'source_never_send'), ids =>
    db.orm.select({ id: source.id }).from(source).leftJoin(chat, eq(chat.sourceId, source.id))
      .where(and(eq(source.workspaceId, workspaceId), inArray(source.id, ids), sql`coalesce(${chat.aiAllowedRequested}, ${source.aiAllowed})`)));
  return out;
}

export interface RedoServices { sources: SourcesService; records: RecordsService; organise: OrganiseService }
export interface RedoResult { done: ToRedo[]; needsPerson: Array<ToRedo & { reason: string }> }

/**
 * Does the changes. A record that another deleted record had replaced can be deleted only after that one, so the ones
 * that were refused are tried again as long as something else could be done. What is left needs a person.
 */
export async function redo(ctx: RequestContext, services: RedoServices, items: ToRedo[]): Promise<RedoResult> {
  const done: ToRedo[] = [];
  let left: Array<ToRedo & { reason: string }> = items.map(item => ({ ...item, reason: '' }));
  for (;;) {
    const refused: typeof left = [];
    for (const { reason: _reason, ...item } of left) {
      try {
        if (item.what === 'delete_record') await services.records.remove(ctx, item.target);
        else if (item.what === 'delete_source') await services.sources.remove(ctx, item.target, { reason: `Done again after a restore; first deleted ${item.at}` });
        else if (item.what === 'never_send_project') await services.organise.updateProject(ctx, item.target, { neverSendDefault: true });
        else await services.sources.update(ctx, item.target, { aiAllowed: false });
        done.push(item);
      } catch (error) {
        // A refusal with its own code waits for a person; anything else (the database is gone) stops the whole run.
        if (!(error instanceof AppError)) throw error;
        refused.push({ ...item, reason: error.code });
      }
    }
    if (!refused.length || refused.length === left.length) return { done, needsPerson: refused };
    left = refused;
  }
}
