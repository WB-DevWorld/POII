// Hands the browser the audit log as a file, streamed through as the API sends it (never held whole). Only the wait for
// the API's first answer is limited, as for a backup file.
import { apiBase, currentSession } from '@/lib/api';
import { auditExportApiPath, parseAuditPlace } from '@/lib/audit-log';
import { downloadHeaders, problemResponse } from '@/lib/download';
import { sessionHeaders } from '@/lib/session';
import { API_TIMEOUT_MS } from '@/lib/timeouts';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const format = params.format === 'jsonl' ? 'jsonl' : 'csv';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  let upstream: Response;
  try {
    upstream = await fetch(`${apiBase()}${auditExportApiPath(parseAuditPlace(params), format)}`, {
      headers: { 'x-request-id': crypto.randomUUID(), ...sessionHeaders(await currentSession()) },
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
  return new Response(upstream.body, {
    headers: downloadHeaders(named ?? `poii-audit-log.${format}`, upstream.headers.get('content-type') ?? 'application/octet-stream'),
  });
}
