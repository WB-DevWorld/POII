// In-memory rate limiting of the public share-link read (ADR-0016 §6). Two fixed windows of one minute: one per client
// address (every request to /v1/shared/*, also for an unknown secret) and one per link (every request that names an
// existing link, from any address). Kept in this process only, like Better Auth's sign-in limiter: a restart forgets
// it, and with several API processes each counts on its own.
import { AppError } from '../../common/errors.js';

/** Reads per client address per minute, over all links. */
export const SHARE_READS_PER_ADDRESS = 30;
/** Reads per link per minute, from all addresses together. */
export const SHARE_READS_PER_LINK = 120;
export const SHARE_RATE_WINDOW_MS = 60_000;
/** Above this many keys, expired windows are dropped before a new key is added. */
const PRUNE_ABOVE = 10_000;

export class FixedWindowLimiter {
  private readonly windows = new Map<string, { startedAt: number; count: number }>();

  constructor(private readonly limit: number, private readonly windowMs: number) {}

  /** Counts one request for `key`. Null when it is allowed; otherwise the seconds until the window ends. */
  hit(key: string, now = Date.now()): number | null {
    let window = this.windows.get(key);
    if (!window || now - window.startedAt >= this.windowMs) {
      if (!window && this.windows.size >= PRUNE_ABOVE) this.prune(now);
      window = { startedAt: now, count: 0 };
      this.windows.set(key, window);
    }
    window.count += 1;
    if (window.count <= this.limit) return null;
    return Math.max(1, Math.ceil((window.startedAt + this.windowMs - now) / 1000));
  }

  private prune(now: number): void {
    for (const [key, window] of this.windows) if (now - window.startedAt >= this.windowMs) this.windows.delete(key);
  }
}

/** 429 rate_limited; the caller sets Retry-After from `details.retryAfterSeconds`. */
export class RateLimited extends AppError {
  constructor(public readonly retryAfterSeconds: number) {
    super(429, 'rate_limited', 'Too many requests for this shared link; try again shortly', { retryAfterSeconds });
  }
}

export class ShareRateLimits {
  private readonly byAddress = new FixedWindowLimiter(SHARE_READS_PER_ADDRESS, SHARE_RATE_WINDOW_MS);
  private readonly byLink = new FixedWindowLimiter(SHARE_READS_PER_LINK, SHARE_RATE_WINDOW_MS);

  /** Throws RateLimited when this address has read too many shared items in the current minute. */
  address(address: string): void {
    const wait = this.byAddress.hit(address);
    if (wait !== null) throw new RateLimited(wait);
  }

  /** Throws RateLimited when this link has been read too often in the current minute. */
  link(linkId: string): void {
    const wait = this.byLink.hit(linkId);
    if (wait !== null) throw new RateLimited(wait);
  }
}
