// Forwards a browser request to the internal API (ADR-0017): the import library's uploader talks to POII's own
// origin (the API is not public), and these route handlers pass the call on with the person's session. Upload
// parts are streamed straight through, never held whole. Only the paths the route handlers name are reachable.
import { apiUrl, currentSession } from './api';
import { sessionHeaders } from './session';
import { API_LONG_TIMEOUT_MS, API_TRANSFER_TIMEOUT_MS } from './timeouts';

export async function forwardToApi(request: Request, apiPath: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE'): Promise<Response> {
  const url = apiUrl(apiPath);
  if (!url) return notFound();
  const requestId = crypto.randomUUID();
  const headers: Record<string, string> = {
    accept: 'application/json',
    'x-request-id': requestId,
    ...sessionHeaders(await currentSession()),
  };
  const contentType = request.headers.get('content-type');
  if (contentType && method !== 'GET') headers['content-type'] = contentType;
  try {
    const response = await fetch(url, {
      method,
      headers,
      body: method === 'GET' || method === 'DELETE' ? undefined : request.body,
      // Required by Node's fetch to send a streamed body.
      ...(method === 'PUT' || method === 'POST' ? { duplex: 'half' } : {}),
      cache: 'no-store',
      // PUT carries an upload part, streamed from the browser as it arrives: its limit covers that transfer. Every
      // other call answers within API_LONG_TIMEOUT_MS, below the Cloudflare proxy's 100 s (./timeouts).
      signal: AbortSignal.timeout(method === 'PUT' ? API_TRANSFER_TIMEOUT_MS : API_LONG_TIMEOUT_MS),
    } as RequestInit);
    const body = await response.text();
    return new Response(body, {
      status: response.status,
      headers: { 'content-type': response.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' },
    });
  } catch {
    return Response.json(
      { error: 'api_unreachable', message: 'POII could not be reached. Your upload is kept; try again in a moment.', requestId },
      { status: 502, headers: { 'cache-control': 'no-store' } },
    );
  }
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A path segment that must be an id; anything else answers 404 before reaching the API. */
export const isId = (value: string) => ID.test(value);
export const notFound = () => Response.json({ error: 'not_found', message: 'Not found' }, { status: 404 });
