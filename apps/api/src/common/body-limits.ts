// How large a request body each route reads. Most requests are small, so POII reads at most SMALL_BODY_LIMIT and answers
// 413 payload_too_large above it, before parsing. The routes below carry a whole text, export, backup or file part and
// keep their larger limit (app.module.ts: JSON_BODY_LIMIT, UPLOAD_PART_BODY_LIMIT); on them, who asks is checked before
// a body that may be over the small limit is read. A new route that takes more than the small limit is added here.
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { IdentityPort } from '../ports/identity.js';
import { CONNECTOR_MCP_ROUTE, normalizedPath } from './context.interceptor.js';
import { headerValue, requestPath, type PoiiRequest } from './request-context.js';

/**
 * Counted from the contracts with each character as a six-byte JSON escape, the largest request on every other route is
 * 0.65 MB (accepting 500 export projects), and a record with a body of 100,000 characters is 0.6 MB plus its evidence
 * and time conflicts, whose number the contract leaves open: 200 of each at their longest still fit
 * (test/body-limits.unit.test.ts reads the contracts and compares).
 */
export const SMALL_BODY_LIMIT = '2mb';
const SMALL_BODY_BYTES = 2 * 1024 * 1024;
/** The connector's tools: one saves a text of up to 1,000,000 characters, again at most six bytes each. */
export const MCP_BODY_LIMIT = '8mb';

type Route = readonly [method: string, path: RegExp];

/** JSON up to JSON_BODY_LIMIT: a source's text, an export's conversations, a v1 backup document. */
const LARGE_JSON: readonly Route[] = [
  ['POST', /^\/v1\/sources$/],
  ['POST', /^\/v1\/sources\/[^/]+\/revisions$/],
  ['POST', /^\/v1\/imports\/conversations(?:\/preview)?$/],
  ['POST', /^\/v1\/restore$/],
];
/** Raw bytes up to UPLOAD_PART_BODY_LIMIT. */
const LARGE_RAW: readonly Route[] = [['PUT', /^\/v1\/uploads\/[^/]+\/parts\/[^/]+$/]];
/** A path whose own handler reads the body and holds its own limit (ADR-0026 §9), so nothing here may read it first. */
const READS_ITS_OWN_BODY: readonly Route[] = [['POST', /^\/v1\/captures\/messages$/]];

type BodyRequest = Pick<PoiiRequest, 'method' | 'originalUrl' | 'url' | 'headers'>;

const isOneOf = (routes: readonly Route[], req: BodyRequest): boolean => {
  const path = normalizedPath(requestPath(req as PoiiRequest));
  return routes.some(([method, pattern]) => method === req.method.toUpperCase() && pattern.test(path));
};

export type BodyLimit = 'small' | 'mcp' | 'large' | 'own';

/** Which limit a JSON or raw body of this request gets. */
export function bodyLimitFor(req: BodyRequest, kind: 'json' | 'raw'): BodyLimit {
  if (isOneOf(kind === 'json' ? LARGE_JSON : LARGE_RAW, req)) return 'large';
  if (kind === 'json' && isOneOf(READS_ITS_OWN_BODY, req)) return 'own';
  return kind === 'json' && normalizedPath(requestPath(req as PoiiRequest)) === CONNECTOR_MCP_ROUTE ? 'mcp' : 'small';
}

/** False only when the headers show that the body is within the small limit: sent whole, uncompressed, with its length. */
function mayBeLarge(req: PoiiRequest): boolean {
  if ((headerValue(req, 'content-encoding') ?? 'identity').toLowerCase() !== 'identity') return true;
  if (headerValue(req, 'transfer-encoding') !== undefined) return true;
  return Number(headerValue(req, 'content-length') ?? 0) > SMALL_BODY_BYTES;
}

/**
 * Registered before the parsers of the larger limits, which then find every other body already read. `skip` names a
 * path prefix whose handler reads the raw body itself (Better Auth's), or null.
 */
export function useBodyLimits(http: NestExpressApplication, identity: IdentityPort, skip: string | null): void {
  const skipped = (req: PoiiRequest) => {
    if (skip === null) return false;
    const path = normalizedPath(requestPath(req));
    return path === skip || path.startsWith(`${skip}/`);
  };
  // The same check, with the same refusal, that the context interceptor makes once the body is read.
  http.use((req: PoiiRequest, _res: unknown, next: (error?: unknown) => void) => {
    const large = bodyLimitFor(req, 'json') === 'large' || bodyLimitFor(req, 'raw') === 'large';
    if (!large || !mayBeLarge(req)) { next(); return; }
    identity.resolve({ headers: req.headers, method: req.method }).then(() => next(), next);
  });
  const reads = (kind: 'json' | 'raw', mediaType: string, limit: BodyLimit) => (message: unknown) => {
    const req = message as PoiiRequest;
    return (headerValue(req, 'content-type') ?? '').split(';')[0]!.trim().toLowerCase() === mediaType
      && !skipped(req) && bodyLimitFor(req, kind) === limit;
  };
  http.useBodyParser('json', { limit: SMALL_BODY_LIMIT, type: reads('json', 'application/json', 'small') });
  http.useBodyParser('json', { limit: MCP_BODY_LIMIT, type: reads('json', 'application/json', 'mcp') });
  http.useBodyParser('raw', { limit: SMALL_BODY_LIMIT, type: reads('raw', 'application/octet-stream', 'small') });
}
