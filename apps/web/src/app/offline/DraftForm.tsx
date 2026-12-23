'use client';

// A form whose typed text stays on the device until it can be sent (ADR-0015 §10; the rules: lib/offline-drafts.ts).
// It is an ActionForm, and without JavaScript it is exactly that: the native form posts to the server action, and
// nothing is kept. With JavaScript:
// - Sent while the device is offline: #186's guard (ServiceWorkerRegistration) stops the send, and what was typed is
//   kept on this device.
// - Sent, but POII did not answer (the fetch failed): the form stays as it is, says POII did not confirm it, and what
//   was typed is kept. The request may have reached POII with only the answer lost, so the note never says "not sent"
//   (quality audit EA-014). Before, the page showed an error and the text was lost.
// - POII was updated meanwhile, or answered with an error: the error page comes as before, and what was typed is kept
//   for the next time the form is shown ("POII did not confirm that it was saved").
// - Sent and saved (a redirect, or a success): the kept draft goes.
// A kept draft follows what is typed after it, and the form shows it again when it is next opened, with a note and a
// way to remove it. Nothing is ever sent on its own: the person sends it, as any form.
//
// Only the fields DRAFT_FORMS names are kept, and only if they are text inputs or textareas. Nothing is kept for an
// item that is never sent to AI. Draft text goes to IndexedDB and back into the form, nowhere else: never into a URL,
// a log or an error.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActionForm, type SendWatch } from '@/components/ActionForm';
import type { ActionState } from '@/lib/action-state';
import { MAX_DRAFT_BYTES, type DraftReason } from '@/lib/offline-drafts';
import {
  draftFieldAllowed, draftFields, draftKey, draftNoteText, makeDraft, sendOutcome, typedValues, usableSpec, type DraftCause, type DraftKept, type DraftNote,
  type DraftSpec,
} from '@/lib/offline-drafts-forms';
import { readDraft, removeDraft, saveDraft } from '@/lib/offline-drafts-device';
import { isStaleBuildError } from '@/lib/update-error';

type Props = {
  action: (state: ActionState, formData: FormData) => Promise<ActionState>;
  children: ReactNode;
  className?: string;
  'aria-label'?: string;
  testId?: string;
  /** What the page says about this form's drafts (lib/offline-drafts.ts draftSpec); undefined keeps none. */
  draft: DraftSpec | undefined;
};

type Field = HTMLInputElement | HTMLTextAreaElement;
type Values = Record<string, string>;

/** How long typing pauses before a kept draft is brought up to date. */
const FOLLOW_MS = 400;

/** The form's fields that may be kept, by name: those DRAFT_FORMS names, if they are text inputs or textareas. */
function fieldsOf(form: HTMLFormElement, names: readonly string[]): Map<string, Field> {
  const out = new Map<string, Field>();
  for (const name of names) {
    const element = form.elements.namedItem(name);
    if ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && draftFieldAllowed(element)) out.set(name, element);
  }
  return out;
}

const valuesOf = (fields: Map<string, Field>): Values => Object.fromEntries([...fields].map(([name, element]) => [name, element.value]));

/** The kept fields' values as they were sent. */
function valuesSent(data: FormData, fields: Map<string, Field>): Values {
  return Object.fromEntries([...fields.keys()].map(name => {
    const value = data.get(name);
    return [name, typeof value === 'string' ? value : ''];
  }));
}

