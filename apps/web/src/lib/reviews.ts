// Checking records again (owner request 2026-12-23): the list of records due for a check, at /reviews.

/** Records on one page of /reviews (the API gives at most 100). */
export const REVIEWS_PAGE = 50;

/** The choices for the next check, in months; `none` leaves the date open (the record falls due after the stale period). */
export const NEXT_CHECK_CHOICES = [
  { value: '3', label: 'In 3 months' },
  { value: '6', label: 'In 6 months' },
  { value: '12', label: 'In a year' },
  { value: 'none', label: 'No date' },
] as const;

/** The date of the next check for a choice of NEXT_CHECK_CHOICES, or null for none (or anything unknown). */
export function nextCheckAt(choice: string, now = new Date()): string | null {
  const months = Number(choice);
  if (!Number.isInteger(months) || months < 1 || months > 24) return null;
  const at = new Date(now);
  at.setUTCMonth(at.getUTCMonth() + months);
  return at.toISOString();
}

/** Words for a refusal the list shows after a press; anything else shows its code. */
export const REVIEW_PROBLEMS: Record<string, string> = {
  record_not_current: 'That record no longer counts now (it was replaced or changed), so it cannot be checked.',
  no_date: 'Choose when to check again, or say how it held up.',
  validation_failed: 'Choose how it held up. A link starts with http:// or https://.',
  authority_required: 'Only a person who can confirm records can check them.',
  role_not_allowed: 'Only a person who can confirm records can check them.',
  not_found: 'That record is no longer in POII.',
  checked_source_unknown: 'That source is not in POII.',
  checked_passage_outside: 'That passage is not in the source.',
};

export function reviewsHref(place: { offset?: number; notice?: string; problem?: string }): string {
  const search = new URLSearchParams();
  if (place.offset) search.set('offset', String(place.offset));
  if (place.notice) search.set('notice', place.notice);
  if (place.problem) search.set('problem', place.problem);
  const q = search.toString();
  return q ? `/reviews?${q}` : '/reviews';
}
