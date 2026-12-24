// Group proposals and votes (owner request 2026-12-23): the list of votes at /votes.

/** Votes on one page of /votes (the API gives at most 50). */
export const VOTES_PAGE = 20;

/** Words for a refusal the page shows after a press; anything else shows its code. */
export const VOTE_PROBLEMS: Record<string, string> = {
  vote_closed: 'That vote is closed.',
  vote_already_open: 'That record is already being voted on.',
  record_not_waiting: 'Only a record waiting for review can be put to a vote.',
  closes_in_past: 'Choose a closing time in the future.',
  authority_required: 'Only a person who can confirm records can vote.',
  role_not_allowed: 'Only a person who can confirm records can vote.',
  validation_failed: 'Choose Agree, Disagree or Abstain.',
  not_found: 'That vote or record is no longer in POII.',
};

export type VotesPlace = { state?: 'open' | 'closed'; offset?: number; notice?: string; problem?: string; record?: string };

export function votesHref(place: VotesPlace): string {
  const search = new URLSearchParams();
  if (place.state === 'closed') search.set('state', 'closed');
  if (place.offset) search.set('offset', String(place.offset));
  if (place.record) search.set('record', place.record);
  if (place.notice) search.set('notice', place.notice);
  if (place.problem) search.set('problem', place.problem);
  const q = search.toString();
  return q ? `/votes?${q}` : '/votes';
}

/** The closing time for a choice of days ahead, or null for none (or anything unknown). */
export function closesAtFor(choice: string, now = new Date()): string | null {
  const days = Number(choice);
  if (!Number.isInteger(days) || days < 1 || days > 60) return null;
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}
