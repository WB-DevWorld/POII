// ADR-0015 §3, "replace an earlier decision", in sight when a decision is confirmed (first-use findings, ADR-0015
// step 9). Which decisions in force a person is offered, and what was replaced by an approval. Pure, no React.
import type { RecordSummary } from '@poii/contracts';
import { markStateOf, type MarkState } from './reading';

/** How many decisions in force are offered before the list needs words to narrow it. */
export const REPLACE_SHOWN = 5;
/** Most decisions offered for words typed in "Find the earlier decision". */
export const REPLACE_FOUND = 20;

type Decided = {
  record: { id: string; title: string };
  replaced: ReadonlyArray<{ id: string; title: string }>;
  approval?: { antecedentRecordId: string | null };
};

/**
 * The decisions a decision can replace: every decision in force but itself, newest first, as the API lists them. With
 * words, those whose title holds every word (up to REPLACE_FOUND); without, the REPLACE_SHOWN newest. `total`: how
 * many are in force besides it.
 */
export function replaceChoices<D extends Decided>(current: readonly D[], recordId: string, query = ''): { total: number; shown: D[] } {
  const others = current.filter(d => d.record.id !== recordId);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { total: others.length, shown: others.slice(0, REPLACE_SHOWN) };
  return { total: others.length, shown: others.filter(d => words.every(w => d.record.title.toLowerCase().includes(w))).slice(0, REPLACE_FOUND) };
}

/**
 * What the decisions in force replaced, by id: each replaced record with the current decision that took its place.
 * A decision confirmed "as replacing" an earlier one names it in its approval, not as its predecessor, so the record
 * itself does not say it was replaced; the current decisions' chains and approvals do. (A chain follows the record
 * it supersedes first, so a decision that supersedes one record and names another in its approval, as "Choose which"
 * after a plain Confirm does, lists only the first: the approval gives the second.)
 */
export function replacedBy<D extends Decided>(current: readonly D[]): Map<string, D> {
  const out = new Map<string, D>();
  for (const d of current) {
    for (const r of d.replaced) if (!out.has(r.id)) out.set(r.id, d);
    const named = d.approval?.antecedentRecordId;
    if (named && named !== d.record.id && !out.has(named)) out.set(named, d);
  }
  return out;
}

type Marked = { recordId: string; record: Pick<RecordSummary, 'kind' | 'reviewState' | 'supersededByReviewState'> };

/**
 * A mark's state (components/MarkedText.tsx `stateOf`): as its record says, and Replaced too for a confirmed record that
 * a decision in force replaced (`replacedBy`). With nothing replaced known, as its record says.
 */
export function replacedStateOf(replaced: ReadonlyMap<string, unknown>): (mark: Marked) => MarkState {
  return mark => {
    const state = markStateOf(mark.record);
    return state === 'confirmed' && replaced.has(mark.recordId) ? 'replaced' : state;
  };
}

/** A confirmed decision by its record alone: only such a mark may read Replaced once the decisions in force are known. */
export function mayBeReplaced(mark: Marked): boolean {
  return mark.record.kind === 'decision' && markStateOf(mark.record) === 'confirmed';
}
