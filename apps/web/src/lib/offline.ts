// The offline page (ADR-0015 §10): what the service worker (public/sw.js) shows when a page cannot be fetched. The
// worker keeps one copy of it on the device, so the page must name no one: it is shown without the menu, asks the API
// nothing and is fetched without a session. Kept free of React and Next so the request proxy can import it.
//
// The pages under /offline/ are the copies the worker keeps for offline reading (app/offline/source|record/[id]):
// each shows one item alone, in the same frame as the offline page, and needs a session like any other page.

/** Where the offline page lives. public/sw.js names the same path. */
export const OFFLINE_PATH = '/offline';

/**
 * Whether a request is for the offline page or one of the copies under it. `path` is the path and query the proxy
 * hands on (PATH_HEADER); the root layout asks, so the page frame leaves out everything that depends on who is signed
 * in (the menu, the AI status, the visit).
 */
export function isOfflinePage(path: string | null | undefined): boolean {
  if (!path) return false;
  const end = path.search(/[?#]/);
  const pathname = end === -1 ? path : path.slice(0, end);
  return pathname === OFFLINE_PATH || pathname.startsWith(`${OFFLINE_PATH}/`);
}
