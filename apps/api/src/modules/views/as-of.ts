// The current picture as it stood at a moment, and where its records are filed (ADR-0015 §3, "the current picture":
// "as it was on <date>" and areas). Nothing here is stored: a past view is rebuilt from the record history, where
// every change to a record keeps a full snapshot of the record as a version, and from the approval times. Filing
// places come from Files and folders (ADR-0015 §5) as they are now: filing is navigation, not part of the record.
import type { RecordPlace, RecordSummary } from '@poii/contracts';
import { and, desc, eq, inArray, isNotNull, isNull, lt } from 'drizzle-orm';
import { approval, folder, folderSource, project, record, recordEvidence, recordVersion, sourceProject } from '../../db/schema/index.js';
import type { Exec, RecordRow } from '../../db/types.js';

/** Snapshot fields kept as ISO strings that a record row holds as dates. */
const DATE_FIELDS = ['recordedAt', 'effectiveAt', 'observedAt', 'rejectedAt', 'updatedAt'] as const;

/**
 * A record row as a version's snapshot has it. The snapshot is laid over the row as it is now, so a field that an
 * older snapshot predates keeps its present value; the snapshot's evidence list is not part of the row.
 */
export function rowFromSnapshot(now: RecordRow, snapshot: Record<string, unknown>): RecordRow {
  const out: Record<string, unknown> = { ...now };
  for (const [key, value] of Object.entries(snapshot)) {
    if (key === 'evidence' || !(key in now)) continue;
    out[key] = value;
  }
  for (const key of DATE_FIELDS) {
    const value = out[key];
    if (typeof value === 'string') out[key] = new Date(value);
  }
  return out as RecordRow;
}

/** Newest first, as the views list records now (recorded time, then id). */
export function byRecordedDesc(a: RecordRow, b: RecordRow): number {
  const at = b.recordedAt.getTime() - a.recordedAt.getTime();
  return at !== 0 ? at : b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
}

/**
 * The end of the millisecond `at` names: stored times keep microseconds, an ISO time in a query only milliseconds, so
 * a change made within that millisecond counts as made by then.
 */
export function endOfMillisecond(at: Date): Date {
  return new Date(at.getTime() + 1);
}

/** Every record of the workspace as it stood at `at`, from its last version changed then or before. Later records are left out. */
export async function recordRowsAsOf(exec: Exec, workspaceId: string, at: Date): Promise<RecordRow[]> {
  const versions = await exec.selectDistinctOn([recordVersion.recordId], { recordId: recordVersion.recordId, snapshot: recordVersion.snapshot })
    .from(recordVersion)
    .innerJoin(record, eq(record.id, recordVersion.recordId))
    .where(and(eq(record.workspaceId, workspaceId), lt(recordVersion.changedAt, endOfMillisecond(at))))
    .orderBy(recordVersion.recordId, desc(recordVersion.versionNo));
  if (!versions.length) return [];
  const rows = await exec.select().from(record)
    .where(and(eq(record.workspaceId, workspaceId), inArray(record.id, versions.map(v => v.recordId))));
  const now = new Map(rows.map(r => [r.id, r]));
  return versions.flatMap(v => {
    const row = now.get(v.recordId);
    return row ? [rowFromSnapshot(row, v.snapshot)] : [];
  });
}

export interface Successor { id: string; reviewState: 'candidate' | 'confirmed' }

export interface AsOfState {
  /** Every record as it stood then. */
  rows: RecordRow[];
  /** Records that no longer counted then: a record confirmed by then replaced them. */
  replaced: Set<string>;
  /** For each replaced (or about to be replaced) record: its confirmed successor then, else its newest candidate one. */
  successors: Map<string, Successor>;
}

/**
 * The workspace's records at `at`, with what had replaced what by then. As now (views.service `currentRecordRows`), a
 * record is replaced when a record confirmed by then supersedes it, or when the approval of a record confirmed by then
 * named it as the decision it replaces.
 */
export async function asOfState(exec: Exec, workspaceId: string, at: Date): Promise<AsOfState> {
  const rows = await recordRowsAsOf(exec, workspaceId, at);
  const byId = new Map(rows.map(r => [r.id, r]));
  const replaced = new Set<string>();
  const successors = new Map<string, Successor>();
  for (const r of [...rows].sort(byRecordedDesc)) {
    if (!r.supersedesRecordId || r.reviewState === 'rejected') continue;
    const state = r.reviewState === 'confirmed' ? 'confirmed' : 'candidate';
    const prior = successors.get(r.supersedesRecordId);
    if (state === 'confirmed' && prior?.reviewState !== 'confirmed') successors.set(r.supersedesRecordId, { id: r.id, reviewState: 'confirmed' });
    else if (!prior) successors.set(r.supersedesRecordId, { id: r.id, reviewState: state });
    if (state === 'confirmed') replaced.add(r.supersedesRecordId);
  }
  const named = await exec.select({ recordId: approval.recordId, antecedent: approval.antecedentRecordId })
    .from(approval)
    .innerJoin(record, eq(record.id, approval.recordId))
    .where(and(eq(record.workspaceId, workspaceId), lt(approval.approvedAt, endOfMillisecond(at)), isNotNull(approval.antecedentRecordId)));
  for (const a of named) {
    if (a.antecedent && a.antecedent !== a.recordId && byId.get(a.recordId)?.reviewState === 'confirmed') replaced.add(a.antecedent);
  }
  return { rows, replaced, successors };
}

