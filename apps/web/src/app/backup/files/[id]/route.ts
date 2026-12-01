// Hands the browser a backup file kept by the API, streamed through as it arrives (never held whole: a backup can be
// gigabytes). Only the wait for the API's first answer is limited; the transfer itself may take as long as it needs.
import { apiBase, currentSession } from '@/lib/api';
import { downloadHeaders, problemResponse } from '@/lib/download';
import { isId } from '@/lib/forward';
import { sessionHeaders } from '@/lib/session';
import { API_TIMEOUT_MS } from '@/lib/timeouts';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Params) {
  const { id } = await params;
  if (!isId(id)) return problemResponse(404, 'not_found', 'There is no such backup.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  let upstream: Response;
  try {
    upstream = await fetch(`${apiBase()}/v1/backups/${id}/download`, {
      headers: { accept: 'application/gzip, application/json', 'x-request-id': crypto.randomUUID(), ...sessionHeaders(await currentSession()) },
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch {
    return problemResponse(502, 'api_unreachable', 'The POII API is not reachable. Try the download again in a moment.');
  } finally {
    clearTimeout(timer);
  }
  if (!upstream.ok || !upstream.body) {
    return new Response(await upstream.text(), { status: upstream.status, headers: { 'content-type': 'application/json' } });
  }
  const named = /filename="([^"]+)"/.exec(upstream.headers.get('content-disposition') ?? '')?.[1];
  const headers = downloadHeaders(named ?? `poii-backup-${id}.ndjson.gz`, upstream.headers.get('content-type') ?? 'application/octet-stream');
  const length = upstream.headers.get('content-length');
  if (length) headers.set('content-length', length);
  return new Response(upstream.body, { headers });
}
