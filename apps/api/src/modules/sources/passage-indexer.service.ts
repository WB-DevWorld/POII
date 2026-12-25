import { Inject, Injectable, Optional, type OnApplicationShutdown } from '@nestjs/common';
import { backgroundFailed } from '../../common/background-failure.js';
import { DB } from '../../common/tokens.js';
import type { Db } from '../../db/client.js';
import { longDatabaseWork } from '../../db/long-work.js';
import { ErrorReporter } from '../../error-tracking/reporter.js';
import { backfillPassages, type BackfillResult } from './passages.js';

const logLine = (event: Record<string, unknown>) => console.info(JSON.stringify(event));

/** After a backfill that could not finish (the database out of reach), the next try waits this long, doubling each time. */
export const BACKFILL_RETRY_MS = 60_000;
const BACKFILL_RETRY_MAX_MS = 60 * 60_000;

/**
 * ADR-0015 §8: indexes revisions stored before passages existed, in the background. main.ts starts it once the API
 * listens, so readiness never waits for it; a shutdown lets the current revision finish and stops. A backfill that
 * fails is logged and reported (never the error's message) and tried again later, until one finishes.
 */
@Injectable()
export class PassageIndexer implements OnApplicationShutdown {
  private running: Promise<BackfillResult | null> | null = null;
  private stopping = false;
  private retry: NodeJS.Timeout | null = null;
  private failures = 0;
  /** The first wait before trying again (BACKFILL_RETRY_MS); tests shorten it. */
  retryMs = BACKFILL_RETRY_MS;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Optional() @Inject(ErrorReporter) private readonly reporter?: ErrorReporter,
  ) {}

  /** Starts a backfill unless one is running (then returns that one). Never rejects: a failure is logged. */
  start(log: (event: Record<string, unknown>) => void = logLine): Promise<BackfillResult | null> {
    if (this.running) return this.running;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const startedAt = Date.now();
    this.running = longDatabaseWork(() => backfillPassages(this.db.orm, { shouldStop: () => this.stopping, log }))
      .then(result => {
        this.failures = 0;
        if (result.revisions || result.failed || result.stopped) {
          log({ event: 'passages.backfill.finished', ...result, ms: Date.now() - startedAt });
        }
        return result;
      })
      .catch((error: unknown) => {
        const retryInMs = this.retryLater(log);
        backgroundFailed(error, {
          event: 'passages.backfill.failed', kind: 'passages.backfill', code: 'backfill_failed', ...(retryInMs === null ? {} : { fields: { retryInMs } }),
        }, this.reporter, log);
        return null;
      })
      .finally(() => { this.running = null; });
    return this.running;
  }

  /** Tries again after a wait that doubles with each failure in a row (at most an hour); null while shutting down. */
  private retryLater(log: (event: Record<string, unknown>) => void): number | null {
    if (this.stopping) return null;
    this.failures++;
    const wait = Math.min(BACKFILL_RETRY_MAX_MS, this.retryMs * 2 ** (this.failures - 1));
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.start(log);
    }, wait);
    this.retry.unref();
    return wait;
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    await this.running;
  }
}
