'use client';

import { useActionState, useEffect, useRef } from 'react';
import { ProblemNotice } from '@/components/ProblemNotice';
import { turnOnAction } from './actions';
import { keyOf } from './key';

/** The password first, then the key and the recovery codes (shown here once) with the field for the first code. */
export function TurnOnForm() {
  const [state, action, pending] = useActionState(turnOnAction, null);
  const setup = state?.setup;
  // The button that sent the form was disabled while it worked, so focus fell to the page (WCAG 2.4.3): it goes to the
  // problem, or to the first thing to do next.
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (!state || (active && active !== document.body && active !== document.documentElement)) return;
    form.current?.querySelector<HTMLElement>(state.problem ? '#second-step-problem' : '#second-step-first')?.focus();
  }, [state]);
  return (
    <form ref={form} action={action} className="card stack" aria-label="Turn on the second step" data-testid="second-step-on" aria-busy={pending}>
      {state?.problem ? <ProblemNotice problem={state.problem} id="second-step-problem" focusable /> : null}
      {setup ? (
        <>
          <h2 id="second-step-first" tabIndex={-1}>1. Add POII to your authenticator app</h2>
          <p>In the app, add an account by typing its key, and choose &quot;time-based&quot; if it asks.</p>
          <label htmlFor="second-step-key">Key</label>
          <textarea id="second-step-key" readOnly className="raw" rows={2} value={keyOf(setup.uri) ?? ''} data-testid="second-step-key" />
          <p><a href={setup.uri} data-testid="second-step-link">Open it in the app on this device</a></p>
          <h2>2. Keep your recovery codes</h2>
          <label htmlFor="second-step-recovery">Recovery codes</label>
          <textarea id="second-step-recovery" readOnly className="raw" rows={setup.codes.length} value={setup.codes.join('\n')} data-testid="second-step-recovery" />
          <p className="hint">Copy them now; they are not shown again. Each signs you in once when you do not have the app. Keep them apart from your password.</p>
          <h2>3. Type the code the app shows</h2>
          <label htmlFor="second-step-first-code">Code</label>
          <input id="second-step-first-code" name="code" key="code" inputMode="numeric" autoComplete="one-time-code" required maxLength={16} />
        </>
      ) : (
        <>
          <label htmlFor="second-step-password">Your POII password</label>
          <input id="second-step-password" name="password" key="password" type="password" autoComplete="current-password" required maxLength={128} />
        </>
      )}
      <div className="row actions">
        <button type="submit" disabled={pending} aria-disabled={pending}>{pending ? 'Working…' : setup ? 'Turn on' : 'Continue'}</button>
      </div>
      {setup ? <p className="hint">Nothing changes until this code is right. Then every other browser and device is signed out.</p> : null}
    </form>
  );
}
