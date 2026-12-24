// Group proposals and votes (owner request 2026-12-23; docs/api.md "Votes"). Off unless POII_VOTES_ENABLED=true:
// then the routes exist; otherwise they answer 404. A vote never confirms or rejects a record.
import { z } from 'zod';
import { Id, IsoTime } from './api.js';
import { Authority, RecordKind, ReviewState, VoteChoice } from './vocabulary.js';

export const POLL_QUESTION_MAX = 500;
export const VOTE_REASON_MAX = 2000;

/** `POST /v1/records/:id/polls`: what is asked (optional) and when voting stops by itself (optional, in the future). */
export const OpenPollRequest = z.object({
  question: z.string().trim().max(POLL_QUESTION_MAX).nullable().default(null),
  closesAt: IsoTime.nullable().default(null),
});
export type OpenPollRequest = z.input<typeof OpenPollRequest>;

/** `POST /v1/polls/:id/vote`: the caller's vote; voting again replaces it while the vote is open. */
export const CastVoteRequest = z.object({
  choice: VoteChoice,
  reason: z.string().trim().max(VOTE_REASON_MAX).nullable().default(null),
});
export type CastVoteRequest = z.input<typeof CastVoteRequest>;

export const VoteView = z.object({
  actorId: Id,
  displayName: z.string(),
  authority: Authority,
  choice: VoteChoice,
  reason: z.string().nullable(),
  castAt: IsoTime,
});
export type VoteView = z.infer<typeof VoteView>;

export const PollTally = z.object({ agree: z.number().int(), disagree: z.number().int(), abstain: z.number().int() });
export type PollTally = z.infer<typeof PollTally>;

export const PollView = z.object({
  id: Id,
  record: z.object({ id: Id, kind: RecordKind, title: z.string(), reviewState: ReviewState }),
  question: z.string().nullable(),
  openedByActorId: Id,
  openedByDisplayName: z.string(),
  openedAt: IsoTime,
  closesAt: IsoTime.nullable(),
  /** Closed by a person, or by its `closesAt` having passed. */
  open: z.boolean(),
  closedAt: IsoTime.nullable(),
  tally: PollTally,
  /** Every vote, at most 100 (the people who can confirm in one workspace). */
  votes: z.array(VoteView),
  /** The caller's own vote, or null. */
  myChoice: VoteChoice.nullable(),
});
export type PollView = z.infer<typeof PollView>;

/** `GET /v1/polls?state=open|closed`: newest first, paged (default 20, at most 50). */
export const ListPollsQuery = z.object({
  state: z.enum(['open', 'closed']).default('open'),
  recordId: Id.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const PollsResponse = z.object({
  items: z.array(PollView),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type PollsResponse = z.infer<typeof PollsResponse>;
