// ADR-0025 §4 and §7: "Download the original". Hands the signed-in person the bytes of a file as it was brought in,
// streamed through as they arrive (never held whole: a file can be up to 200 MB). Only the wait for the API's first
// answer is limited; the transfer itself may take as long as it needs.
//
// The API decides who may have it (signed-in people who may read the source; never a token, a connector or a link, and
// never in AI context), audits every download and names the bytes' SHA-256. It is always an attachment with `nosniff`,
// never drawn on POII's own origin, and never stored by the browser or the service worker (`no-store`; public/sw.js
// leaves every address but a source's page and its Reader to the network).
import { ORIGINAL_SHA256_HEADER } from '@poii/contracts';
import { apiBase, currentSession } from '@/lib/api';
import { downloadHeaders } from '@/lib/download';
import { isId } from '@/lib/forward';
import { sessionHeaders } from '@/lib/session';
import { API_TIMEOUT_MS } from '@/lib/timeouts';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** A plain sentence for the person who clicked the link: the browser shows it as it is. */
function said(status: number, sentence: string): Response {
  return new Response(`${sentence}\n`, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' },
  });
}

/** What the API's refusal means, in words. */
function refusal(status: number, code: string | undefined): string {
  if (code === 'original_not_held') return 'This version has no original to download: its text is all POII holds of it.';
  if (code === 'original_missing') return 'The original of this version is recorded, but its bytes are missing from storage. Tell the owner.';
  if (status === 401) return 'You are signed out. Sign in again, then download the original from the source.';
  if (status === 404) return 'There is no original to download: the source or this version of it is not there, or it was deleted.';
  if (status === 403) return 'Only a person who is signed in can download an original.';
  return 'The original could not be downloaded. Try again in a moment.';
}

export async function GET(request: Request, { params }: Params) {
  const { id } = await params;
  const revision = new URL(request.url).searchParams.get('revision');
  if (!isId(id) || (revision !== null && !isId(revision))) return said(404, refusal(404, undefined));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  let upstream: Response;
  try {
    upstream = await fetch(`${apiBase()}/v1/sources/${id}/original${revision ? `?revisionId=${revision}` : ''}`, {
      headers: { accept: 'application/octet-stream, application/json', 'x-request-id': crypto.randomUUID(), ...sessionHeaders(await currentSession()) },
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch {
    return said(502, 'The POII API is not reachable. Try the download again in a moment.');
  } finally {
    clearTimeout(timer);
  }
  if (!upstream.ok || !upstream.body) {
    const body = (await upstream.json().catch(() => null)) as { error?: string } | null;
    return said(upstream.status >= 400 ? upstream.status : 502, refusal(upstream.status, body?.error));
  }
  const headers = downloadHeaders('original', upstream.headers.get('content-type') ?? 'application/octet-stream');
  // The API names the file: a safe ASCII name and the name it was brought in under (RFC 6266 `filename*`).
  const disposition = upstream.headers.get('content-disposition');
  if (disposition?.startsWith('attachment;')) headers.set('content-disposition', disposition);
  for (const name of ['content-length', 'etag', ORIGINAL_SHA256_HEADER]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { headers });
}
