// Typed drafts (ADR-0015 §10: "No offline changes yet; typed drafts stay on the device until they can be sent").
// When what a person typed into one of the forms of DRAFT_FORMS cannot be sent (the device is offline, or POII cannot be
// reached), the browser keeps it, and the same form shows it again with a plain note that it is kept on this device
// and not sent yet. The person sends it themselves: nothing is ever sent on its own, and there is no background sync
// to rely on anyway (iPhone and iPad have none, and may clear what a site stored).
//
// This module: the store's rules and constants, shared by the browser side (lib/offline-drafts-device.ts, which every
// page loads for the check; app/offline/DraftForm.tsx) and the unit tests (test/offline-drafts.test.ts). Which forms
// keep drafts, and what the forms say: lib/offline-drafts-forms.ts. Kept small, and free of lib/offline-store.ts,
// because every page carries it. The rules:
// - Only the forms in DRAFT_FORMS (lib/offline-drafts-forms.ts), and only their free-text fields. Never a password,
//   token, hidden or file field, and no form of sign-in, account, invitations, tokens, settings, the connector or
//   sharing (the test checks where DraftForm is used).
// - One person's drafts at a time (the person key of lib/offline-person.ts): another person's go before anything is
//   read or kept.
// - Never-send stays off the device, as for offline reading: nothing typed into a form about a never-send item (or a
//   new source marked "Never send to AI") is kept.
// - Bounded: MAX_DRAFTS, MAX_DRAFT_BYTES each, MAX_DRAFTS_BYTES in all, MAX_DRAFT_AGE_DAYS; the newest stay.
// - A draft whose item was deleted, or became never-send, goes (the check of app/offline/check, asked by the page).
// - Draft text is data: it is never put in a URL, a log, an error or an error report, and the service worker and the
//   offline copies never see it (the worker never opens IndexedDB; the copies are made by the server).
// - In IndexedDB, in a database whose name starts with "poii", so every sign-out clears it (lib/offline-sign-out.ts,
//   lib/offline-device.ts clearDevice).

/** The IndexedDB database of drafts. Starts with "poii": the sign-in page deletes every such database. */
export const DRAFTS_DB = 'poii-drafts';
/** Raise when drafts are stored differently: opening drops the older store. */
export const DRAFTS_DB_VERSION = 1;
export const DRAFTS_STORE = 'drafts';
/** The format of one stored draft; a draft in another format is dropped. */
export const DRAFT_VERSION = 1;
/** Default, owner to confirm: at most this many drafts on a device, the newest kept. */
export const MAX_DRAFTS = 20;
/** Default, owner to confirm: a draft larger than this (its text as UTF-8) is not kept. */
export const MAX_DRAFT_BYTES = 1_000_000;
/** Default, owner to confirm: the drafts together stay under this; the oldest go first. */
export const MAX_DRAFTS_BYTES = 5_000_000;
/** Default, owner to confirm: a draft older than this goes, even if nothing else pushed it out. */
export const MAX_DRAFT_AGE_DAYS = 30;
/** The page asks POII whether the drafts' items are still there at most this often (and at once after a deletion). */
export const DRAFTS_CHECK_EVERY_MS = 60_000;

/** The person key (lib/offline-person.ts) and an item ("source:<id>", "record:<id>"), as lib/offline-store.ts has them
 * (PERSON, itemFromKey); test/offline-drafts.test.ts checks that both agree. */
export const DRAFT_PERSON = /^[0-9a-f]{32}$/;
const DRAFT_ITEM = /^(source|record):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isDraftItem = (item: string): boolean => DRAFT_ITEM.test(item);

/** Why a draft is kept: it was not sent, or POII did not confirm it was saved (an error page came instead). */
export type DraftReason = 'not_sent' | 'unconfirmed';

/** One kept draft, as stored. `item` names the source or record the form belongs to ("record:<id>"), if any. */
export type StoredDraft = {
  v: typeof DRAFT_VERSION;
  key: string;
  person: string;
  item: string | null;
  fields: Record<string, string>;
  savedAt: number;
  bytes: number;
  reason: DraftReason;
};

/** UTF-8 size of a draft's text. */
export function draftBytes(fields: Record<string, string>): number {
  return new TextEncoder().encode(JSON.stringify(fields)).length;
}

function wellFormed(value: unknown): value is StoredDraft {
  const d = value as Partial<StoredDraft> | null;
  if (!d || typeof d !== 'object' || d.v !== DRAFT_VERSION) return false;
  if (typeof d.key !== 'string' || typeof d.person !== 'string' || typeof d.savedAt !== 'number' || typeof d.bytes !== 'number') return false;
  if (d.reason !== 'not_sent' && d.reason !== 'unconfirmed') return false;
  if (d.item !== null && (typeof d.item !== 'string' || !isDraftItem(d.item))) return false;
  if (!d.fields || typeof d.fields !== 'object' || Object.values(d.fields).some(v => typeof v !== 'string')) return false;
  return true;
}

