import { createHash } from 'node:crypto';

/**
 * How long a send that makes a record can be retried and still be answered with the record the first send made: 10
 * minutes (docs/quality/experience-audit.md, EA-005).
 */
export const RETRY_WINDOW_MS = 10 * 60 * 1000;

/**
 * The Idempotency-Key for a send that makes something new (POST /v1/records), the same for the same person sending the
 * same request in the same 10-minute window.
 *
 * Why it is derived and not a random key in the form: when the connection drops after POII stored the record but
 * before the browser heard back, the page cannot know it was stored. The person sends again, often after a reload,
 * which renders the form afresh, so a key kept in the form would be new and POII would make a second record. Derived
 * from the request, the retry carries the first key, and the API answers it with the record already made (ADR-0005:
 * "a retry returns the first result"; apps/api/src/common/context.interceptor.ts).
 *
 * - `session` is the person's session value; only its hash goes into the key, so two people never share one, and
 *   no session value reaches the stored key.
 * - The same mark sent again on purpose within the window opens the record the first one made; after it, a second
 *   record is made as before. A retry that crosses the window's edge can still make a second record.
 */
export function retryKey(kind: string, session: string | undefined, body: unknown, now: number = Date.now()): string {
  const window = Math.floor(now / RETRY_WINDOW_MS);
  const digest = createHash('sha256')
    .update(JSON.stringify([kind, session ?? '', window, body]))
    .digest('hex');
  return `${kind}:${digest}`;
}
