'use server';

// Deciding organising suggestions (ADR-0021 §7): one, the ticked ones, or every one a page showed, through
// POST /v1/suggestions/decide. Only a person with authority decides; the API refuses anyone else, and nothing here
// decides on its own. A decision names exactly the suggestions the page showed (their ids are in the form), never
// "whatever waits now", so nothing that arrived after the page was drawn is confirmed unseen. A successful press goes
// back to the page it came from with a fixed notice; a refusal comes back to the form in plain words.
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { SUGGESTIONS_MAX_DECISIONS, type DecideSuggestionsResponse, type SuggestionDecisionResult } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem } from '@/lib/api';
import {
  MAX_DECISIONS_PER_PRESS, chunks, decisionNotice, notPossibleWords, parsePress, summarise, suggestionsReturn, uniqueRefs, withNotice,
} from '@/lib/suggestions';

class InputProblem extends Error {}

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/** Goes to `href` with the page drawn afresh (as labels/actions.ts does). */
function goTo(href: string): never {
  try {
    refresh();
  } catch {
    // Outside a server action there is nothing kept to refresh.
  }
  redirect(href);
}

/**
 * The pressed button (`do`) says what to decide and how: `confirmed|assignment:<id>` for one suggestion,
 * `rejected|selected` for the ticked ones (`pick`), `confirmed|shown` for every one the page showed (`shown`). `back`
 * is the page to return to (lib/suggestions.ts suggestionsReturn), `hash` the part of it.
 */
export async function decideSuggestionsAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let to: string;
  try {
    const press = parsePress(text(fd, 'do'));
    if (!press) throw new InputProblem('Choose Confirm or Reject.');
    const refs = press.which === 'selected' ? uniqueRefs(fd.getAll('pick')) : press.which === 'shown' ? uniqueRefs(fd.getAll('shown')) : [press.which];
    if (!refs.length) {
      throw new InputProblem(press.which === 'selected' ? 'Tick at least one suggestion first.' : 'Nothing here waits any more. Reload the page.');
    }
    if (refs.length > MAX_DECISIONS_PER_PRESS) throw new InputProblem(`Decide at most ${MAX_DECISIONS_PER_PRESS} at a time.`);
    const results: SuggestionDecisionResult[] = [];
    for (const part of chunks(refs, SUGGESTIONS_MAX_DECISIONS)) {
      const reply = await apiJson<DecideSuggestionsResponse>('/v1/suggestions/decide', {
        method: 'POST',
        body: { decisions: part.map(r => ({ kind: r.kind, id: r.id, state: press.state })) },
      });
      results.push(...reply.results);
    }
    const summary = summarise(results);
    const single = typeof press.which === 'object' ? results[0] ?? null : null;
    if (single && single.outcome === 'not_possible') {
      return { ok: false, problem: { code: single.reason ?? 'not_found', message: notPossibleWords(single.reason) } };
    }
    const notice = decisionNotice(press.state, single ? { kind: single.kind, suggestionKind: single.suggestion?.kind } : null, summary);
    to = withNotice(suggestionsReturn(text(fd, 'back')) ?? '/suggestions', notice, text(fd, 'hash'));
  } catch (error) {
    if (error instanceof InputProblem) return { ok: false, problem: { code: 'invalid_input', message: error.message } };
    return { ok: false, problem: toProblem(error) };
  }
  goTo(to);
}
