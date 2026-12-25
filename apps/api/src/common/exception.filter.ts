import { Catch, HttpException, Inject, Optional, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { ApiError } from '@poii/contracts';
import { v7 } from 'uuid';
import { ErrorReporter } from '../error-tracking/reporter.js';
import { ApiMetrics, routeLabel, type HttpRequestLike } from '../metrics/metrics.js';
import { pgCode, pgConstraint } from './db-error.js';
import { AppError } from './errors.js';
import type { PoiiRequest, PoiiResponse } from './request-context.js';

const HTTP_CODES: Record<number, string> = {
  400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 405: 'method_not_allowed', 409: 'conflict',
  413: 'payload_too_large', 415: 'unsupported_media_type', 422: 'unprocessable', 429: 'too_many_requests',
};

/**
 * PostgreSQL stopped the work at a limit of the request (POII_DB_*, db/client.ts): a statement, a wait for a lock, or a
 * transaction left idle. The transaction was undone, so the same request may be sent again.
 */
const DATABASE_TIMEOUTS = new Set(['57014', '55P03', '25P03']);
export const DATABASE_TIMEOUT = 'database_timeout';
/** Sent as Retry-After with `database_timeout`. */
const DATABASE_RETRY_SECONDS = 5;

const isZodError = (e: unknown): e is { issues: unknown[] } =>
  !!e && typeof e === 'object' && (e as { name?: unknown }).name === 'ZodError' && Array.isArray((e as { issues?: unknown }).issues);

export function toErrorBody(exception: unknown, requestId: string): { status: number; body: ApiError } {
  if (exception instanceof AppError) {
    return { status: exception.status, body: { error: exception.code, message: exception.message, requestId, ...(exception.details !== undefined ? { details: exception.details } : {}) } };
  }
  if (isZodError(exception)) {
    return { status: 400, body: { error: 'validation_failed', message: 'The request did not match the contract', requestId, details: exception.issues } };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    return { status, body: { error: HTTP_CODES[status] ?? `http_${status}`, message: exception.message, requestId } };
  }
  const code = pgCode(exception);
  if (code === '23505' || code === '23503') {
    console.warn(JSON.stringify({ event: 'api.db_conflict', requestId, code, constraint: pgConstraint(exception) }));
    return { status: 409, body: { error: 'conflict', message: 'The change conflicts with existing data', requestId } };
  }
  if (code === '22P02' || code === '22007' || code === '22008') {
    return { status: 400, body: { error: 'invalid_input', message: 'A value could not be interpreted', requestId } };
  }
  if (code !== undefined && DATABASE_TIMEOUTS.has(code)) {
    return { status: 503, body: { error: DATABASE_TIMEOUT, message: 'The database took too long, so POII stopped this request. Try again in a moment', requestId } };
  }
  // Express/body-parser errors carry a 4xx status and are safe to expose.
  const status = (exception as { status?: unknown; statusCode?: unknown } | null)?.status ?? (exception as { statusCode?: unknown } | null)?.statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500 && (exception as { expose?: unknown }).expose !== false) {
    return { status, body: { error: HTTP_CODES[status] ?? `http_${status}`, message: (exception as Error).message ?? 'Bad request', requestId } };
  }
  return { status: 500, body: { error: 'internal', message: 'Internal error', requestId } };
}

/** The request path for a log line; the secret of an invitation, a share link (ADR-0016) or a password reset link (ADR-0009) never reaches a log. */
export function loggedPath(req: Pick<PoiiRequest, 'originalUrl' | 'url'>): string {
  return (req.originalUrl ?? req.url).split('?')[0]!.replace(/^(\/v1\/(?:invitations|shared|password-resets)\/)[^/]+/i, '$1:secret');
}

/** Server-side log line. Query errors carry their parameters (possibly source text) in the message: never log those. */
function describeForLog(exception: unknown): string {
  if (exception && typeof exception === 'object' && 'query' in exception && 'params' in exception) {
    const cause = (exception as { cause?: { message?: string; code?: string } }).cause;
    return `DatabaseQueryError: ${cause?.code ?? ''} ${cause?.message ?? ''}`.trim();
  }
  return exception instanceof Error ? `${exception.name}: ${exception.stack ?? exception.message}` : 'Non-error thrown';
}

/** { error, message, requestId, details? } for every failure; never a stack trace. */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  constructor(
    @Optional() @Inject(ApiMetrics) private readonly metrics?: ApiMetrics,
    @Optional() @Inject(ErrorReporter) private readonly reporter?: ErrorReporter,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<PoiiRequest>();
    const res = http.getResponse<PoiiResponse>();
    const requestId = req.requestId ?? v7();
    const { status, body } = toErrorBody(exception, requestId);
    if (status >= 500) {
      console.error(JSON.stringify({
        event: 'api.error', requestId, method: req.method, path: loggedPath(req),
        error: describeForLog(exception),
      }));
      // ADR-0015 §8: counted by its error code only (poii_unhandled_errors_total).
      this.metrics?.unhandledError(body.error);
      // ADR-0015 §8 error tracking: the same errors, reported from allowlisted facts only (never the request itself).
      this.reporter?.captureRequest(exception, {
        requestId, method: req.method, route: routeLabel(req as PoiiRequest & HttpRequestLike), status, code: body.error,
      });
    }
    res.setHeader('x-request-id', requestId);
    res.setHeader('cache-control', 'no-store');
    if (body.error === DATABASE_TIMEOUT) res.setHeader('retry-after', String(DATABASE_RETRY_SECONDS));
    res.status(status).json(body);
  }
}
