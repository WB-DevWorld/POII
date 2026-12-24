// How records relate (owner request 2026-12-23): the page at /related?record=<id>.

/** Related records on one page of /related (the API gives at most 50). */
export const RELATED_PAGE = 20;

/** A record's id as the address carries it, or null. */
export function relatedRecordParam(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : null;
}

export function relatedHref(record: string, offset = 0): string {
  const search = new URLSearchParams({ record });
  if (offset > 0) search.set('offset', String(offset));
  return `/related?${search.toString()}`;
}

/** A short line on how much two records share, or '' when they share nothing countable. */
export function sharedLine(sharedSources: number, sharedLabels: number): string {
  const parts: string[] = [];
  if (sharedSources) parts.push(sharedSources === 1 ? '1 source in common' : `${sharedSources} sources in common`);
  if (sharedLabels) parts.push(sharedLabels === 1 ? '1 label in common' : `${sharedLabels} labels in common`);
  return parts.join(', ');
}

/**
 * The word for where a related record stands, from the reading view's marks: a confirmed record that no longer counts
 * now was replaced.
 */
export function markOf(r: { reviewState: 'candidate' | 'confirmed' | 'rejected'; countsNow: boolean }): 'candidate' | 'confirmed' | 'replaced' | 'rejected' {
  if (r.reviewState === 'confirmed') return r.countsNow ? 'confirmed' : 'replaced';
  return r.reviewState;
}
