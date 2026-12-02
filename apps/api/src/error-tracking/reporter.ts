// ADR-0015 §8 error tracking, the sending side: one envelope per report, posted with fetch to the GlitchTip ingest URL
// of POII_ERROR_TRACKING_DSN. Off (nothing built, nothing sent) while that setting is unset. Fire and forget: a report
// never delays or fails the request, the job or the shutdown that caused it by more than REPORT_TIMEOUT_MS, never
// throws, and never logs the DSN. What a report holds is decided in event.ts.
import { inspect } from 'node:util';
import {
  authHeader, buildEvent, envelope, fingerprint, jobTags, MAX_REPORTS_PER_MINUTE, NOT_REPORTED_CODES, REPORT_TIMEOUT_MS, ReportLimiter, requestTags,
  type ErrorTrackingSettings, type RequestFacts, type Tags,
} from './event.js';

export interface ReporterOptions {
  fetch?: typeof fetch;
  now?: () => number;
  /** Where the reporter's own event lines go (JSON, one per line); console.warn by default. */
  log?: (line: string) => void;
  timeoutMs?: number;
  /** Frame paths are made relative to this directory (event.ts APP_ROOT by default). */
  root?: string;
}

/** Only the kind of failure goes to the log: an error message from fetch can name the host. */
function failureReason(error: unknown): string {
  if (typeof error === 'number') return `status_${error}`;
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  if (typeof cause === 'string' && /^[A-Z0-9_]{1,40}$/.test(cause)) return cause;
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && /^[A-Za-z]{1,40}$/.test(name) ? name : 'unknown';
}

export class ErrorReporter {
  /** True while POII_ERROR_TRACKING_DSN is set. */
  readonly enabled: boolean;
  private readonly limiter: ReportLimiter;
  private readonly inflight = new Set<Promise<void>>();
  private readonly fetch: typeof fetch;
  private readonly log: (line: string) => void;
  private readonly timeoutMs: number;
  /** Set after a failed send; the failure is logged once until a send works again. */
  private failing = false;
  /** The limiter window in which the drop was last logged. */
  private droppedLoggedFor = Number.NaN;
  /** Reports handed to fetch, for the tests and the runbook's check. */
  sent = 0;

  constructor(
    private readonly settings: ErrorTrackingSettings | null,
    private readonly release: string,
    private readonly options: ReporterOptions = {},
  ) {
    this.enabled = settings !== null;
    this.limiter = new ReportLimiter(undefined, undefined, options.now ?? Date.now);
    this.fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.log = options.log ?? (line => console.warn(line));
    this.timeoutMs = options.timeoutMs ?? REPORT_TIMEOUT_MS;
  }

  /** A request that ended with a 5xx answer in the API's exception filter. */
  captureRequest(error: unknown, facts: RequestFacts): void {
    if (!this.enabled || NOT_REPORTED_CODES.has(facts.code)) return;
    this.capture(error, () => requestTags(error, facts));
  }

  /** A background job that failed for good with an unexpected error (not a JobFailed refusal or a 4xx AppError). */
  captureJob(error: unknown, facts: { kind: string; code: string }): void {
    if (!this.enabled || NOT_REPORTED_CODES.has(facts.code)) return;
    this.capture(error, () => jobTags(error, facts));
  }

  /** An uncaught exception or unhandled rejection that is about to end the process. */
  captureProcess(error: unknown, origin: string): void {
    if (!this.enabled) return;
    this.capture(error, () => ({ origin }));
  }

  /** Waits for the reports in flight, at most `timeoutMs`. Never rejects. */
  async flush(timeoutMs: number = this.timeoutMs): Promise<void> {
    if (this.inflight.size === 0) return;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>(resolve => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref();
    });
    await Promise.race([Promise.allSettled([...this.inflight]), limit]);
    clearTimeout(timer);
  }

  /** Nest calls this on app.close(): reports still in flight get their last moment. */
  async onApplicationShutdown(): Promise<void> {
    await this.flush();
  }

  private capture(error: unknown, tags: () => Tags): void {
    try {
      const settings = this.settings!;
      const event = buildEvent(error, tags(), { release: this.release, environment: settings.environment }, { root: this.options.root });
      const outcome = this.limiter.check(fingerprint(event));
      if (outcome === 'rate_limited' && this.droppedLoggedFor !== this.limiter.window) {
        this.droppedLoggedFor = this.limiter.window;
        this.log(JSON.stringify({ event: 'error_tracking.rate_limited', limitPerMinute: MAX_REPORTS_PER_MINUTE, droppedSoFar: this.limiter.dropped.rate_limited }));
      }
      if (outcome !== 'send') return;
      this.sent++;
      const sending: Promise<void> = this.post(envelope(event)).finally(() => this.inflight.delete(sending));
      this.inflight.add(sending);
    } catch {
      // A report must never break what it reports on.
    }
  }

  private async post(body: string): Promise<void> {
    const { dsn } = this.settings!;
    try {
      const response = await this.fetch(dsn.envelopeUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-sentry-envelope', 'x-sentry-auth': authHeader(dsn) },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok) throw response.status;
      if (this.failing) this.log(JSON.stringify({ event: 'error_tracking.sending_again' }));
      this.failing = false;
    } catch (error) {
      if (this.failing) return;
      this.failing = true;
      this.log(JSON.stringify({ event: 'error_tracking.send_failed', reason: failureReason(error) }));
    }
  }
}

/** The parts of `process` the handlers use. */
export interface ProcessLike {
  on(event: 'uncaughtException', listener: (error: unknown, origin: string) => void): unknown;
}

/**
 * Reports an uncaught exception, or an unhandled rejection (Node raises it as an uncaught exception), then does what
 * Node does without a listener: prints the error and exits with code 1, after waiting at most REPORT_TIMEOUT_MS for
 * the report. Installed only while error tracking is on; otherwise Node's own behaviour is untouched.
 */
export function reportProcessErrors(
  reporter: ErrorReporter,
  proc: ProcessLike = process,
  exit: (code: number) => void = code => process.exit(code),
  print: (error: unknown) => void = error => process.stderr.write(`${inspect(error)}\n`),
): boolean {
  if (!reporter.enabled) return false;
  let exiting = false;
  proc.on('uncaughtException', (error, origin) => {
    print(error);
    if (exiting) return;
    exiting = true;
    reporter.captureProcess(error, origin);
    void reporter.flush().finally(() => exit(1));
  });
  return true;
}
