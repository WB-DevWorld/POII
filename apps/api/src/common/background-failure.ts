// Background work runs with no request waiting for it: the job runner's polling, its lease heartbeat and its hand-back
// on shutdown (ADR-0017), the passage backfill (ADR-0015 §8) and the AI result sweep (ADR-0018 §6). A failure there, a
// database out of reach for a moment above all, is caught where it happens, logged and reported here, and the work is
// tried again later. It must never become an unhandled rejection: Node (and reportProcessErrors in main.ts while error
// tracking is on) ends the process on one, and every request then fails until the container restarts.
import { exceptionType } from '../error-tracking/event.js';
import type { ErrorReporter } from '../error-tracking/reporter.js';

const CODE = /^[A-Za-z0-9_]{1,40}$/;

/**
 * What a log line may say about a failure: the error's class name and its code (a PostgreSQL SQLSTATE, a system code
 * such as ECONNREFUSED), read through `cause` as DrizzleQueryError wraps the driver's error. Never the message: a query
 * error's message holds the query text and its parameters, which can hold row values or source text.
 */
export function failureFacts(error: unknown): { error: string; code?: string } {
  for (let current = error, depth = 0; current && typeof current === 'object' && depth < 3; current = (current as { cause?: unknown }).cause, depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && CODE.test(code)) return { error: exceptionType(error), code };
  }
  return { error: exceptionType(error) };
}

/**
 * What a stored row or an API answer may say about an unexpected failure (a job's error, an upload's, an import's): a
 * fixed sentence with failureFacts, the error's class and code. Never its message, for the same reason.
 */
export function unexpectedFailure(error: unknown): string {
  const facts = failureFacts(error);
  return `An unexpected error stopped this work (${facts.error}${facts.code ? `, code ${facts.code}` : ''}).`;
}

export interface BackgroundFailure {
  /** The log event, fixed text from the code (`job.runner.tick_failed` …). */
  event: string;
  /** Error tracking's job_kind and job_code tags: fixed text from the code, never a value from a row. */
  kind: string;
  code: string;
  /** Ids, fixed labels and numbers for the log line (a job id, a job kind, a wait); never content. */
  fields?: Record<string, string | number>;
}

const warnLine = (event: Record<string, unknown>) => console.warn(JSON.stringify(event));

/** Logs and reports one failure of background work. Never throws, so a catch handler that calls it never rejects. */
export function backgroundFailed(
  error: unknown,
  failure: BackgroundFailure,
  reporter?: ErrorReporter,
  log: (event: Record<string, unknown>) => void = warnLine,
): void {
  try {
    log({ event: failure.event, ...failure.fields, ...failureFacts(error) });
  } catch {
    // A log line must never break the loop it reports on.
  }
  try {
    reporter?.captureJob(error, { kind: failure.kind, code: failure.code });
  } catch {
    // captureJob never throws; this keeps a stand-in from doing so either.
  }
}
