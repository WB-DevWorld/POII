// "Decided now" (ADR-0023 §5): the current decisions are a filter of Records, not a page of their own. The filter is
// `current=true` on /records (GET /v1/records?current=true: confirmed, and replaced by no confirmed record), with its
// word in lib/labels.ts (recordCurrentTerms). With the kind Decision it is exactly the set, in the same order, that
// the old page /decisions showed (GET /v1/decisions/current): the API test records-current.api.test.ts compares them.

/** The filter's query value, as the records page reads it and as links write it. */
export const CURRENT = 'true';

/** Where the old Current decisions page leads: Records, Decided now, decisions only. */
export const DECIDED_NOW_DECISIONS = { kind: 'decision', current: CURRENT } as const;

/**
 * Where an old link to /decisions goes: Records with "Decided now" and the kind Decision, keeping the rest of its query
 * (every value of a repeated parameter, in order). The old page read no parameter at all, so its own two always win:
 * `/decisions?kind=fact` still lists decisions, as it did. The part after `#` never reaches the server; the browser
 * keeps it across the redirect.
 */
export function decisionsRedirect(params: Record<string, string | string[] | undefined>): string {
  const out = new URLSearchParams(DECIDED_NOW_DECISIONS);
  for (const [name, value] of Object.entries(params)) {
    if (name in DECIDED_NOW_DECISIONS || value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) out.append(name, one);
  }
  return `/records?${out.toString()}`;
}
