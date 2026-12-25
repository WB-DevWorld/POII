// Server-side access to the POII API. The web app never talks to the database directly.
// Every call forwards the browser's session token (local-signin), the CSRF header and the web app's Origin (ADR-0009).
import { PATH_HEADER, safeNextPath, sessionHeaders, SESSION_COOKIE } from './session';
import { API_TIMEOUT_MS } from './timeouts';
export const apiBase = () => process.env.API_INTERNAL_URL ?? 'http://localhost:3001';

/** The API paths the web app may reach: the versioned API and the health checks. Never /metrics (ADR-0015 §8). */
const REACHABLE_API_PATH = /^\/(v1|health)(\/|$)/;

/**
 * The API URL for `path`, or null when the path, once `.` and `..` segments are resolved (as fetch would), leaves
 * /v1 and /health. A route handler or page that builds a path from a URL segment can therefore never reach another
 * API path, such as the monitoring agent's GET /metrics.
 */
export function apiUrl(path: string): string | null {
  let url: URL;
  try {
    url = new URL(`${apiBase()}${path}`);
  } catch {
    return null;
  }
  return REACHABLE_API_PATH.test(url.pathname) ? url.href : null;
}

/** What a call to a path apiUrl refuses answers with: the same as an API path that does not exist. */
const unreachablePath = () => new ApiError(404, { error: 'not_found', message: 'Not found' });

/** The API's error body: `{ error, message, requestId, details? }`. */
export type ApiErrorBody = { error: string; message: string; requestId?: string; details?: unknown };

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly body: unknown) {
    super(`API ${status}`);
  }

  get code(): string {
    const body = this.body as Partial<ApiErrorBody> | null;
    return typeof body?.error === 'string' ? body.error : `http_${this.status}`;
  }

  get detail(): string {
    const body = this.body as Partial<ApiErrorBody> | null;
    return typeof body?.message === 'string' ? body.message : `The API answered with status ${this.status}.`;
  }

  get requestId(): string | undefined {
    const body = this.body as Partial<ApiErrorBody> | null;
    return typeof body?.requestId === 'string' ? body.requestId : undefined;
  }
}

/**
 * The API did not answer within the limit. `requestId` is the `x-request-id` this call sent, which the API
 * echoes into its own log lines, so a stuck request can be found there.
 */
export class ApiTimeoutError extends Error {
  constructor(public readonly timeoutMs: number, public readonly requestId: string) {
    super(`API timeout after ${timeoutMs} ms`);
    this.name = 'ApiTimeoutError';
  }
}

/**
 * `body`: sent as JSON, a string as it is, and bytes (Uint8Array, ArrayBuffer, Blob) as they are, as
 * application/octet-stream.
 * `timeoutMs`: how long to wait for the complete answer (default API_TIMEOUT_MS; see ./timeouts).
 * `anonymous`: leave the browser's session out (the CSRF header and the web app's Origin still go), for the calls of
 * someone who is not a member yet: an invitation is checked and accepted as nobody, whoever else is signed in here.
 */
export type JsonInit = Omit<RequestInit, 'body'> & { body?: unknown; idempotencyKey?: string; timeoutMs?: number; anonymous?: boolean };

/** `/signin`, with `next` set to the page being rendered when the proxy told us which one it is. */
export async function signInPath(options: { accessLobbyEnded?: boolean } = {}): Promise<string> {
  let next = '/';
  try {
    const { headers } = await import('next/headers');
    next = safeNextPath((await headers()).get(PATH_HEADER));
  } catch (error) {
    const { unstable_rethrow } = await import('next/navigation');
    unstable_rethrow(error);
  }
  const search = new URLSearchParams();
  // Peer guide §15, rule 8: AccessLobby ended the sign-in, so the next one is offered with prompt=login.
  if (options.accessLobbyEnded) search.set('accesslobby', 'session_ended');
  if (next !== '/') search.set('next', next);
  const query = search.toString();
  return query ? `/signin?${query}` : '/signin';
}

/** The browser's session cookie, when called inside a request (pages, actions, route handlers); else undefined. */
export async function currentSession(): Promise<string | undefined> {
  try {
    const { cookies } = await import('next/headers');
    return (await cookies()).get(SESSION_COOKIE)?.value;
  } catch (error) {
    // Inside Next, rethrow its own control-flow errors (dynamic rendering bail-out); outside a request
    // (unit tests, scripts) there is simply no session.
    const { unstable_rethrow } = await import('next/navigation');
    unstable_rethrow(error);
    return undefined;
  }
}

type Call = { init: RequestInit; timeoutMs: number; requestId: string };

async function buildCall(init: JsonInit): Promise<Call> {
  const { body, idempotencyKey, headers, timeoutMs = API_TIMEOUT_MS, signal, anonymous = false, ...rest } = init;
  // Bytes (a part of an upload) go as they are, as application/octet-stream; everything else as JSON.
  const binary = body instanceof Uint8Array || body instanceof ArrayBuffer || body instanceof Blob;
  const requestId = crypto.randomUUID();
  const extra: Record<string, string> = { 'x-request-id': requestId, ...sessionHeaders(anonymous ? undefined : await currentSession()) };
  if (idempotencyKey) extra['idempotency-key'] = idempotencyKey;
  const limit = AbortSignal.timeout(timeoutMs);
  return {
    timeoutMs,
    requestId,
    init: {
      ...rest,
      headers: {
        accept: 'application/json', 'content-type': binary ? 'application/octet-stream' : 'application/json', ...extra, ...((headers as Record<string, string>) ?? {}),
      },
      body: body === undefined ? undefined : binary || typeof body === 'string' ? (body as BodyInit) : JSON.stringify(body),
      cache: 'no-store',
      // The limit covers the whole answer: it also ends a body that stops arriving.
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    },
  };
}

