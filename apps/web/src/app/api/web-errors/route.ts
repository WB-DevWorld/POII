// POST /api/web-errors (ADR-0015 Targets, errors): one failure a signed-in person's browser saw
// (lib/error-tracking-counts-browser.ts), checked (lib/error-tracking-counts-intake.ts) and passed on to the API's
// POST /v1/web-errors with the person's session; the API answers 401 without one and keeps nothing but a counter. The
// proxy (src/proxy.ts) has already refused it if it came from another site. The browser does not wait for the answer.
import { ApiError, ApiTimeoutError, apiJson } from '@/lib/api';
import { checkedBrowserCount } from '@/lib/error-tracking-counts-intake';
import { refusal } from '@/lib/page-timing-intake';

export async function POST(request: Request) {
  const count = await checkedBrowserCount(request);
  if (count instanceof Response) return count;
  try {
    await apiJson('/v1/web-errors', { method: 'POST', body: count });
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    if (error instanceof ApiError) return refusal(error.status, error.code, error.detail, error.requestId);
    return refusal(502, 'api_unreachable', 'POII could not be reached.', error instanceof ApiTimeoutError ? error.requestId : undefined);
  }
}
