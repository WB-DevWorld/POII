import { createHash } from 'node:crypto';

/**
 * How long after a send that made a record the same send, made again, is answered with that record: 10 minutes
 * (docs/quality/experience-audit.md, EA-005).
 */
export const RETRY_WINDOW_MS = 10 * 60 * 1000;

/** How many replayed records one send looks past before the next replayed record is its answer (see `sendOnce`). */
export const RETRY_CHAIN_LIMIT = 10;

/**
 * The Idempotency-Key for a send that makes something new (POST /v1/records): the same for the same person sending
 * the same request, whenever they send it.
 *
 * Why it is derived and not a random key in the form: when the connection drops after POII stored the record but
 * before the browser heard back, the page cannot know it was stored. The person sends again, often after a reload,
 * which renders the form afresh, so a key kept in the form would be new and POII would make a second record. Derived
 * from the request, the retry carries the first key, and the API answers it with the record already made (ADR-0005:
 * "a retry returns the first result"; apps/api/src/common/context.interceptor.ts).
 *
 * - `session` is the person's session value; only its hash goes into the key, so two people never share one, and
 *   no session value reaches the stored key.
 * - No clock goes into the key, so no edge of a time window can give a send and its retry two keys. How long a
 *   replayed record stays the answer is decided by `sendOnce`, from the time POII recorded it.
 */
export function retryKey(kind: string, session: string | undefined, body: unknown): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([kind, session ?? '', body]))
    .digest('hex');
  return `${kind}:${digest}`;
}

/** What one send was answered with: the record, and whether it was a stored first answer (`Idempotent-Replay`). */
export interface SendReply<T> {
  body: T;
  replayed: boolean;
}

/**
 * Sends a request that makes a record, under `retryKey`, so that the same send made again within RETRY_WINDOW_MS of
 * the first is answered with the record the first made, wherever the clock stands. A replayed record is not the
 * answer, and the request is sent once more under a key that names it, so that a new record is made, when:
 *
 * - POII recorded it RETRY_WINDOW_MS or longer ago (its `recordedAt`): marking the same passage the same way later
 *   is the person's new choice; or
 * - it no longer counts (`counts` says so: rejected, or deleted since), however recent (#405).
 *
 * Each record made that way is keyed after the one before it, so a later send follows that chain to its end: one more
 * replay for each record the same person already made from the same request in this session. After
 * RETRY_CHAIN_LIMIT of them the next replayed record is the answer, and no new one is made.
 *
 * `recordedAt` is POII's clock and `now` the web server's; they run on one host, so the two agree to well within the
 * window. A `recordedAt` that cannot be read counts as recent: the safe answer to a retry is the record already made.
 */
export async function sendOnce<T extends { id: string; recordedAt: string }>(request: {
  kind: string;
  session: string | undefined;
  body: unknown;
  send: (key: string) => Promise<SendReply<T>>;
  counts: (record: T) => Promise<boolean>;
  now?: () => number;
}): Promise<T> {
  const { kind, session, body, send, counts, now = Date.now } = request;
  let key = retryKey(kind, session, body);
  for (let replays = 0; ; replays++) {
    const { body: record, replayed } = await send(key);
    if (!replayed || replays === RETRY_CHAIN_LIMIT) return record;
    const age = now() - Date.parse(record.recordedAt);
    if (!(age >= RETRY_WINDOW_MS) && (await counts(record))) return record;
    key = retryKey(kind, session, { after: record.id, body });
  }
}
