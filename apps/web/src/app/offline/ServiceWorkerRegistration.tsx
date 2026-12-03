'use client';

// Registers the service worker (public/sw.js; ADR-0015 §10) from the root layout, in production builds only. It
// runs after the page has hydrated, so without JavaScript nothing happens, and a browser without service workers (or
// one that refuses them, as some private windows do) simply goes on without one. Nothing here stores anything.
//
// Offline reading: on every page it tells the worker who is signed in (`person`, lib/offline-person.ts) and which
// page is shown (lib/service-worker.ts, pageMessage). The worker keeps a copy of a source or record the person reads,
// drops another person's copies, and checks what it keeps against POII when POII loads and after a deletion or a
// change. While the device is offline, it says so, and a form is not sent: changes need a connection.
//
// Typed drafts (app/offline/DraftForm.tsx) are the pages' own, never the worker's: this page asks POII whether the
// items they belong to are still there, and drops those that are not (lib/offline-drafts-device.ts checkDrafts).
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { checkDrafts } from '@/lib/offline-drafts-device';
import { pageMessage, registersWorker, serviceWorkerUrl } from '@/lib/service-worker';
import s from './offline.module.css';

export function ServiceWorkerRegistration({ gitSha, person }: { gitSha?: string; person?: string }) {
  const pathname = usePathname();
  const notice = useSearchParams().get('notice');
  const loaded = useRef(false);
  const [offline, setOffline] = useState(false);
  const [refused, setRefused] = useState(false);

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

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    const message = pageMessage(person, pathname, notice, !loaded.current);
    loaded.current = true;
    if (!message) return;
    void navigator.serviceWorker.ready.then(registration => registration.active?.postMessage(message), () => undefined);
  }, [person, pathname, notice]);

  // Drafts of deleted items go: at once after a deletion here, otherwise at most once a minute while POII is open.
  useEffect(() => {
    if (!person || !registersWorker(pathname)) return;
    void checkDrafts(person, notice === 'deleted').catch(() => undefined);
  }, [person, pathname, notice]);

  // Offline: say so, and send no form. A form sent now would fail somewhere less clear (or, without the worker, on the
  // browser's own error page); reading what the device keeps still works.
  useEffect(() => {
    const update = () => {
      setOffline(!navigator.onLine);
      if (navigator.onLine) setRefused(false);
    };
    const submit = (event: Event) => {
      if (navigator.onLine) return;
      event.preventDefault();
      event.stopPropagation();
      setRefused(true);
    };
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    window.addEventListener('submit', submit, true);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      window.removeEventListener('submit', submit, true);
    };
  }, []);

  if (!offline) return null;
  return (
    <p className={s.banner} role="status" data-testid="offline-banner">
      {refused ? 'Not sent: changes need a connection to POII. ' : 'This device is offline. Changes need a connection to POII. '}
      <a href="/offline">What is kept on this device</a>
    </p>
  );
}
