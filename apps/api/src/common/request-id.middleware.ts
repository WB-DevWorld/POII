import { v7 } from 'uuid';
import type { PoiiRequest, PoiiResponse } from './request-context.js';

const ACCEPTABLE = /^[A-Za-z0-9._:-]{1,128}$/;
/** A shared item's route (ADR-0016 §6): every answer there, refusals included, is hidden from search engines. */
const SHARED = /^\/v1\/shared(\/|\?|$)/i;

/**
 * Echoes a sane incoming x-request-id or issues a UUID; every /v1 response is cache-control: no-store, and every answer
 * of /v1/shared/* also carries X-Robots-Tag: noindex, nofollow.
 */
export function requestIdMiddleware(req: PoiiRequest, res: PoiiResponse, next: () => void): void {
  const incoming = req.headers['x-request-id'];
  const value = Array.isArray(incoming) ? incoming[0] : incoming;
  req.requestId = value && ACCEPTABLE.test(value) ? value : v7();
  res.setHeader('x-request-id', req.requestId);
  const url = req.originalUrl ?? req.url;
  if (url === '/v1' || url.startsWith('/v1/') || url.startsWith('/v1?')) res.setHeader('cache-control', 'no-store');
  if (SHARED.test(url)) {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-robots-tag', 'noindex, nofollow');
  }
  next();
}