/** Summaries built from rows as they stood then name the successor they had then, not the one they have now. */
export function withSuccessorsAsOf(summaries: RecordSummary[], successors: Map<string, Successor>): RecordSummary[] {
  return summaries.map(s => {
    const next = successors.get(s.id);
    return { ...s, supersededByRecordId: next?.id ?? null, supersededByReviewState: next?.reviewState ?? null };
  });
}

const SEPARATOR = ' › ';

/**
 * Where the sources each record quotes are filed (projects that are not archived, and folders in them). One place per
 * project and folder, home projects first, then by project name and folder path; a source filed in a project but in
 * none of its folders gives that project with no folder.
 */
export async function placesOf(exec: Exec, workspaceId: string, recordIds: string[]): Promise<Map<string, RecordPlace[]>> {
  const out = new Map<string, RecordPlace[]>();
  if (!recordIds.length) return out;
  const cited = await exec.select({ recordId: recordEvidence.recordId, sourceId: recordEvidence.sourceId })
    .from(recordEvidence)
    .where(and(inArray(recordEvidence.recordId, recordIds), isNotNull(recordEvidence.sourceId)));
  const sourceIds = [...new Set(cited.map(c => c.sourceId!))];
  if (!sourceIds.length) return out;

  const inProjects = await exec.select({ sourceId: sourceProject.sourceId, projectId: project.id, name: project.name, home: sourceProject.isHome })
    .from(sourceProject)
    .innerJoin(project, eq(project.id, sourceProject.projectId))
    .where(and(eq(sourceProject.workspaceId, workspaceId), inArray(sourceProject.sourceId, sourceIds), isNull(project.archivedAt)));
  const inFolders = await exec.select({ sourceId: folderSource.sourceId, folderId: folder.id, projectId: project.id, name: project.name })
    .from(folderSource)
    .innerJoin(folder, eq(folder.id, folderSource.folderId))
    .innerJoin(project, eq(project.id, folder.projectId))
    .where(and(eq(folderSource.workspaceId, workspaceId), inArray(folderSource.sourceId, sourceIds), isNull(project.archivedAt)));

  const projectIds = [...new Set([...inProjects.map(p => p.projectId), ...inFolders.map(f => f.projectId)])];
  const folders = projectIds.length
    ? await exec.select({ id: folder.id, parentId: folder.parentFolderId, name: folder.name }).from(folder)
      .where(and(eq(folder.workspaceId, workspaceId), inArray(folder.projectId, projectIds)))
    : [];
  const folderById = new Map(folders.map(f => [f.id, f]));
  const pathOf = (id: string): string => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (let at = folderById.get(id); at && !seen.has(at.id); at = at.parentId ? folderById.get(at.parentId) : undefined) {
      seen.add(at.id);
      names.unshift(at.name);
    }
    return names.join(SEPARATOR);
  };

  // Per source: its places.
  const bySource = new Map<string, RecordPlace[]>();
  const add = (sourceId: string, place: RecordPlace) => {
    const list = bySource.get(sourceId) ?? [];
    list.push(place);
    bySource.set(sourceId, list);
  };
  const homeOf = new Map(inProjects.map(p => [`${p.sourceId}:${p.projectId}`, p.home]));
  const foldered = new Set(inFolders.map(f => `${f.sourceId}:${f.projectId}`));
  for (const f of inFolders) {
    add(f.sourceId, { projectId: f.projectId, projectName: f.name, home: homeOf.get(`${f.sourceId}:${f.projectId}`) ?? false, folderId: f.folderId, folderPath: pathOf(f.folderId) });
  }
  for (const p of inProjects) {
    if (foldered.has(`${p.sourceId}:${p.projectId}`)) continue;
    add(p.sourceId, { projectId: p.projectId, projectName: p.name, home: p.home, folderId: null, folderPath: null });
  }

  for (const c of cited) {
    const places = bySource.get(c.sourceId!) ?? [];
    const list = out.get(c.recordId) ?? [];
    for (const place of places) {
      const same = list.find(p => p.projectId === place.projectId && p.folderId === place.folderId);
      if (same) same.home ||= place.home;
      else list.push({ ...place });
    }
    out.set(c.recordId, list);
  }
  for (const [id, list] of out) {
    out.set(id, list.sort((a, b) =>
      Number(b.home) - Number(a.home)
      || a.projectName.localeCompare(b.projectName)
      || (a.folderPath ?? '').localeCompare(b.folderPath ?? '')));
  }
  return out;
}
