// GET /metrics (ADR-0015 §8 Monitoring): the Prometheus text for the monitoring agent, which scrapes the API over the
// internal Docker network. Not part of the public API: Dokploy routes only /health to the API, the web app never
// forwards here (apps/web/src/lib/api.ts allows only /v1 and /health), and no signed-in person is involved. The agent
// sends POII_METRICS_TOKEN as a bearer token; without that variable the route does not exist (404).
import { createHash, timingSafeEqual } from 'node:crypto';
import { Controller, Get, Inject, NotFoundException, Req, Res } from '@nestjs/common';
import { headerValue, type PoiiRequest } from '../common/request-context.js';
import { SETTINGS } from '../common/tokens.js';
import type { Settings } from '../config.js';
import { ApiMetrics } from './metrics.js';

type ScrapeResponse = {
  setHeader(name: string, value: string): unknown;
  status(code: number): ScrapeResponse;
  json(body: unknown): unknown;
  send(body: string): unknown;
};

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/**
 * True when the Authorization header carries exactly `Bearer <expected>`. Both sides are hashed first, so the
 * comparison takes the same time whatever was sent, its length included.
 */
export function bearerMatches(header: string | undefined, expected: string): boolean {
  const presented = /^Bearer +(\S+) *$/i.exec(header ?? '')?.[1] ?? '';
  const same = timingSafeEqual(sha256(presented), sha256(expected));
  return same && presented.length > 0;
}

@Controller('metrics')
export class MetricsController {
  constructor(
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(ApiMetrics) private readonly metrics: ApiMetrics,
  ) {}

  @Get()
  async scrape(@Req() req: PoiiRequest, @Res() res: ScrapeResponse): Promise<void> {
    const expected = this.settings.metricsToken;
    // Switched off: the same answer as any path that does not exist.
    if (expected === null) throw new NotFoundException(`Cannot GET ${(req.originalUrl ?? req.url).split('?')[0]}`);
    res.setHeader('cache-control', 'no-store');
    if (!bearerMatches(headerValue(req, 'authorization'), expected)) {
      res.setHeader('www-authenticate', 'Bearer');
      res.status(401).json({ error: 'unauthorized', message: 'GET /metrics needs the monitoring bearer token.', requestId: req.requestId });
      return;
    }
    const body = await this.metrics.render();
    res.setHeader('content-type', this.metrics.contentType);
    res.status(200).send(body);
  }
}
