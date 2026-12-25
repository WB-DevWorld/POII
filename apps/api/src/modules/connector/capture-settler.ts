// ADR-0026 §2: the readable copy of a saved chat follows its messages after 10 quiet minutes, or 30 minutes after its
// last revision while messages wait. main.ts starts this sweep once the API listens (only while POII_CAPTURE_ENABLED is
// on): once at start, then once a minute.
//
// Builder's resolution: not a job of the PostgreSQL queue, although ADR-0026 §2 names one. A job there runs as the
// person who asked for it, with their capability checked again when it runs (ADR-0017); a capture token holds no
// capability, and POII has no periodic jobs (AiResultExpiry is the precedent). The sweep settles each due chat in its
// own transaction with the chat's row locked (skipped when another process holds it), so several API processes may
// sweep at once. It logs counts only, never content.
import { Inject, Injectable, Optional, type OnApplicationShutdown } from '@nestjs/common';
import { backgroundFailed } from '../../common/background-failure.js';
import { ErrorReporter } from '../../error-tracking/reporter.js';
import { longDatabaseWork } from '../../db/long-work.js';
import { CaptureService } from './capture.service.js';

/** How often the settler looks for chats whose waiting messages are due. */
export const CAPTURE_SETTLE_SWEEP_MS = 60_000;

const logLine = (event: Record<string, unknown>) => console.info(JSON.stringify(event));

@Injectable()
export class CaptureSettler implements OnApplicationShutdown {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<number | null> | null = null;

  constructor(
    @Inject(CaptureService) private readonly capture: CaptureService,
    @Optional() @Inject(ErrorReporter) private readonly reporter?: ErrorReporter,
  ) {}

  /** Sweeps now, then once a minute. The timer never keeps the process alive. */
  start(log: (event: Record<string, unknown>) => void = logLine): void {
    if (this.timer) return;
    void this.sweep(new Date(), log);
    this.timer = setInterval(() => { void this.sweep(new Date(), log); }, CAPTURE_SETTLE_SWEEP_MS);
    this.timer.unref();
  }

  /** Settles every due chat. Never rejects: a failure is logged and reported by its code, and the next sweep tries again. */
  sweep(now: Date = new Date(), log: (event: Record<string, unknown>) => void = logLine): Promise<number | null> {
    if (this.running) return this.running;
    this.running = longDatabaseWork(() => this.capture.settleDue(now))
      .then(settled => {
        if (settled) log({ event: 'capture.settled', chats: settled });
        return settled;
      })
      .catch((error: unknown) => {
        backgroundFailed(error, { event: 'capture.settle_failed', kind: 'capture.settle', code: 'settle_failed' }, this.reporter, log);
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
