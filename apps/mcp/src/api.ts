// Thin HTTP client for the POII API: the GETs of the read tools and the two POSTs of the propose tools. Every request
// carries the owner token and X-POII-AI-Context: 1, so the API applies the never-send-to-AI rule (docs/api.md): reads
// withhold never-send material, and a candidate may not cite it. No retries: an error goes back to the caller with the
// API's own code, and no other credential is ever tried.
import { AI_CONTEXT_HEADER, NEXT_CURSOR_HEADER, TOTAL_HEADER, WITHHELD_HEADER } from '@poii/contracts';
import type { ApiGet, ApiPost, ApiResult, PoiiApi } from '@poii/mcp-tools';

export interface ApiConfig {
  /** Base URL of the POII API, e.g. http://127.0.0.1:3001 (no trailing /v1). */
  apiUrl: string;
  /** Owner token `poii_…`: scope read for the read tools, propose for the propose tools too. */
  token: string;
}

export type { ApiGet, ApiPost, ApiResult, PoiiApi };

const TOKEN_PATTERN = /^poii_[A-Za-z0-9_-]{43}$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** Reads POII_API_URL and POII_TOKEN. Throws with a readable message (never echoing the token) when either is unusable. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const rawUrl = env.POII_API_URL?.trim();
  if (!rawUrl) throw new Error('POII_API_URL is not set (for example http://127.0.0.1:3001)');
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('POII_API_URL is not a valid URL');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    throw new Error('POII_API_URL must use https, or http on a loopback address; the token would otherwise travel in clear text');
  }
  const token = env.POII_TOKEN?.trim();
  if (!token) throw new Error('POII_TOKEN is not set (an owner token with scope read, or propose, created on the POII tokens page)');
  if (!TOKEN_PATTERN.test(token)) throw new Error('POII_TOKEN does not look like a POII owner token (poii_ followed by 43 characters)');
  return { apiUrl: url.toString().replace(/\/+$/, ''), token };
}

type Query = Record<string, string | number | undefined>;

export function createApiClient(config: ApiConfig, fetchImpl: typeof fetch = fetch): PoiiApi {
  async function call(method: 'GET' | 'POST', path: string, query: Query, body?: unknown, idempotencyKey?: string): Promise<ApiResult> {
    const url = new URL(`${config.apiUrl}${path}`);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          accept: 'application/json', authorization: `Bearer ${config.token}`, [AI_CONTEXT_HEADER]: '1',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      return { ok: false, status: 0, error: 'api_unreachable', message: `POII API not reachable: ${(error as Error).message}`, requestId: null };
    }
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const e = (parsed ?? {}) as { error?: unknown; message?: unknown; requestId?: unknown; details?: unknown };
      return {
        ok: false,
        status: response.status,
        error: typeof e.error === 'string' ? e.error : `http_${response.status}`,
        message: typeof e.message === 'string' ? e.message : `HTTP ${response.status}`,
        requestId: typeof e.requestId === 'string' ? e.requestId : response.headers.get('x-request-id'),
        ...(e.details !== undefined ? { details: e.details } : {}),
      };
    }
    const withheld = response.headers.get(WITHHELD_HEADER);
    const total = response.headers.get(TOTAL_HEADER);
    return {
      ok: true, status: response.status, body: parsed, withheld: withheld === null ? null : Number(withheld),
      ...(total !== null ? { total: Number(total), nextCursor: response.headers.get(NEXT_CURSOR_HEADER) } : {}),
      ...(response.headers.get('idempotent-replay') === 'true' ? { replayed: true } : {}),
    };
  }

  const get: ApiGet = (path, query = {}) => call('GET', path, query);

  // The API scopes an Idempotency-Key to the workspace; the propose tools' keys are scoped further to this token's actor
  // (read once from /v1/me), so two tokens proposing the same thing never answer each other's calls.
  let me: Promise<ApiResult> | undefined;
  const post: ApiPost = async (path, body, options = {}) => {
    if (!options.idempotencyKey) return call('POST', path, {}, body);
    me ??= get('/v1/me').then(r => {
      if (!r.ok) me = undefined;
      return r;
    });
    const who = await me;
    if (!who.ok) return who;
    const actorId = (who.body as { actor?: { id?: unknown } } | null)?.actor?.id;
    if (typeof actorId !== 'string') {
      return { ok: false, status: 0, error: 'api_unexpected', message: 'The POII API did not say which actor this token is', requestId: null };
    }
    return call('POST', path, {}, body, `mcp:${actorId}:${options.idempotencyKey}`);
  };

  return { get, post };
}
