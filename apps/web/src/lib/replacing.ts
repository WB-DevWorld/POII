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

type Marked = { recordId: string; record: Pick<RecordSummary, 'kind' | 'reviewState' | 'supersededByReviewState'> };

/**
 * A mark's state (components/MarkedText.tsx `stateOf`): as its record says, and Replaced too for a confirmed record that
 * a decision in force replaced, as the API says (its `replacedBy`, or a chat's `evidence`). With nothing replaced known, as its record says.
 */
export function replacedStateOf(replaced: ReadonlyMap<string, unknown>): (mark: Marked) => MarkState {
  return mark => {
    const state = markStateOf(mark.record);
    return state === 'confirmed' && replaced.has(mark.recordId) ? 'replaced' : state;
  };
}
