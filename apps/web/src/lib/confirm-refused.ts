// What a person reads, and can press, when a confirmation that replaces an earlier record is refused (POST
// /v1/records/:id/confirm). The words are chosen on the server (`Problem.plain`), so no form's script grows with them.
import { ApiError, toProblem, type Problem } from './api';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The query parameter of a record's page that names the record to replace instead (app/records/[id]/page.tsx). */
export const INSTEAD = 'instead';
export const insteadOf = (value: string | undefined): string | null => (value && UUID.test(value) ? value.toLowerCase() : null);

type Named = { id: string; title: string };
function named(value: unknown): Named | null {
  if (!value || typeof value !== 'object') return null;
  const { id, title } = value as Partial<Named>;
  return typeof id === 'string' && UUID.test(id) && typeof title === 'string' ? { id, title } : null;
}

/**
 * The problem of a refused confirmation of `recordId`. When the earlier record was already replaced, it says by which
 * record and leads to confirming with that one instead, a press of its own. `savedId`: a suggestion this same press
 * wrote just before (actions.ts replaceEarlierAction). It exists by now, so the problem leads to it: pressing again
 * would write another.
 */
export function confirmRefused(error: unknown, recordId: string, savedId?: string): Problem {
  const problem = toProblem(error);
  const details = error instanceof ApiError ? (error.body as { details?: Record<string, unknown> } | null)?.details : null;
  const kept = savedId ? ' Its words were saved as a suggestion, which waits for review.' : '';
  const open = savedId ? { link: { href: `/records/${savedId}`, text: 'Open the suggestion' } } : {};
  switch (problem.code) {
    case 'already_replaced': {
      const by = named(details?.replacedBy);
      if (!by) break;
      return {
        ...problem,
        plain: `The earlier record was already replaced by “${by.title}”, so nothing was confirmed.${kept}`,
        ...(savedId ? open : { link: { href: `/records/${recordId}?${INSTEAD}=${by.id}#review-now`, text: 'Replace that one instead' } }),
      };
    }
    case 'replacement_loop':
      return {
        ...problem,
        plain: `The earlier record itself replaced this one, directly or through others, so this one cannot replace it. Nothing was confirmed.${kept}`,
        ...open,
      };
    case 'cannot_supersede_rejected':
      return { ...problem, plain: `The record this one would replace was rejected, so there is nothing to replace. Nothing was confirmed.${kept}`, ...open };
  }
  return { ...problem, ...open };
}
