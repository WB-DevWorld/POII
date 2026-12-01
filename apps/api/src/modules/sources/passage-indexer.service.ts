import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { DB } from '../../common/tokens.js';
import type { Db } from '../../db/client.js';
import { backfillPassages, type BackfillResult } from './passages.js';

const logLine = (event: Record<string, unknown>) => console.info(JSON.stringify(event));

/**
 * ADR-0015 §8: indexes revisions stored before passages existed, in the background. main.ts starts it once the API
 * listens, so readiness never waits for it; a shutdown lets the current revision finish and stops.
 */
@Injectable()
export class PassageIndexer implements OnApplicationShutdown {
  private running: Promise<BackfillResult | null> | null = null;
  private stopping = false;

  constructor(@Inject(DB) private readonly db: Db) {}

  /** Starts a backfill unless one is running (then returns that one). Never rejects: a failure is logged. */
  start(log: (event: Record<string, unknown>) => void = logLine): Promise<BackfillResult | null> {
    if (this.running) return this.running;
    const startedAt = Date.now();
    this.running = backfillPassages(this.db.orm, { shouldStop: () => this.stopping, log })
      .then(result => {
        if (result.revisions || result.failed || result.stopped) {
          log({ event: 'passages.backfill.finished', ...result, ms: Date.now() - startedAt });
        }
        return result;
      })
      .catch((error: unknown) => {
        log({ event: 'passages.backfill.failed', error: error instanceof Error ? error.message : String(error) });
        return null;
      })
      .finally(() => { this.running = null; });
    return this.running;
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    await this.running;
  }
}
