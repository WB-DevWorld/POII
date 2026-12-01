import { forwardToApi, isId } from '@/lib/forward';
import { isCrossSite, problemResponse } from '@/lib/download';

/**
 * Starts restoring a backup file that arrived through the resumable upload (ADR-0015 §8): only `{ uploadId }` is passed
 * on, and the API answers with the `backup.restore` job to watch at /api/jobs/:id.
 */
export async function POST(request: Request) {
  if (isCrossSite(request)) return problemResponse(403, 'cross_site_request', 'A restore can only be started from POII itself.');
  let uploadId: unknown;
  try {
    uploadId = ((await request.json()) as { uploadId?: unknown } | null)?.uploadId;
  } catch {
    uploadId = null;
  }
  if (typeof uploadId !== 'string' || !isId(uploadId)) return problemResponse(400, 'invalid_input', 'Send the backup file first, then start the restore.');
  const forwarded = new Request(request.url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ uploadId }),
  });
  return forwardToApi(forwarded, '/v1/restore', 'POST');
}
