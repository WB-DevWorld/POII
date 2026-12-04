// ADR-0018 §6: stored AI results (`ai_result`) are removed 90 days after the provider answered (AI_RESULT_KEEP_DAYS,
// default, owner to confirm). main.ts starts the sweep once the API listens: once at start, then once a day
// (AI_RESULT_SWEEP_INTERVAL_MS). Lookups already ignore an entry from the moment it expires (result-cache.ts findResult),
// so the sweep only frees the space; a missed day changes nothing a person sees.
//
// Not a job of the PostgreSQL queue (ADR-0017): a job there runs as the person who asked for it, with their capability
// checked again when it runs, and POII has no periodic jobs and no actor with a capability to run one as. Several API
// processes may sweep at once: the delete is the same whoever runs it. The sweep logs counts only, never content.
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { expireResults } from '../../ai/result-cache.js';
import { AI_RESULT_SWEEP_INTERVAL_MS } from '../../ai/settings.js';
import { DB } from '../../common/tokens.js';
import type { Db } from '../../db/client.js';

const logLine = (event: Record<string, unknown>) => console.info(JSON.stringify(event));

@Injectable()
export class AiResultExpiry implements OnApplicationShutdown {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<number | null> | null = null;

  constructor(@Inject(DB) private readonly db: Db) {}

  /** Sweeps now, then once a day. The timer never keeps the process alive. */
  start(log: (event: Record<string, unknown>) => void = logLine): void {
    if (this.timer) return;
    void this.sweep(new Date(), log);
    this.timer = setInterval(() => { void this.sweep(new Date(), log); }, AI_RESULT_SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  /** Removes every stored result made 90 days or more before `now`. Never rejects: a failure is logged, and null returned. */
  sweep(now: Date = new Date(), log: (event: Record<string, unknown>) => void = logLine): Promise<number | null> {
    if (this.running) return this.running;
    this.running = expireResults(this.db.orm, now)
      .then(removed => {
        if (removed) log({ event: 'ai.results.expired', removed });
        return removed;
      })
      .catch((error: unknown) => {
        log({ event: 'ai.results.expiry_failed', error: error instanceof Error ? error.message : String(error) });
        return null;
      })
      .finally(() => { this.running = null; });
    return this.running;
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }
}
