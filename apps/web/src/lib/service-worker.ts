// The service worker's address, where it registers, and what a page tells it (ADR-0015 §10). The component that
// registers it and talks to it from every page is app/offline/ServiceWorkerRegistration.tsx; these helpers stay free
// of React and styles, so the unit tests can load them.

/** The worker's script, at the root so its scope can be the whole app. next.config.ts gives it its own headers. */
export const SERVICE_WORKER_SCRIPT = '/sw.js';

/**
 * The script URL for a release. Release images carry their 40-hex commit in GIT_SHA (apps/web/Dockerfile): naming the
 * first 12 in the URL makes each release a new worker, which stores that release's offline page and drops the last
 * release's files (sw.js names its cache after it). Local builds have no commit and keep one plain worker.
 */
export function serviceWorkerUrl(gitSha: string | undefined): string {
  return gitSha && /^[0-9a-f]{40}$/.test(gitSha) ? `${SERVICE_WORKER_SCRIPT}?release=${gitSha.slice(0, 12)}` : SERVICE_WORKER_SCRIPT;
}

/**
 * Whether a page registers the worker. A share link's page (/s/…, ADR-0016) does not: its reader is a guest, not a
 * member, so POII leaves nothing on their device. A worker already there (the owner opening their own link) stays. The
 * public page (/about, lib/public-page.ts) does not either, for the same reason.
 */
export function registersWorker(pathname: string): boolean {
  return pathname !== '/about' && !/^\/s(?:\/|$)/.test(pathname);
}

/** Notices after which the worker checks what it keeps at once: something was deleted, or a source changed. */
const CHECK_NOTICES = new Set(['deleted', 'updated']);

/**
 * What a page tells the worker (sw.js, "poii-page"), or null when it tells nothing: nobody known is signed in, or a
 * share link's page. `check`: compare what is kept with POII now, on the first page a browser loads and after a
 * deletion or a change; between those the worker checks at most once a minute.
 */
export function pageMessage(person: string | undefined, pathname: string, notice: string | null, firstLoad: boolean) {
  if (!person || !registersWorker(pathname)) return null;
  return { type: 'poii-page', person, path: pathname, check: firstLoad || CHECK_NOTICES.has(notice ?? '') } as const;
}
