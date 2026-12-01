// Hands the browser the topic tree as SKOS (Turtle), from `GET /v1/labels/topics.ttl`, with the person's session
// (ADR-0015 §6). The API is not public, so the "Download topics (SKOS)" link on /labels comes here. The file is small;
// it is streamed through all the same. Only the wait for the API's first answer is limited.
import { apiBase, currentSession } from '@/lib/api';
import { downloadHeaders, problemResponse } from '@/lib/download';
import { sessionHeaders } from '@/lib/session';
import { API_TIMEOUT_MS } from '@/lib/timeouts';

export const dynamic = 'force-dynamic';

export async function GET() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  let upstream: Response;
  try {
    upstream = await fetch(`${apiBase()}/v1/labels/topics.ttl`, {
      headers: { accept: 'text/turtle, application/json', 'x-request-id': crypto.randomUUID(), ...sessionHeaders(await currentSession()) },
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
  return new Response(upstream.body, { headers: downloadHeaders(named ?? 'poii-topics.ttl', 'text/turtle; charset=utf-8') });
}
