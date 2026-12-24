// Past chats (ADR-0029): scripts/poii-past-chats.mjs, run on the person's own computer, sends the chats it finds there.
// Both paths answer 404 unless POII_PAST_CHATS_ENABLED=true.
import { z } from 'zod';

const Id = z.uuid();

export const PAST_CHATS_MAX_CONVERSATIONS = 50;
export const PAST_CHATS_MAX_SESSIONS = 20;
const MAX_SESSION_CHARS = 5_000_000;

const Exported = {
  /** Conversations as the export file holds them, unread by the script. One that cannot be read is reported, not fatal. */
  conversations: z.array(z.unknown()).min(1).max(PAST_CHATS_MAX_CONVERSATIONS),
  fileName: z.string().max(500).optional(),
  /** Never sent to AI unless the person's own settings file says otherwise. */
  aiAllowed: z.boolean().default(false),
};

/** A Claude Code session, already reduced to prompts and final answers, with secrets withheld, by the hook's own code. */
export const PastChatSession = z.object({
  sessionId: z.string().regex(/^[A-Za-z0-9-]{1,100}$/),
  projectName: z.string().min(1).max(300),
  content: z.string().min(1).max(MAX_SESSION_CHARS),
  captured: z.array(z.enum(['prompts', 'answers'])).min(1).max(2),
  messages: z.array(z.object({
    index: z.number().int().positive(),
    role: z.enum(['user', 'assistant']),
    timestamp: z.string().max(40).nullable(),
    startChar: z.number().int().nonnegative(),
    endChar: z.number().int().nonnegative(),
  })).min(1).max(20_000),
  redaction: z.object({ withheldLines: z.number().int().nonnegative(), patterns: z.array(z.string().max(100)).max(200) }),
});
export type PastChatSession = z.infer<typeof PastChatSession>;

/** `POST /v1/past-chats` (`propose`). */
export const PastChatsRequest = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('chatgpt'), ...Exported }),
  z.object({ tool: z.literal('claude'), ...Exported }),
  z.object({
    tool: z.literal('claude_code'), sessions: z.array(PastChatSession).min(1).max(PAST_CHATS_MAX_SESSIONS),
    aiAllowed: z.boolean().default(false),
  }),
]);
export type PastChatsRequest = z.infer<typeof PastChatsRequest>;

export const pastChatOutcomes = [
  'created', 'revised', 'unchanged', 'older', 'deleted_skipped', 'duplicate_content', 'unreadable', 'left_to_hook',
] as const;
export const PastChatOutcome = z.enum(pastChatOutcomes);
export type PastChatOutcome = z.infer<typeof PastChatOutcome>;

export const PastChatsResponse = z.object({
  /** One for each chat sent, in the order sent. */
  results: z.array(z.object({ outcome: PastChatOutcome, sourceId: Id.nullable() })),
});
export type PastChatsResponse = z.infer<typeof PastChatsResponse>;

/** `GET /v1/past-chats/runs` (`read`): the newest deliveries, at most this many. */
export const PAST_CHATS_MAX_RUNS = 20;
export const PastChatsRuns = z.object({
  runs: z.array(z.object({
    at: z.iso.datetime({ offset: true }),
    tool: z.enum(['chatgpt', 'claude', 'claude_code']),
    counts: z.partialRecord(PastChatOutcome, z.number().int().positive()),
  })).max(PAST_CHATS_MAX_RUNS),
});
export type PastChatsRuns = z.infer<typeof PastChatsRuns>;
