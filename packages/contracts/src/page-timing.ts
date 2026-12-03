// Real-user page timing (ADR-0015 Targets, "Page speed"): what a signed-in person's browser may send about how fast
// a page was, and nothing else. The browser measures Largest Contentful Paint, Interaction to Next Paint and
// Cumulative Layout Shift (apps/web/src/lib/page-timing.ts) and sends them, once per page view, through the web app
// (POST /api/page-timing) to the API (POST /v1/page-timing), which only adds them to histograms for /metrics. Nothing is
// stored, nothing names the person, and the page is named by its route template (`/sources/[id]/read`), never by its
// address: no id, no query, no title, no text.
import { z } from 'zod';

/** The most bytes a report may take as JSON. A real one is under 120. */
export const PAGE_TIMING_MAX_BYTES = 1024;

/**
 * A page's route template as Next names its folders: `/`, `/sources/[id]/read`. Fixed words are lower-case letters
 * joined by hyphens, so an id (it has digits) or a free text cannot pass for one; at most 8 segments. The web app sends
 * only the templates of its own pages (PAGE_ROUTES in apps/web/src/lib/page-timing.ts), and the API also caps how many
 * different ones it keeps.
 */
export const PAGE_ROUTE_TEMPLATE = /^\/(?:(?:[a-z]{1,32}(?:-[a-z]{1,32}){0,3}|\[[a-zA-Z]{1,32}\])(?:\/(?:[a-z]{1,32}(?:-[a-z]{1,32}){0,3}|\[[a-zA-Z]{1,32}\])){0,7})?$/;

/** Phone: a viewport narrower than 600 px (the bottom-bar layout). Desktop: 600 px and wider, tablets included. */
export const DeviceClass = z.enum(['phone', 'desktop']);
export type DeviceClass = z.infer<typeof DeviceClass>;

/** Upper bounds: a value above them is a measuring error, never a page. */
export const PAGE_TIMING_LIMITS = { lcpMs: 120_000, inpMs: 60_000, cls: 10 } as const;

/**
 * One page view. `lcpMs` only for a page loaded in full while it was in view; `inpMs` only when the person interacted;
 * `cls` when the page was in view. At least one of the three.
 */
export const PageTimingReport = z.object({
  route: z.string().max(200).regex(PAGE_ROUTE_TEMPLATE),
  device: DeviceClass,
  lcpMs: z.number().int().min(0).max(PAGE_TIMING_LIMITS.lcpMs).optional(),
  inpMs: z.number().int().min(0).max(PAGE_TIMING_LIMITS.inpMs).optional(),
  cls: z.number().min(0).max(PAGE_TIMING_LIMITS.cls).optional(),
}).strict().refine(r => r.lcpMs !== undefined || r.inpMs !== undefined || r.cls !== undefined, 'A report needs at least one value');
export type PageTimingReport = z.infer<typeof PageTimingReport>;
