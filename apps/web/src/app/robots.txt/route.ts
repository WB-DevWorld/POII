import { publicPageIndexed, robotsText } from '@/lib/public-page';

// Read per request: the setting and POII's address belong to the running server, not to the build.
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return new Response(robotsText(publicPageIndexed()), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}
