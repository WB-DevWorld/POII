'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatTime } from '@/lib/format';
import { CHANGED_MESSAGE, clearDevice, keptOnDevice, type DeviceStore } from '@/lib/offline-device';
import { itemFromKey, itemHref, MAX_ITEMS, whatWords } from '@/lib/offline-store';
import s from './offline.module.css';

// What this device keeps for reading offline (ADR-0015 §10), on the offline page. The page itself is kept on the
// device and names no one, so the list is read from the device after the page loads, never sent by the server. It
// works offline: the stored page runs its scripts from the stored build files. "Remove everything" works offline too.

export function OfflineList() {
  const [store, setStore] = useState<DeviceStore | null>(null);
  const [removed, setRemoved] = useState(false);
  const look = useCallback(() => void keptOnDevice().then(setStore, () => setStore({ supported: false, items: [], note: null })), []);

  useEffect(() => {
    look();
    const onMessage = (event: MessageEvent) => {
      if ((event.data as { type?: unknown } | null)?.type === CHANGED_MESSAGE) look();
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage);
  }, [look]);

  if (!store) return null;
  const remove = async () => {
    await clearDevice().catch(() => undefined);
    setRemoved(true);
    look();
  };
  return (
    <section className={`card ${s.list}`} aria-labelledby="kept-title" data-testid="offline-list">
      <h2 id="kept-title">Kept on this device for reading offline</h2>
      {!store.supported ? (
        <p className="hint">This browser keeps nothing for reading offline.</p>
      ) : (
        <>
          {store.note ? (
            <p className="notice warn" role="status" data-testid="offline-list-note">
              {store.note.removed === 1 ? 'One item' : `${store.note.removed} items`} kept by an earlier version of POII {store.note.removed === 1 ? 'was' : 'were'} removed on{' '}
              {formatTime(new Date(store.note.at).toISOString())}. Open {store.note.removed === 1 ? 'it' : 'them'} again while connected to keep {store.note.removed === 1 ? 'it' : 'them'} here.
            </p>
          ) : null}
          {removed ? (
            <p className="notice ok" role="status" data-testid="offline-list-removed">Everything kept on this device was removed.</p>
          ) : null}
          {store.items.length === 0 ? (
            <p className="hint" data-testid="offline-list-empty">
              Nothing is kept on this device yet. Sources and records you read while signed in are kept here, the latest {MAX_ITEMS}; material never sent to AI is
              never kept.
            </p>
          ) : (
            <ul className={s.items} data-testid="offline-list-items">
              {store.items.map(meta => {
                const item = itemFromKey(meta.item)!;
                return (
                  <li key={meta.item} data-testid="offline-list-item" data-item={meta.item}>
                    <a href={itemHref(item)}>{meta.title}</a>
                    <span className="hint">
                      {whatWords(meta.what)} · kept {formatTime(new Date(meta.storedAt).toISOString())}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="hint">
            They stay until you sign out, or until newer ones take their place. iPhone and iPad may remove them sooner, without asking.
          </p>
          {store.items.length ? (
            <button type="button" className="button secondary" onClick={() => void remove()} data-testid="offline-clear">
              Remove everything kept on this device
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}
