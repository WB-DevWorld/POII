// Error counts from the web app (ADR-0015 Targets, "Errors": under 0.5% of requests fail on POII's side). What the web
// app may tell the API about a failure, and nothing else: which side saw it, a coarse kind, and the route template of
// the page or route handler (`/sources/[id]/read`, `/api/uploads/[id]`), never its address. The API (POST
// /v1/web-errors) only adds one to a counter for GET /metrics. Nothing is stored, nothing names the person, and no
// message, stack, query, title or text of any kind is ever part of a report.
//
// - `server`: the web app's own server failed: a page render (`page`), a server action (`action`), a route handler
//   (`route`) or the request proxy (`proxy`) threw. Sent by the web server itself (apps/web/src/instrumentation.ts).
// - `browser`: a signed-in person's browser saw a failure the server did not: an uncaught error (`error`), an unhandled
//   promise rejection (`rejection`), the error page for an error raised in the browser (`page`), or the error page
//   right after a form was sent (`form`), for example a form loaded before an update whose action no longer exists.
//   Sent by the page's script through the web app's POST /api/web-errors, which sets `side` itself.
import { z } from 'zod';

/** The most bytes a report may take as JSON. A real one is under 80. */
export const WEB_ERROR_MAX_BYTES = 256;

/**
 * A route template as Next names its folders: `/`, `/sources/[id]/read`, `/labels/topics.ttl`. Fixed words are
 * lower-case letters joined by a hyphen or a dot, so an id (it has digits) or a free text cannot pass for one; at most
 * 8 segments. `other` stands for a route the web app does not know.
 */
export const WEB_ROUTE_TEMPLATE = /^\/(?:(?:[a-z]{1,32}(?:[-.][a-z]{1,32}){0,3}|\[[a-zA-Z]{1,32}\])(?:\/(?:[a-z]{1,32}(?:[-.][a-z]{1,32}){0,3}|\[[a-zA-Z]{1,32}\])){0,7})?$/;
export const WEB_ERROR_OTHER_ROUTE = 'other';

export const WebServerErrorKind = z.enum(['page', 'action', 'route', 'proxy']);
export type WebServerErrorKind = z.infer<typeof WebServerErrorKind>;
export const WebBrowserErrorKind = z.enum(['error', 'rejection', 'page', 'form']);
export type WebBrowserErrorKind = z.infer<typeof WebBrowserErrorKind>;

const WebRoute = z.union([z.string().max(200).regex(WEB_ROUTE_TEMPLATE), z.literal(WEB_ERROR_OTHER_ROUTE)]);

/** One failure: the side that saw it, its kind and the route template. Strict: anything more is refused. */
export const WebErrorReport = z.discriminatedUnion('side', [
  z.object({ side: z.literal('server'), kind: WebServerErrorKind, route: WebRoute }).strict(),
  z.object({ side: z.literal('browser'), kind: WebBrowserErrorKind, route: WebRoute }).strict(),
]);
export type WebErrorReport = z.infer<typeof WebErrorReport>;
