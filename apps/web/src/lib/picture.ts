// The current picture's view (ADR-0015 §3, sketch "The current picture"): one area (a project) or all of them, and
// today or as it was on a past day; decisions grouped by where the sources they quote are filed. Pure helpers.
import type { ChangeView, CurrentDecision, RecordPlace } from '@poii/contracts';

const DAY = 24 * 60 * 60 * 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The UTC day of a moment, "2026-12-02". */
export function dayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * `?on=YYYY-MM-DD`: a day before today, or null for today (also for today, a later day or anything that is not a
 * date). The picture then stands as it was at the end of that day (UTC).
 */
export function onParam(value: string | undefined, now = new Date()): string | null {
  if (!value || !DATE.test(value)) return null;
  const at = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(at.getTime()) || dayOf(at) !== value) return null;
  return value < dayOf(now) ? value : null;
}

/** The last moment of a day (UTC), as `asOf` takes it. */
export function endOfDay(day: string): string {
  return `${day}T23:59:59.999Z`;
}

/** The past day offered first for "as it was on": the day of the last visit, else a week ago, never today. */
export function pastDayOffered(previousVisitAt: string | null, now = new Date()): string {
  const visit = previousVisitAt ? onParam(previousVisitAt.slice(0, 10), now) : null;
  return visit ?? dayOf(new Date(now.getTime() - 7 * DAY));
}

export interface DecisionGroup {
  /** The project or folder id; '' for those filed nowhere (in the area: in none of its folders). */
  key: string;
  label: string;
  decisions: CurrentDecision[];
}

export const NOT_IN_A_PROJECT = 'Not in a project yet';
export const NOT_IN_A_FOLDER = 'Not in a folder';

/** Where a decision goes: in an area, its first folder there (or none); otherwise its first project, home first. */
function placeFor(d: CurrentDecision, areaId: string | null): RecordPlace | null {
  const places = d.filedIn ?? [];
  if (!areaId) return places[0] ?? null;
  const here = places.filter(p => p.projectId === areaId);
  return here.find(p => p.folderId) ?? here[0] ?? null;
}

/**
 * Decisions grouped as the sketch has them: by folder within an area, by project otherwise. Groups follow their
 * names, those filed nowhere last; inside a group the order stays as it came (newest first). Null when grouping says
 * nothing: every decision would land in the "filed nowhere" group.
 */
export function groupDecisions(decisions: CurrentDecision[], areaId: string | null): DecisionGroup[] | null {
  const groups = new Map<string, DecisionGroup>();
  for (const d of decisions) {
    const place = placeFor(d, areaId);
    const key = areaId ? place?.folderId ?? '' : place?.projectId ?? '';
    const label = areaId ? place?.folderPath ?? NOT_IN_A_FOLDER : place?.projectName ?? NOT_IN_A_PROJECT;
    const group = groups.get(key) ?? { key, label, decisions: [] };
    group.decisions.push(d);
    groups.set(key, group);
  }
  if (!decisions.length || (groups.size === 1 && groups.has(''))) return null;
  return [...groups.values()].sort((a, b) => Number(a.key === '') - Number(b.key === '') || a.label.localeCompare(b.label));
}

/** The current decision that replaced each record, by the replaced record's id (the first that names it wins). */
export function replacedByIndex(current: CurrentDecision[]): Map<string, CurrentDecision> {
  const index = new Map<string, CurrentDecision>();
  for (const d of current) {
    for (const r of d.replaced) if (!index.has(r.id)) index.set(r.id, d);
  }
  return index;
}

/**
 * What a decision replaced before the newest one, in words. A long chain names only its nearest records
 * (`replacedMore`), so their number is then the least there are.
 */
export function replacedBefore({ replaced, replacedMore }: Pick<CurrentDecision, 'replaced' | 'replacedMore'>): string | null {
  if (replacedMore) return `at least ${replaced.length} earlier decisions`;
  if (replaced.length < 2) return null;
  return replaced.length === 2 ? 'one earlier decision' : `${replaced.length - 1} earlier decisions`;
}

export interface Replacement {
  /** The decision it replaced most recently (`replaced` is newest first). */
  earlier: CurrentDecision['replaced'][number];
  /** What else it replaced before that, in words: "one earlier decision"; null when nothing. */
  before: string | null;
  later: CurrentDecision;
}

/**
 * The sketch's "“X” was replaced by “Y”": a confirmation of a decision that is current now and replaced others. A
 * record stops counting when the one replacing it is confirmed, so only the confirmation says it; anything else is
 * null and shows as the change it is.
 */
export function replacementIn(change: ChangeView, current: Map<string, CurrentDecision>): Replacement | null {
  if (change.changeKind !== 'confirm') return null;
  const later = current.get(change.record.id);
  const earlier = later?.replaced[0];
  return later && earlier ? { earlier, before: replacedBefore(later), later } : null;
}
