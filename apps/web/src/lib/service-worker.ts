'use client';

// Registers the service worker (public/sw.js; ADR-0015 §10) from the root layout, in production builds only. It
// runs after the page has hydrated, so without JavaScript nothing happens, and a browser without service workers (or
// one that refuses them, as some private windows do) simply goes on without one. Nothing here stores anything.
import { useEffect } from 'react';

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
 * member, so POII leaves nothing on their device. A worker already there (the owner opening their own link) stays.
 */
export function registersWorker(pathname: string): boolean {
  return !/^\/s(?:\/|$)/.test(pathname);
}

export function ServiceWorkerRegistration({ gitSha }: { gitSha?: string }) {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    if (process.env.NODE_ENV !== 'production') {
      // next dev: a worker left by a production build on the same address would keep serving its stored files here.
      void navigator.serviceWorker.getRegistrations().then(all => all.forEach(registration => void registration.unregister()), () => undefined);
      return;
    }
    if (!registersWorker(window.location.pathname)) return;
    navigator.serviceWorker.register(serviceWorkerUrl(gitSha), { scope: '/', updateViaCache: 'none' }).catch(() => undefined);
  }, [gitSha]);
  return null;
}
