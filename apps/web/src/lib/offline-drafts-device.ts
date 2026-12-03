// Typed drafts as the browser keeps them (ADR-0015 §10; the rules are in lib/offline-drafts.ts). Browser only, used by
// the pages (app/offline/DraftForm.tsx, app/offline/ServiceWorkerRegistration.tsx), never by the service worker.
//
// One IndexedDB database, DRAFTS_DB, with one store keyed by the form's key. Every change is one transaction that
// first applies the bounds and drops another person's drafts (lib/offline-drafts.ts plan*), so a device never holds
// more than they allow. A connection is opened per change and closed after it, so deleting the database at sign-out
// (lib/offline-device.ts clearDevice) is never held up by an open page.
//
// Nothing here logs, and no error it raises carries draft text: the browser's own errors name only what failed.
import {
  DRAFTS_CHECK_EVERY_MS, DRAFTS_DB, DRAFTS_DB_VERSION, DRAFTS_STORE, goneItems, planDropAll, planDropItems, planItems, planRead, planRemove,
  planSave, type DraftPlan, type StoredDraft,
} from './offline-drafts';

const supported = () => typeof indexedDB !== 'undefined';

/** Whether the database exists. Reading must not create it: a device keeps nothing until a draft is kept. */
async function exists(): Promise<boolean> {
  if (!supported()) return false;
  if (typeof indexedDB.databases !== 'function') return true; // Firefox before 126: open it, an empty one is harmless.
  return (await indexedDB.databases()).some(db => db.name === DRAFTS_DB);
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DRAFTS_DB, DRAFTS_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      // A new format: the older store goes (its drafts are in a shape this version does not read).
      if (db.objectStoreNames.contains(DRAFTS_STORE)) db.deleteObjectStore(DRAFTS_STORE);
      db.createObjectStore(DRAFTS_STORE, { keyPath: 'key' });
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close(); // deleted at sign-out, or a newer page needs it: step aside
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('The drafts store could not be opened'));
    request.onblocked = () => reject(new Error('The drafts store is in use'));
  });
}

/** One change: read everything, plan, then delete and put in the same transaction. */
async function change<T>(plan: (all: unknown[]) => DraftPlan<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(DRAFTS_STORE, 'readwrite');
      const store = tx.objectStore(DRAFTS_STORE);
      let result: T;
      const all = store.getAll();
      all.onsuccess = () => {
        const planned = plan(all.result as unknown[]);
        result = planned.result;
        for (const key of planned.remove) store.delete(key);
        if (planned.put) store.put(planned.put);
      };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? new Error('The drafts store could not be changed'));
      tx.onabort = () => reject(tx.error ?? new Error('The drafts store could not be changed'));
    });
  } finally {
    db.close();
  }
}

/** The person's draft for a form, or null. Never creates the database. */
export async function readDraft(person: string, key: string): Promise<StoredDraft | null> {
  if (!(await exists())) return null;
  return change(all => planRead(all, person, key, Date.now()));
}

/** Keeps a draft. False when it cannot stay (too large for the bounds); throws when the browser refuses (quota). */
export async function saveDraft(person: string, draft: StoredDraft): Promise<boolean> {
  if (!supported()) return false;
  return change(all => planSave(all, person, draft, Date.now()));
}

/** Removes a form's draft (sent, or removed by the person). Never creates the database. */
export async function removeDraft(person: string, key: string): Promise<void> {
  if (!(await exists())) return;
  await change(all => planRemove(all, person, key, Date.now()));
}

let lastCheck = 0;

/**
 * Drops the drafts of items that were deleted, or may no longer be on a device (never-send since), asking POII with
 * the check offline reading uses (app/offline/check). Only item ids are sent, never what was typed. At most once a
 * minute, unless `now` (a deletion was just made on this device). A 409 (someone else is signed in) drops every draft;
 * a 401 leaves them for the sign-in page, which clears everything.
 */
export async function checkDrafts(person: string, now: boolean): Promise<void> {
  if (!now && Date.now() - lastCheck < DRAFTS_CHECK_EVERY_MS) return;
  if (!(await exists())) return;
  lastCheck = Date.now();
  const items = await change(all => planItems(all, person, Date.now()));
  if (!items.length) return;
  const response = await fetch('/offline/check', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ person, items: items.map(item => ({ item, digest: '', records: [], sources: [] })) }),
  });
  if (response.status === 409) {
    await change(planDropAll); // the drafts were kept for someone who is no longer the one signed in
    return;
  }
  if (!response.ok) return;
  const gone = goneItems(await response.json().catch(() => null));
  if (gone.length) await change(all => planDropItems(all, person, gone, Date.now()));
}