/** Puts values back the way typing would, so a field React controls (a prefilled title) follows too. */
function put(fields: Map<string, Field>, values: Values) {
  for (const [name, element] of fields) {
    const value = values[name];
    if (typeof value !== 'string' || element.value === value) continue;
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

/** A form folded away (an Edit or Reject section) opens, so a draft shown in it is seen. */
function openAround(form: HTMLFormElement) {
  for (let element: HTMLElement | null = form; element; element = element.parentElement) {
    if (element instanceof HTMLDetailsElement) element.open = true;
  }
}

/** The note after a send that did not go: nothing to say when nothing was typed and the device says it is offline. */
function noteAfter(cause: Extract<DraftCause, 'offline' | 'unreachable'>, kept: DraftKept | 'nothing'): DraftNote | null {
  if (kept !== 'nothing') return { cause, kept };
  return cause === 'unreachable' ? { cause: 'unreachable_nothing' } : null;
}

export function DraftForm({ draft, children, ...form }: Props) {
  // The description as a string, so a new object from the server with the same content changes nothing.
  const described = usableSpec(draft) ? JSON.stringify(draft) : '';
  const spec = useMemo(() => (described ? (JSON.parse(described) as DraftSpec & { person: string }) : null), [described]);
  const key = spec ? draftKey(spec)! : '';
  const formRef = useRef<HTMLFormElement>(null);
  const fields = useRef<Map<string, Field>>(new Map());
  const baseline = useRef<Values | null>(null);
  /** A draft is kept, for this reason: it follows what is typed. */
  const following = useRef<DraftReason | null>(null);
  const restoring = useRef(false);
  const mounted = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [note, setNote] = useState<DraftNote | null>(null);

  /** One change to the store at a time, in order. */
  const serial = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(task, task);
    queue.current = next.catch(() => undefined);
    return next;
  }, []);

  /** Keeps what the form holds, if something was typed and it may be kept; says whether it is kept, or why not. */
  const keep = useCallback(
    (values: Values, reason: DraftReason) =>
      serial(async (): Promise<DraftKept | 'nothing'> => {
        if (!spec) return 'nothing';
        const typed = typedValues(values, baseline.current);
        const box = spec.neverSendField ? formRef.current?.elements.namedItem(spec.neverSendField) : null;
        const ticked = box instanceof HTMLInputElement && box.checked;
        const stored = typed && !spec.neverSend && !ticked ? makeDraft(spec, typed, reason, Date.now()) : null;
        if (!stored || stored.bytes > MAX_DRAFT_BYTES) {
          // Nothing to keep, or it may not be kept: an earlier draft of this form goes too.
          following.current = null;
          await removeDraft(spec.person, key).catch(() => undefined);
          return !typed ? 'nothing' : stored ? 'too_long' : 'never_send';
        }
        try {
          const stays = await saveDraft(spec.person, stored);
          following.current = stays ? reason : null;
          return stays ? 'kept' : 'not_stored';
        } catch {
          following.current = null; // the browser refused (a full quota, a private window)
          return 'not_stored';
        }
      }),
    [spec, key, serial],
  );

  /** It was sent: nothing stays. */
  const forget = useCallback(() => {
    clearTimeout(timer.current);
    following.current = null;
    if (mounted.current) setNote(null);
    if (spec) void serial(() => removeDraft(spec.person, key)).catch(() => undefined);
  }, [spec, key, serial]);

  useEffect(() => {
    const form = formRef.current;
    if (!spec || !form) return;
    mounted.current = true;
    fields.current = fieldsOf(form, draftFields(spec.form));
    baseline.current = valuesOf(fields.current);
    let live = true;

    // A draft kept earlier: shown again, unless it may no longer be kept (never-send since), then shown but dropped.
    void serial(() => readDraft(spec.person, key)).then(async stored => {
      if (!live || !stored) return;
      restoring.current = true;
      put(fields.current, stored.fields);
      restoring.current = false;
      openAround(form);
      const cause = stored.reason === 'unconfirmed' ? 'earlier_unconfirmed' : 'earlier';
      if (spec.neverSend) {
        await serial(() => removeDraft(spec.person, key)).catch(() => undefined);
        if (live) setNote({ cause, kept: 'never_send' });
        return;
      }
      following.current = stored.reason;
      setNote({ cause, kept: 'kept' });
    }, () => undefined);

    // Window, capture: #186's guard stops an offline send there, before it reaches the form.
    const onSubmit = (event: Event) => {
      if (event.target !== form) return;
      clearTimeout(timer.current);
      if (navigator.onLine) return; // it goes; `watch` hears how it ended
      void keep(valuesOf(fields.current), 'not_sent').then(kept => live && setNote(noteAfter('offline', kept)));
    };
    const follow = (event: Event) => {
      const reason = following.current;
      if (restoring.current || !reason) return;
      const target = event.target as Element | null;
      const isField = [...fields.current.values()].includes(target as Field);
      const isNeverSend = !!spec.neverSendField && target instanceof HTMLInputElement && target.name === spec.neverSendField;
      if (!isField && !isNeverSend) return;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void keep(valuesOf(fields.current), reason).then(kept => {
          if (!live || kept === 'kept') return;
          setNote(current => (kept === 'nothing' ? null : current && 'kept' in current ? { cause: current.cause, kept } : current));
        });
      }, isNeverSend ? 0 : FOLLOW_MS);
    };
    window.addEventListener('submit', onSubmit, true);
    form.addEventListener('input', follow);
    form.addEventListener('change', follow);
    return () => {
      live = false;
      mounted.current = false;
      clearTimeout(timer.current);
      window.removeEventListener('submit', onSubmit, true);
      form.removeEventListener('input', follow);
      form.removeEventListener('change', follow);
    };
  }, [spec, key, serial, keep]);

  const watch = useMemo<SendWatch | undefined>(
    () =>
      spec
        ? {
            answered: state => {
              if (state?.ok) forget();
            },
            failed: (error, data) => {
              const outcome = sendOutcome(error, isStaleBuildError);
              if (outcome === 'sent') {
                forget();
                return undefined;
              }
              const values = valuesSent(data, fields.current);
              if (outcome === 'not_sent') {
                void keep(values, 'unconfirmed').then(kept => mounted.current && setNote(noteAfter('unreachable', kept)));
                return null; // the form stays as it is, with the note
              }
              // POII was updated meanwhile, or answered with an error: its error page follows, and the draft waits.
              void keep(values, outcome === 'stale' ? 'not_sent' : 'unconfirmed');
              return undefined;
            },
          }
        : undefined,
    [spec, forget, keep],
  );

  const remove = () => {
    forget();
    setNote({ cause: 'removed' });
  };

  if (!spec) return <ActionForm {...form}>{children}</ActionForm>;
  return (
    <ActionForm {...form} formRef={formRef} watch={watch}>
      {note ? (
        <p className={`notice ${note.cause === 'removed' ? 'ok' : 'warn'}`} role="status" data-testid="draft-note" data-cause={note.cause} data-kept={'kept' in note ? note.kept : undefined}>
          {draftNoteText(note)}
          {'kept' in note && note.kept === 'kept' ? (
            <>
              {' '}
              <button type="button" className="secondary compact" onClick={remove} data-testid="draft-remove">
                Remove it from this device
              </button>
            </>
          ) : null}
        </p>
      ) : null}
      {children}
    </ActionForm>
  );
}