/**
 * What a device may keep of everything stored, for `person` at `now`: anything malformed, another person's, older than
 * MAX_DRAFT_AGE_DAYS or larger than MAX_DRAFT_BYTES goes; of the rest the newest stay, at most MAX_DRAFTS and
 * MAX_DRAFTS_BYTES together. Returns what stays (newest first) and the keys that go.
 */
export function pruneDrafts(all: readonly unknown[], person: string, now: number): { keep: StoredDraft[]; drop: string[] } {
  const drop: string[] = [];
  const candidates: StoredDraft[] = [];
  for (const value of all) {
    if (!wellFormed(value)) {
      const key = (value as { key?: unknown } | null)?.key;
      if (typeof key === 'string') drop.push(key);
      continue;
    }
    if (value.person !== person || now - value.savedAt > MAX_DRAFT_AGE_DAYS * 86_400_000 || value.bytes > MAX_DRAFT_BYTES) drop.push(value.key);
    else candidates.push(value);
  }
  candidates.sort((a, b) => b.savedAt - a.savedAt);
  const keep: StoredDraft[] = [];
  let bytes = 0;
  for (const draft of candidates) {
    if (keep.length >= MAX_DRAFTS || bytes + draft.bytes > MAX_DRAFTS_BYTES) {
      drop.push(draft.key);
      continue;
    }
    keep.push(draft);
    bytes += draft.bytes;
  }
  return { keep, drop };
}

/** A store change: what to put and what to delete, and what the caller learns. */
export type DraftPlan<T> = { put?: StoredDraft; remove: string[]; result: T };

/** Reading a form's draft: the bounds are kept first, then the draft, if it is still there. */
export function planRead(all: readonly unknown[], person: string, key: string, now: number): DraftPlan<StoredDraft | null> {
  const { keep, drop } = pruneDrafts(all, person, now);
  return { remove: drop, result: keep.find(d => d.key === key) ?? null };
}

/** Keeping a draft: it replaces the form's earlier one, and the bounds push out the oldest. False when it cannot stay. */
export function planSave(all: readonly unknown[], person: string, draft: StoredDraft, now: number): DraftPlan<boolean> {
  // An earlier draft of the same form goes either way: it no longer says what the form holds.
  if (draft.person !== person || draft.bytes > MAX_DRAFT_BYTES) return { remove: [draft.key], result: false };
  const others = all.filter(value => (value as { key?: unknown } | null)?.key !== draft.key);
  const { keep, drop } = pruneDrafts([...others, draft], person, now);
  const stays = keep.some(d => d.key === draft.key);
  return { put: stays ? draft : undefined, remove: stays ? drop.filter(key => key !== draft.key) : drop, result: stays };
}

/** Removing a form's draft (it was sent, or the person removed it). */
export function planRemove(all: readonly unknown[], person: string, key: string, now: number): DraftPlan<void> {
  const { drop } = pruneDrafts(all, person, now);
  return { remove: [...new Set([...drop, key])], result: undefined };
}

/** The items the person's drafts belong to, for the check (a draft without an item has nothing to check). */
export function planItems(all: readonly unknown[], person: string, now: number): DraftPlan<string[]> {
  const { keep, drop } = pruneDrafts(all, person, now);
  return { remove: drop, result: [...new Set(keep.flatMap(d => (d.item ? [d.item] : [])))].sort() };
}

/** Dropping the drafts of items that were deleted, or may no longer be on a device. */
export function planDropItems(all: readonly unknown[], person: string, items: readonly string[], now: number): DraftPlan<number> {
  const gone = new Set(items);
  const { keep, drop } = pruneDrafts(all, person, now);
  const also = keep.filter(d => d.item !== null && gone.has(d.item)).map(d => d.key);
  return { remove: [...drop, ...also], result: also.length };
}

/** Dropping every draft: they belonged to someone who is no longer signed in here. */
export function planDropAll(all: readonly unknown[]): DraftPlan<void> {
  const keys = all.map(value => (value as { key?: unknown } | null)?.key).filter((key): key is string => typeof key === 'string');
  return { remove: keys, result: undefined };
}

/** The items the check (app/offline/check) says are deleted or may no longer be on a device: their drafts go. */
export function goneItems(answer: unknown): string[] {
  const results = (answer as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return [];
  return results.flatMap(r => {
    const { item, status } = (r ?? {}) as { item?: unknown; status?: unknown };
    return typeof item === 'string' && (status === 'gone' || status === 'withheld') ? [item] : [];
  });
}
