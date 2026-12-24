// Typed drafts (ADR-0015 §10; the store's rules: lib/offline-drafts.ts): which forms keep them and which of their
// fields, how a page describes one (draftSpec, on the server), what a failed send means, and what the form says. Used
// by the pages and app/offline/DraftForm.tsx only, so a page without such a form carries none of it.
import { DRAFT_PERSON, DRAFT_VERSION, draftBytes, isDraftItem, type DraftReason, type StoredDraft } from './offline-drafts';

/**
 * The forms whose typed text is kept, and the fields kept of each (owner to confirm). Every field is a free-text
 * input or textarea a person writes in; choices, dates, positions and hidden fields are not kept, so a restored form
 * shows them as the page gives them.
 */
export const DRAFT_FORMS = {
  /** A record's Edit form (records/[id]): its title, its text and the change note. */
  'record-edit': ['title', 'body', 'note'],
  /** Confirm, with an optional note (records/[id], and a mark's card in the reading view). */
  'record-confirm': ['note'],
  /** Confirm as replacing an earlier decision: why it replaces it (a mark's card in the reading view). */
  'record-replace': ['note'],
  /** Reject, with the reason (records/[id], and a mark's card in the reading view). */
  'record-reject': ['reason'],
  /** Change stage, with an optional note (records/[id]). */
  'record-stage': ['note'],
  /** A replacement record (records/[id]/supersede): its title and text. */
  'record-supersede': ['title', 'body'],
  /** New record from the selected text (sources/[id]): its title and text. */
  'source-record': ['title', 'body'],
  /** Mark this passage (the reading view): the short title. */
  'source-mark': ['title'],
  /** Add a revision (sources/[id]): the new text and the note. */
  'source-revision': ['content', 'note'],
  /** Add a source (sources/new): its title and text. */
  'source-new': ['title', 'content'],
  /**
   * Ask POII (ADR-0020 §9): the question, on /ask (about the whole workspace, or one source) and in a chat's message box.
   * Kept on the device and restored, never sent by itself; nothing is kept for a chat or a source never sent to AI.
   */
  'ask-message': ['message'],
} as const satisfies Record<string, readonly string[]>;

export type DraftFormName = keyof typeof DRAFT_FORMS;

/**
 * What a page says about one form with drafts. `at`: what tells this form apart from others of its kind (the record,
 * the source, a passage); `item`: the source or record whose deletion drops the draft; `neverSend`: what is typed here
 * is about never-send material, so it is not kept; `neverSendField`: a checkbox that, ticked, means the same (a new
 * source's "Never send to AI"). `person` undefined: nobody known is signed in, and nothing is kept.
 */
