// The reading store as a page sees it (ADR-0015 §10, offline reading): what is kept on this device, whether one item
// is, and removing all of it. Browser only. The service worker (public/sw.js) is the only one that writes the store;
// pages read it, and remove it at sign-out or when the person asks.
import { DRAFTS_DB } from './offline-drafts';
import { copyPath, decodeKept, itemFromKey, OFFLINE_HEADER, READING_CACHE, STATE_KEY, type KeptMeta } from './offline-store';

/** "Some items kept by an earlier version of POII were removed" (the worker notes it when it drops an older store). */
export type DeviceNote = { at: number; removed: number };
export type DeviceStore = { supported: boolean; items: KeptMeta[]; note: DeviceNote | null };

/** What the worker posts to the pages when the store changed, so lists and marks look again. */
export const CHANGED_MESSAGE = 'poii-offline-changed';

const hasCaches = () => typeof caches !== 'undefined';

function noteOf(state: unknown): DeviceNote | null {
  const removed = (state as { removed?: { at?: unknown; count?: unknown } } | null)?.removed;
  return removed && typeof removed.at === 'number' && typeof removed.count === 'number' && removed.count > 0 ? { at: removed.at, removed: removed.count } : null;
}

/** Everything kept, newest first. Never creates the store: `caches.open` would. */
export async function keptOnDevice(): Promise<DeviceStore> {
  if (!hasCaches()) return { supported: false, items: [], note: null };
  if (!(await caches.has(READING_CACHE))) return { supported: true, items: [], note: null };
  const cache = await caches.open(READING_CACHE);
  const items: KeptMeta[] = [];
  let note: DeviceNote | null = null;
  for (const request of await cache.keys()) {
    const response = await cache.match(request);
    if (!response) continue;
    if (new URL(request.url).pathname === STATE_KEY) {
      note = noteOf(await response.json().catch(() => null));
      continue;
    }
    const meta = decodeKept(response.headers.get(OFFLINE_HEADER));
    if (meta) items.push(meta);
  }
  items.sort((a, b) => b.storedAt - a.storedAt);
  return { supported: true, items, note };
}

/** Whether this device keeps a copy of the item ("source:<id>" or "record:<id>"). */
export async function isKept(key: string): Promise<boolean> {
  const item = itemFromKey(key);
  if (!item || !hasCaches()) return false;
  const response = await caches.match(copyPath(item), { cacheName: READING_CACHE });
  return !!decodeKept(response?.headers.get(OFFLINE_HEADER));
}

/**
 * Removes everything offline reading keeps on this device: it tells the worker first, so that a copy it is making
 * is thrown away, then deletes the stores itself, in case no worker is running; and every IndexedDB database POII
 * made: the typed drafts (lib/offline-drafts.ts), by name too, for browsers that cannot list databases (Firefox
 * before 126). The shell (the offline page, build files, icons) names no one and stays.
 */
export async function clearDevice(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    registration?.active?.postMessage({ type: 'poii-clear' });
  } catch {
    // No worker, or the browser refuses: the stores are deleted below all the same.
  }
  if (hasCaches()) {
    for (const name of await caches.keys()) if (name.startsWith('poii-reading')) await caches.delete(name);
  }
  if (typeof indexedDB !== 'undefined') {
    indexedDB.deleteDatabase(DRAFTS_DB);
    if (typeof indexedDB.databases === 'function') {
      for (const db of await indexedDB.databases()) if (db.name?.startsWith('poii')) indexedDB.deleteDatabase(db.name);
    }
  }
}
