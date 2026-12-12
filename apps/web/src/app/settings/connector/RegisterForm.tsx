'use client';

import { startTransition, useActionState, useEffect, useRef, type FormEvent } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { ProblemNotice } from '@/components/ProblemNotice';
import { CALLBACK_URLS_MAX, CLIENT_NAME_MAX, KNOWN_CALLBACKS } from '@/lib/connector-clients';
import { registerClientAction } from './actions';

/**
 * Registers an assistant and shows its client ID, and a confidential client's secret, this once (ADR-0015 §13). The
 * secret is never stored or shown again. `enabledIds`: the assistants in use, as the page last loaded them: once the one
 * shown here is disabled it leaves that list, and what was shown goes too. Null when the list could not be loaded: what
 * was shown stays, rather than vanish unseen.
 *
 * With JavaScript the form is sent in a transition, so a refusal keeps what was typed; without it the form posts to the
 * same server action and the page comes back with the answer, and a refusal puts the typed values back.
 */
export function RegisterForm({ enabledIds }: { enabledIds: string[] | null }) {
  const [state, action, pending] = useActionState(registerClientAction, null);
  const form = useRef<HTMLFormElement>(null);
  const idField = useRef<HTMLInputElement>(null);
  const secretField = useRef<HTMLInputElement>(null);
  const shown = state?.ok && (enabledIds === null || enabledIds.includes(state.clientId)) ? state : null;
  const values = state && !state.ok ? state.values : null;

  // Registered: the form is emptied for the next one.
  useEffect(() => {
    if (state?.ok) form.current?.reset();
  }, [state]);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  };

  return (
    <div className="card" data-testid="register">
      <h2>Register an assistant</h2>
      {state && !state.ok ? <ProblemNotice problem={state.problem} title="The assistant was not registered." /> : null}
      {shown ? (
        <div className="notice ok" role="status" data-testid="registered">
          <strong>
            {shown.secret
              ? `${shown.name} is registered. Copy the client ID and the secret now: the secret will not be shown again.`
              : `${shown.name} is registered. Copy the client ID now and enter it in the assistant.`}
          </strong>
          <label htmlFor="registered-client-id">Client ID</label>
          <div className="row">
            <input ref={idField} id="registered-client-id" readOnly className="mono" value={shown.clientId} onFocus={e => e.currentTarget.select()} />
            <CopyButton text={shown.clientId} field={idField} testId="registered-client-id-copy" label="Copy the client ID" />
          </div>
          {shown.secret ? (
            <>
              <label htmlFor="registered-client-secret">Client secret</label>
              <div className="row">
                <input ref={secretField} id="registered-client-secret" readOnly className="mono" value={shown.secret} onFocus={e => e.currentTarget.select()} />
                <CopyButton text={shown.secret} field={secretField} testId="registered-client-secret-copy" label="Copy the secret" />
              </div>
              <p className="hint">
                Treat the secret like a password: give it only to the assistant. POII keeps it encrypted and cannot show it again. If it
                is lost, disable this assistant below and register it again.
              </p>
            </>
          ) : (
            <p className="hint">The client ID is not a secret, and it stays listed below, under the assistant’s “Technical details”. This assistant has no secret to keep: it proves itself another way (PKCE).</p>
          )}
          <p className="hint">
            Next, in the assistant: add a custom connector with the connector address above, and enter the client ID
            {shown.secret ? ' and the secret' : ''} in its advanced or OAuth settings. When it connects, POII asks you to allow it.
          </p>
        </div>
      ) : null}
      <form ref={form} action={action} onSubmit={onSubmit} aria-label="Register an assistant" data-testid="register-form" aria-busy={pending}>
        <label htmlFor="connector-name">Name</label>
        <input
          id="connector-name"
          name="name"
          required
          maxLength={CLIENT_NAME_MAX}
          autoComplete="off"
          placeholder="e.g. claude.ai, for the team"
          defaultValue={values?.name ?? ''}
          key={`name-${values?.name ?? ''}`}
        />
        <p className="hint">You see it on this page; the assistant’s actions in POII show it too, as “‹name›, through the connector”.</p>
        <label htmlFor="connector-callbacks">Callback URL</label>
        <textarea
          id="connector-callbacks"
          name="callbacks"
          className="short"
          required
          spellCheck={false}
          autoComplete="off"
          aria-describedby="connector-callbacks-hint"
          defaultValue={values?.callbacks ?? ''}
          key={`callbacks-${values?.callbacks ?? ''}`}
        />
        <div className="hint" id="connector-callbacks-hint" data-testid="callback-hint">
          Where the assistant sends you back after you allow it; one per line, at most {CALLBACK_URLS_MAX}. All must start with https://,
          or all be on your own computer (http://127.0.0.1 or http://localhost). The ones known today:
          <ul className="compact">
            {KNOWN_CALLBACKS.map(known => (
              <li key={known.assistant}>
                {known.assistant}:{' '}
                {known.urls.map((url, i) => (
                  <span key={url}>
                    {i > 0 ? ' and ' : null}
                    <span className="mono break">{url}</span>
                  </span>
                ))}
                {known.note ? ` (${known.note})` : null}
              </li>
            ))}
          </ul>
          The assistant’s own connector settings have the last word.
        </div>
        <label className="check">
          <input type="checkbox" name="confidential" defaultChecked={values?.confidential ?? false} key={`confidential-${values?.confidential ?? false}`} />{' '}
          <span>Give it a client secret as well. Only if the assistant asks for one; most do not need it.</span>
        </label>
        <div className="row actions">
          <button type="submit" disabled={pending} aria-disabled={pending}>{pending ? 'Working…' : 'Register the assistant'}</button>
        </div>
      </form>
    </div>
  );
}