/** A fetch that ran into its AbortSignal.timeout becomes an ApiTimeoutError; every other failure is kept. */
function failure(error: unknown, call: Call): unknown {
  return error instanceof Error && error.name === 'TimeoutError' ? new ApiTimeoutError(call.timeoutMs, call.requestId) : error;
}

/**
 * A list the API gives a page at a time says where the next page starts (`x-poii-next-cursor`,
 * `GET /v1/decisions/current`). A caller that names no `limit` wants the whole list, or all of it from its `cursor` on,
 * so the pages that follow are read too, 100 at a time; one that names a `limit` gets that page.
 */
export async function apiJson<T>(path: string, init: JsonInit = {}): Promise<T> {
  const first = await apiJsonReply<T>(path, init);
  if (!first.nextCursor || !Array.isArray(first.body) || (init.method ?? 'GET') !== 'GET') return first.body;
  const [route = path, search = ''] = path.split('?', 2);
  const params = new URLSearchParams(search);
  if (params.has('limit')) return first.body;
  const all: unknown[] = [...first.body];
  params.set('limit', '100');
  for (let cursor: string | null = first.nextCursor; cursor;) {
    params.set('cursor', cursor);
    const page: { body: unknown[]; nextCursor: string | null } = await apiJsonReply<unknown[]>(`${route}?${params.toString()}`, init);
    all.push(...page.body);
    cursor = page.nextCursor;
  }
  return all as T;
}

/**
 * Like apiJson, and says whether POII answered with the stored reply of an earlier request with the same
 * Idempotency-Key (its `idempotent-replay` header) rather than running this one.
 */
export async function apiJsonReply<T>(path: string, init: JsonInit = {}): Promise<{ body: T; replayed: boolean; nextCursor: string | null }> {
  const url = apiUrl(path);
  if (!url) throw unreachablePath();
  const call = await buildCall(init);
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, call.init);
    text = await response.text();
  } catch (error) {
    throw failure(error, call);
  }
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { error: `http_${response.status}`, message: text.slice(0, 500) };
    }
  }
  if (!response.ok) throw new ApiError(response.status, body);
  return {
    body: body as T, replayed: response.headers.get('idempotent-replay') === 'true', nextCursor: response.headers.get('x-poii-next-cursor'),
  };
}

/**
 * Raw response, for route handlers that proxy a download. The limit keeps running while the body is read,
 * so a download gets API_LONG_TIMEOUT_MS from its caller.
 */
export async function apiRaw(path: string, init: JsonInit = {}): Promise<Response> {
  const url = apiUrl(path);
  if (!url) throw unreachablePath();
  const call = await buildCall(init);
  try {
    return await fetch(url, call.init);
  } catch (error) {
    throw failure(error, call);
  }
}

/** A readable problem: the API's error code and message, or a connection failure. */
export type Problem = { code: string; message: string; status?: number; requestId?: string; issues?: string[]; plain?: string; link?: { href: string; text: string } };

export function toProblem(error: unknown): Problem {
  if (error instanceof ApiError && error.status === 401) {
    return { code: error.code, message: 'You are signed out. Sign in again to continue.', status: 401, requestId: error.requestId };
  }
  if (error instanceof ApiError) {
    const issues = issueLines((error.body as Partial<ApiErrorBody> | null)?.details);
    return { code: error.code, message: error.detail, status: error.status, requestId: error.requestId, ...(issues.length ? { issues } : {}) };
  }
  if (error instanceof ApiTimeoutError) {
    const seconds = Math.round(error.timeoutMs / 1000);
    return { code: 'api_timeout', message: `The API did not answer within ${seconds} seconds.`, requestId: error.requestId };
  }
  if (error instanceof Error) return { code: 'api_unreachable', message: `The API could not be reached (${error.message}).` };
  return { code: 'unknown_error', message: 'Something went wrong.' };
}

/** Validation details (zod issues) as short readable lines: "field.path: message". */
export function issueLines(details: unknown, max = 6): string[] {
  if (!Array.isArray(details)) return [];
  return details.slice(0, max).flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const { path, message } = item as { path?: unknown; message?: unknown };
    if (typeof message !== 'string') return [];
    const where = Array.isArray(path) && path.length ? `${path.join('.')}: ` : '';
    return [`${where}${message}`];
  });
}

export type Result<T> = { ok: true; data: T } | { ok: false; problem: Problem };

/**
 * Like apiJson, but never throws: pages render a notice instead of crashing. A 401 (signed out under
 * local-signin) sends the browser to the sign-in page instead.
 */
export async function apiTry<T>(path: string, init: JsonInit = {}): Promise<Result<T>> {
  let result: Result<T>;
  try {
    result = { ok: true, data: await apiJson<T>(path, init) };
  } catch (error) {
    result = { ok: false, problem: toProblem(error) };
  }
  if (!result.ok && result.problem.status === 401) {
    const { redirect } = await import('next/navigation');
    redirect(await signInPath({ accessLobbyEnded: result.problem.code === 'accesslobby_session_ended' }));
  }
  return result;
}

/** Builds a query string from defined, non-empty values. */
export function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}
