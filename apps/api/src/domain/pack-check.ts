// What happened to a record since a context pack took it in. Pure function.
import type { EvidenceView, PackChange, RecordSummary } from '@poii/contracts';
import type { PackRecord } from './context-pack.js';

export interface RecordNow {
  summary: RecordSummary;
  body: string;
  statedByActorId: string | null;
  timeConflicts: unknown;
  evidence: EvidenceView[];
  current: boolean;
}

/**
 * `was`: the record as the pack holds it. `is`: as it is now; undefined when it is gone. `forAi`: the pack was made for an
 * AI, so its records were allowed to go to one then. A pack for a person does not say. `same` turns a value into comparable text.
 */
export function packChangesOf(was: PackRecord, is: RecordNow | undefined, forAi: boolean, same: (value: unknown) => string): PackChange[] {
  if (!is) return ['gone'];
  const s = is.summary;
  const changes: PackChange[] = [];
  if (was.reviewState !== s.reviewState) changes.push('review_changed');
  else if (was.current && !is.current) changes.push('replaced');
  else if (!was.current && is.current) changes.push('counts_again');
  if (was.lifecycleStatus !== s.lifecycleStatus) changes.push('stage_changed');
  if (was.title !== s.title || was.body !== is.body) changes.push('words_changed');
  const details = (kind: string, statedBy: string | null, role: string, mode: string, t: Partial<PackRecord['times']>, conflicts: unknown) => same([
    kind, statedBy, role, mode, t.effectiveAt ?? null, t.effectiveAtStatus ?? null, t.observedAt ?? null, t.observedAtStatus ?? null,
    t.effectiveAtPrecision ?? null, t.observedAtPrecision ?? null, conflicts ?? null,
    t.endedAt ?? null, t.trueUntil ?? null,
  ]);
  if (details(was.kind, was.attribution.statedByActorId, was.attribution.statedRole, was.attribution.statementMode, was.times, was.times.timeConflicts)
    !== details(s.kind, is.statedByActorId, s.statedRole, s.statementMode, s, is.timeConflicts)) changes.push('details_changed');

  const nowById = new Map(is.evidence.map(e => [e.id, e]));
  if (was.evidence.length !== is.evidence.length || was.evidence.some(e => nowById.get(e.evidenceId)?.role !== e.role)) changes.push('evidence_changed');
  if (was.evidence.some(e => e.sourceId && nowById.get(e.evidenceId)?.sourceId === null)) changes.push('source_deleted');
  if (was.evidence.some(e => e.anchorResult !== 'lost' && nowById.get(e.evidenceId)?.anchorResult === 'lost')) changes.push('passage_lost');
  if (forAi && !s.aiAllowed) changes.push('never_send_now');
  return changes;
}
