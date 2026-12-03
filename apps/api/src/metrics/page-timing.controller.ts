// POST /v1/page-timing (ADR-0015 Targets, "Page speed": real-user timing sent to POII's own API). A signed-in person's
// browser reports how fast one page view was (apps/web/src/lib/page-timing.ts, through the web app's
// POST /api/page-timing); the values only go into the histograms GET /metrics shows (metrics.ts). Nothing is stored,
// logged or audited, and nothing in the report names the person, the page's address or anything on it: the contract
// (PageTimingReport in @poii/contracts) allows a page route template, a device class and three numbers.
import { Body, Controller, HttpCode, Inject, Post, Res } from '@nestjs/common';
import { PageTimingReport } from '@poii/contracts';
import { can, roleOf } from '../authorization/authorization.js';
import { AppError } from '../common/errors.js';
import { Ctx, type PoiiResponse, type RequestContext } from '../common/request-context.js';
import { parse } from '../common/util.js';
import { ApiMetrics } from './metrics.js';

/** Reports one person may send per minute. A page view sends one; more than one a second is not browsing. */
export const PAGE_TIMING_PER_MINUTE = 60;

/**
 * Counts per key in fixed one-minute windows, in memory. Keys are actor ids; the map holds only the current minute's
 * senders, so it never grows past the number of people active in one minute.
 */
export class MinuteLimiter {
  private window = -1;
  private readonly counts = new Map<string, number>();

  constructor(private readonly perMinute: number, private readonly now: () => number = Date.now) {}

  /** True when `key` may go on; counts the attempt either way. */
  take(key: string): boolean {
    const window = Math.floor(this.now() / 60_000);
    if (window !== this.window) {
      this.window = window;
      this.counts.clear();
    }
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    return count <= this.perMinute;
  }

  /** Seconds until the current window ends. */
  retryAfterSeconds(): number {
    return Math.max(1, Math.ceil((60_000 - (this.now() % 60_000)) / 1000));
  }
}

@Controller('v1/page-timing')
export class PageTimingController {
  private readonly limiter = new MinuteLimiter(PAGE_TIMING_PER_MINUTE);

  constructor(@Inject(ApiMetrics) private readonly metrics: ApiMetrics) {}

  /**
   * 204 whether or not metrics are on (without POII_METRICS_TOKEN the report is checked, then dropped). Only a person
   * with an active membership, of any role: a token or an assistant gets 403 `person_required`. 429 `rate_limited`
   * past PAGE_TIMING_PER_MINUTE in a minute; 400 `validation_failed` for anything the contract does not allow.
   */
  @Post()
  @HttpCode(204)
  record(@Ctx() ctx: RequestContext, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse): void {
    if (!can(ctx.actor, 'read') || roleOf(ctx.actor) === null) {
      throw new AppError(403, 'person_required', 'Only a signed-in person\'s browser sends page timing');
    }
    if (!this.limiter.take(ctx.actor.id)) {
      this.metrics.pageTimingRateLimited();
      const retryAfterSeconds = this.limiter.retryAfterSeconds();
      res.setHeader('retry-after', String(retryAfterSeconds));
      throw new AppError(429, 'rate_limited', `At most ${PAGE_TIMING_PER_MINUTE} page timing reports a minute`, { retryAfterSeconds });
    }
    this.metrics.recordPageTiming(parse(PageTimingReport, body));
  }
}