export type DraftSpec = {
  person: string | undefined;
  form: DraftFormName;
  at: string[];
  item: string | null;
  neverSend: boolean;
  neverSendField?: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SPAN = /^\d{1,9}-\d{1,9}$/;

/** The page's description of a form with drafts (server side), or undefined when it keeps none. */
export function draftSpec(
  person: string | undefined,
  form: DraftFormName,
  at: string[],
  item: string | null,
  neverSend: boolean,
  neverSendField?: string,
): DraftSpec | undefined {
  return person ? { person, form, at, item, neverSend, ...(neverSendField ? { neverSendField } : {}) } : undefined;
}

/** The store key of a form's draft, "record-edit:<id>", or null when the description is not well formed. */
export function draftKey(spec: Pick<DraftSpec, 'form' | 'at'>): string | null {
  if (!Object.hasOwn(DRAFT_FORMS, spec.form)) return null;
  if (spec.at.length > 3 || spec.at.some(part => !UUID.test(part) && !SPAN.test(part))) return null;
  return [spec.form, ...spec.at].join(':');
}

/** Whether a description can keep drafts at all: someone known, a known form, a valid item. */
export function usableSpec(spec: DraftSpec | undefined): spec is DraftSpec & { person: string } {
  if (!spec || typeof spec.person !== 'string' || !DRAFT_PERSON.test(spec.person) || !draftKey(spec)) return false;
  return spec.item === null || isDraftItem(spec.item);
}

/** The fields kept for a form. */
export const draftFields = (form: DraftFormName): readonly string[] => DRAFT_FORMS[form];

/**
 * Whether a form element may be kept: a textarea, or an input of type text. Never a password, hidden, file, URL,
 * e-mail or any other input, and never one the browser fills with a credential or a one-time code.
 */
export function draftFieldAllowed(element: { tagName: string; type?: string; autocomplete?: string }): boolean {
  const autocomplete = (element.autocomplete ?? '').toLowerCase();
  if (/password|one-time-code|cc-/.test(autocomplete)) return false;
  const tag = element.tagName.toUpperCase();
  return tag === 'TEXTAREA' || (tag === 'INPUT' && (element.type ?? 'text').toLowerCase() === 'text');
}

/**
 * What is worth keeping of a form's values: null when nothing was typed (every field empty, or as the page gave it),
 * otherwise every kept field, so the form can be shown again exactly.
 */
export function typedValues(values: Record<string, string>, baseline: Record<string, string> | null): Record<string, string> | null {
  const names = Object.keys(values);
  if (names.every(name => values[name]!.trim() === '')) return null;
  if (baseline && names.every(name => values[name] === (baseline[name] ?? ''))) return null;
  return values;
}

/** A draft as it is stored. */
export function makeDraft(spec: DraftSpec & { person: string }, fields: Record<string, string>, reason: DraftReason, now: number): StoredDraft {
  return { v: DRAFT_VERSION, key: draftKey(spec)!, person: spec.person, item: spec.item, fields, savedAt: now, bytes: draftBytes(fields), reason };
}

// ----- what a failed send means -------------------------------------------------------------------------------------

/**
 * What happened to a send, from the error the form's action ended with (with JavaScript, a server action runs as a
 * fetch; Next rejects it with these):
 * - `sent`: the action answered with a redirect (every form with drafts redirects when it succeeds).
 * - `not_sent`: POII did not answer. A failed fetch rejects with a TypeError in every browser ("Failed to fetch", "Load
 *   failed", "NetworkError when attempting to fetch resource"), also when the request reached POII and only the answer
 *   was lost, so the form keeps the draft as unconfirmed and says so (quality audit EA-014).
 * - `stale`: POII was updated while the page was open, and refused the old form's action before running anything
 *   (lib/update-error.ts): not sent either, but the page must load again before it can send.
 * - `unknown`: anything else, a server error say: whether it was saved is not known.
 */
export type SendOutcome = 'sent' | 'not_sent' | 'stale' | 'unknown';

export function sendOutcome(error: unknown, isStale: (error: unknown) => boolean): SendOutcome {
  const digest = (error as { digest?: unknown } | null)?.digest;
  if (typeof digest === 'string' && digest.startsWith('NEXT_REDIRECT;')) return 'sent';
  if (isStale(error)) return 'stale';
  if (error instanceof TypeError || (error as { name?: unknown } | null)?.name === 'TypeError') return 'not_sent';
  return 'unknown';
}

// ----- what the form says -------------------------------------------------------------------------------------------

/** Why the note is shown: a send just failed (offline, or POII unreachable), or the form shows a draft kept earlier. */
export type DraftCause = 'offline' | 'unreachable' | 'earlier' | 'earlier_unconfirmed';
/** Whether the text is kept on the device, or why not. */
export type DraftKept = 'kept' | 'never_send' | 'too_long' | 'not_stored';
export type DraftNote = { cause: DraftCause; kept: DraftKept } | { cause: 'unreachable_nothing' } | { cause: 'removed' };

/** The plain words of a note. */
export function draftNoteText(note: DraftNote): string {
  if (note.cause === 'removed') return 'Removed from this device.';
  // POII did not answer: the request may never have reached it, or reached it and the answer was lost (quality audit
  // EA-014). Nothing here can tell which, so the note says neither "sent" nor "not sent".
  if (note.cause === 'unreachable_nothing') return 'Not confirmed: POII did not answer, so this may or may not have been saved. Check before you send it again.';
  const keepOpen = 'Keep this page open until you can send it.';
  const notKept: Record<Exclude<DraftKept, 'kept'>, string> = {
    never_send: `What you typed is not kept on this device, because it is never sent to AI. ${keepOpen}`,
    too_long: `What you typed is too long to keep on this device. ${keepOpen}`,
    not_stored: `This browser could not keep what you typed on this device. ${keepOpen}`,
  };
  switch (note.cause) {
    case 'offline':
      return `Not sent: this device is offline. ${note.kept === 'kept' ? 'What you typed is kept on this device until you send it.' : notKept[note.kept]}`;
    case 'unreachable':
      return `Not confirmed: POII did not answer, so this may or may not have been saved. ${note.kept === 'kept' ? 'What you typed is kept on this device: check before you send it again.' : notKept[note.kept]}`;
    case 'earlier':
      return note.kept === 'kept'
        ? 'Not sent yet: what you typed here earlier is kept on this device until you send it.'
        : `What you typed here earlier is shown again, but no longer kept on this device, because this is never sent to AI. ${keepOpen}`;
    case 'earlier_unconfirmed':
      return note.kept === 'kept'
        ? 'Kept on this device: POII did not confirm that what you typed here was saved. Check before you send it again.'
        : `What you typed here earlier is shown again, but no longer kept on this device, because this is never sent to AI. ${keepOpen}`;
  }
}
