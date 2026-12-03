// The web app's check of a page timing report (app/api/page-timing/route.ts; ADR-0015 Targets, page speed), on the
// server only: it loads the contract's schema, which the page's own script (lib/page-timing.ts) never does. A report is
// read up to MAX_REPORT_BYTES, checked against the contract and against this app's own page routes, and only the
// checked fields go on to the API: never the bytes as they came.
import type { PageTimingReport } from '@poii/contracts';
import { MAX_REPORT_BYTES, PAGE_ROUTES } from './page-timing';

const NO_STORE = { 'cache-control': 'no-store' };
const pageRoutes = new Set<string>(PAGE_ROUTES);

/**
 * A refusal in the API's error shape, never kept by a cache. Like every POII error it carries a request id: the API's
 * own when the API refused, else a new one.
 */
export const refusal = (status: number, error: string, message: string, requestId: string = crypto.randomUUID()) =>
  Response.json({ error, message, requestId }, { status, headers: NO_STORE });

/** The body as text when it is at most `limit` bytes; null when it is longer (reading stops there). */
export async function readLimited(request: Request, limit: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > limit) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(parts));
}

/** The report as the API may receive it, or the refusal to answer with. */
export async function checkedReport(request: Request): Promise<PageTimingReport | Response> {
  if (!/^application\/json(\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
    return refusal(415, 'unsupported_media_type', 'Page timing is sent as JSON.');
  }
  const text = await readLimited(request, MAX_REPORT_BYTES);
  if (text === null) return refusal(413, 'payload_too_large', `A page timing report is at most ${MAX_REPORT_BYTES} bytes.`);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return refusal(400, 'invalid_json', 'The report is not JSON.');
  }
  // Loaded when needed (a module import here would stop the unit tests, which run without a bundler, from loading it).
  const { PageTimingReport: schema } = await import('@poii/contracts');
  const parsed = schema.safeParse(body);
  if (!parsed.success || !pageRoutes.has(parsed.data.route)) return refusal(400, 'validation_failed', 'The report did not match the contract.');
  const { route, device, lcpMs, inpMs, cls } = parsed.data;
  return { route, device, ...(lcpMs !== undefined ? { lcpMs } : {}), ...(inpMs !== undefined ? { inpMs } : {}), ...(cls !== undefined ? { cls } : {}) };
}
