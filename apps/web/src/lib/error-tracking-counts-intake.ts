// The web app's check of an error count from a browser (app/api/web-errors/route.ts; ADR-0015 Targets, errors), on
// the server only. A count is read up to MAX_COUNT_BYTES and must be exactly `{ kind, route }`: a kind the browser may
// count (lib/error-tracking-counts-browser.ts) and the route template of one of this app's pages with the menu
// (PAGE_ROUTES). Only those two checked values go on to the API, with `side: 'browser'` set here: a browser can never
// count a server error, and never the bytes as they came.
import { BROWSER_ERROR_KINDS, type BrowserErrorKind } from './error-tracking-counts-browser';
import { PAGE_ROUTES, type PageRoute } from './page-timing';
import { readLimited, refusal } from './page-timing-intake';

/** The same as WEB_ERROR_MAX_BYTES in @poii/contracts (a unit test keeps them equal). A real count is under 60. */
export const MAX_COUNT_BYTES = 256;

const kinds = new Set<string>(BROWSER_ERROR_KINDS);
const pageRoutes = new Set<string>(PAGE_ROUTES);

export type CheckedBrowserCount = { side: 'browser'; kind: BrowserErrorKind; route: PageRoute };

/** The count as the API may receive it, or the refusal to answer with. */
export async function checkedBrowserCount(request: Request): Promise<CheckedBrowserCount | Response> {
  if (!/^application\/json(\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
    return refusal(415, 'unsupported_media_type', 'An error count is sent as JSON.');
  }
  const text = await readLimited(request, MAX_COUNT_BYTES);
  if (text === null) return refusal(413, 'payload_too_large', `An error count is at most ${MAX_COUNT_BYTES} bytes.`);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return refusal(400, 'invalid_json', 'The count is not JSON.');
  }
  const { kind, route, ...rest } = (body !== null && typeof body === 'object' && !Array.isArray(body) ? body : { extra: true }) as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || typeof kind !== 'string' || !kinds.has(kind) || typeof route !== 'string' || !pageRoutes.has(route)) {
    return refusal(400, 'validation_failed', 'The count did not match the contract.');
  }
  return { side: 'browser', kind: kind as BrowserErrorKind, route: route as PageRoute };
}
