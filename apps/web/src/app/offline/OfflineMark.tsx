'use client';

import { useEffect, useState } from 'react';
import { CHANGED_MESSAGE, isKept } from '@/lib/offline-device';
import type { NotKept } from '@/lib/offline-store';
import s from './offline.module.css';

// The small mark on a source's reading view and a record's page (ADR-0015 §10): "Kept on this device" once the
// service worker keeps a copy (it says so when it does), or why the item is never kept. What the device keeps is only
// known in the browser, so the first part is drawn after the page loads; without JavaScript nothing is kept anyway.

export function OfflineMark({ item, notKept }: { item: string; notKept: NotKept | null }) {
  const [kept, setKept] = useState(false);
  useEffect(() => {
    if (notKept) return;
    let live = true;
    const look = () => void isKept(item).then(found => live && setKept(found), () => undefined);
    look();
    const onMessage = (event: MessageEvent) => {
      if ((event.data as { type?: unknown } | null)?.type === CHANGED_MESSAGE) look();
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => {
      live = false;
      navigator.serviceWorker?.removeEventListener('message', onMessage);
    };
  }, [item, notKept]);

  if (notKept === 'never_send') {
    return (
      <p className={`hint ${s.mark}`} data-testid="offline-mark" data-state="never-send">
        Not kept for reading offline: never sent to AI.
      </p>
    );
  }
  if (notKept === 'too_long') {
    return (
      <p className={`hint ${s.mark}`} data-testid="offline-mark" data-state="too-long">
        Too long to keep for reading offline.
      </p>
    );
  }
  if (!kept) return null;
  return (
    <p className={`hint ${s.mark}`} data-testid="offline-mark" data-state="kept">
      Kept on this device for reading offline · <a href="/offline">Everything kept here</a>
    </p>
  );
}
