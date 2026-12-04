// POST /v1/web-errors (ADR-0015 Targets, "Errors": under 0.5% of requests fail on POII's side). The web app counts its
// own failures here, as page timing reports its figures (page-timing.controller.ts): its server sends one when a page
// render, a server action, a route handler or the proxy throws for a signed-in person (apps/web/src/instrumentation.ts),
// and a signed-in person's browser sends one, through the web app's POST /api/web-errors, for an uncaught error, an
// unhandled rejection or an error page the server did not see. The report only adds one to a counter GET /metrics
// shows (metrics.ts). Nothing is stored, logged or audited, and nothing in the report names the person, the address or
// anything on the page: the contract (WebErrorReport in @poii/contracts) allows a side, a kind and a route template.
import { Body, Controller, HttpCode, Inject, Post, Res } from '@nestjs/common';
import { WebErrorReport } from '@poii/contracts';
import { can, roleOf } from '../authorization/authorization.js';
import { AppError } from '../common/errors.js';
import { Ctx, type PoiiResponse, type RequestContext } from '../common/request-context.js';
import { parse } from '../common/util.js';
import { ApiMetrics } from './metrics.js';
import { MinuteLimiter } from './page-timing.controller.js';

/**
 * Error counts one person may send per minute, both sides together. A page view sends at most four from the browser;
 * the server sends one per failed request.
 */
export const WEB_ERRORS_PER_MINUTE = 60;

@Controller('v1/web-errors')
export class WebErrorsController {
  private readonly limiter = new MinuteLimiter(WEB_ERRORS_PER_MINUTE);

  constructor(@Inject(ApiMetrics) private readonly metrics: ApiMetrics) {}

  /**
   * 204 whether or not metrics are on (without POII_METRICS_TOKEN the report is checked, then dropped). Only a person
   * with an active membership, of any role: a token or an assistant gets 403 `person_required`. 429 `rate_limited`
   * past WEB_ERRORS_PER_MINUTE in a minute; 400 `validation_failed` for anything the contract does not allow.
   */
  @Post()
  @HttpCode(204)
  record(@Ctx() ctx: RequestContext, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse): void {
    if (!can(ctx.actor, 'read') || roleOf(ctx.actor) === null) {
      throw new AppError(403, 'person_required', 'Only the web app sends error counts, for a signed-in person');
    }
    const report = parse(WebErrorReport, body);
    if (!this.limiter.take(ctx.actor.id)) {
      this.metrics.webErrorRateLimited(report.side);
      const retryAfterSeconds = this.limiter.retryAfterSeconds();
      res.setHeader('retry-after', String(retryAfterSeconds));
      throw new AppError(429, 'rate_limited', `At most ${WEB_ERRORS_PER_MINUTE} error counts a minute`, { retryAfterSeconds });
    }
    this.metrics.recordWebError(report);
  }
}
