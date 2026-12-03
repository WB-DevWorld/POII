// The offline page (ADR-0015 §10): what the service worker (public/sw.js) shows when a page cannot be fetched. The
// worker keeps one copy of it on the device, so the page must name no one: it is shown without the menu, asks the API
// nothing and is fetched without a session. Kept free of React and Next so the request proxy can import it.

/** Where the offline page lives. public/sw.js names the same path. */
export const OFFLINE_PATH = '/offline';

/**
 * Whether a request is for the offline page. `path` is the path and query the proxy hands on (PATH_HEADER); the root
 * layout asks, so the page frame leaves out everything that depends on who is signed in.
 */
export function isOfflinePage(path: string | null | undefined): boolean {
  if (!path) return false;
  const end = path.search(/[?#]/);
  return (end === -1 ? path : path.slice(0, end)) === OFFLINE_PATH;
}
