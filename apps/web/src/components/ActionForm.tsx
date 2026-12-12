'use client';

import { createContext, startTransition, useActionState, useContext, useEffect, useId, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import { useFormStatus } from 'react-dom';
import type { ActionState } from '@/lib/action-state';
import { ProblemNotice } from './ProblemNotice';

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * How a send made with JavaScript ended, for app/offline/DraftForm.tsx (typed drafts kept on the device). `answered`:
 * the action answered (a problem, or success without a redirect). `failed`: it ended with an error (a redirect, a
 * failed fetch, a server error); a state returned is shown instead of the error and the form stays as it is,
 * undefined lets the error through as before.
 */
export type SendWatch = {
  answered: (state: ActionState, data: FormData) => void;
  failed: (error: unknown, data: FormData) => ActionState | undefined;
};

type Props = {
  action: Action;
  children: ReactNode;
  className?: string;
  'aria-label'?: string;
  testId?: string;
  /** The form element (app/offline/DraftForm.tsx). */
  formRef?: Ref<HTMLFormElement>;
  /** Must keep its identity between renders (useMemo). */
  watch?: SendWatch;
};

const PendingContext = createContext(false);

/** A native form bound to a server action. Errors come back as readable notices; success usually redirects. */
export function ActionForm({ action, children, className, testId, formRef, watch, ...rest }: Props) {
  // A watched send runs the server action inside a function that reports how it ended. The first render, on the
  // server and when the page hydrates, uses the server action itself, so without JavaScript the form posts as before.
  const [watched, setWatched] = useState<Action | null>(null);
  useEffect(() => {
    setWatched(() =>
      watch
        ? async (previous: ActionState, data: FormData) => {
            let answer: ActionState;
            try {
              answer = await action(previous, data);
            } catch (error) {
              const instead = watch.failed(error, data);
              if (instead === undefined) throw error;
              return instead;
            }
            watch.answered(answer, data);
            return answer;
          }
        : null,
    );
  }, [action, watch]);
  const [state, formAction, pending] = useActionState(watched ?? action, null);
  // A problem takes focus when focus was lost (WCAG 2.4.3 and 3.3.1): the button that sent the form was disabled while
  // it worked, so focus fell to the page. Then the notice is read out and the next Tab goes into the form.
  const problemId = useId();
  useEffect(() => {
    if (!state || state.ok) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement) return;
    document.getElementById(problemId)?.focus();
  }, [state, problemId]);
  // With JavaScript, submit through a transition so React does not reset the fields when the action
  // returns an error. Without JavaScript the native form posts to the same server action.
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    // Same as FormData(form, submitter): include the clicked button's name and value.
    const data = new FormData(form);
    if (submitter?.name) data.append(submitter.name, submitter.value);
    startTransition(() => formAction(data));
  };
  return (
    <form ref={formRef} action={formAction} onSubmit={onSubmit} className={className} aria-label={rest['aria-label']} data-testid={testId} aria-busy={pending}>
      {state && !state.ok ? <ProblemNotice problem={state.problem} id={problemId} focusable /> : null}
      {state?.ok && state.message ? (
        <p className="notice ok" role="status" data-testid="action-message">
          {state.message}
        </p>
      ) : null}
      <PendingContext.Provider value={pending}>{children}</PendingContext.Provider>
    </form>
  );
}

/** Submit button that disables itself while the action runs (prevents double submits). */
export function SubmitButton({ children, className, name, value }: { children: ReactNode; className?: string; name?: string; value?: string }) {
  const contextPending = useContext(PendingContext);
  const { pending: formPending } = useFormStatus();
  const pending = contextPending || formPending;
  return (
    <button type="submit" className={className} disabled={pending} aria-disabled={pending} name={name} value={value}>
      {pending ? 'Working…' : children}
    </button>
  );
}
