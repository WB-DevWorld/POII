// POST /api/page-timing (ADR-0015 Targets, page speed): one page view's timing from a signed-in person's browser
// (lib/page-timing.ts), checked (lib/page-timing-intake.ts) and passed on to the API's POST /v1/page-timing with the
// person's session; the API answers 401 without one and keeps nothing but histogram counts. The proxy (src/proxy.ts)
// has already refused it if it came from another site. The browser does not wait for the answer.
import { ApiError, ApiTimeoutError, apiJson } from '@/lib/api';
import { checkedReport, refusal } from '@/lib/page-timing-intake';

export async function POST(request: Request) {
  const report = await checkedReport(request);
  if (report instanceof Response) return report;
  try {
    await apiJson('/v1/page-timing', { method: 'POST', body: report });
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    if (error instanceof ApiError) return refusal(error.status, error.code, error.detail, error.requestId);
    return refusal(502, 'api_unreachable', 'POII could not be reached.', error instanceof ApiTimeoutError ? error.requestId : undefined);
  }
}
