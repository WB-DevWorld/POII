'use client';

// The owner's form for one limit (ADR-0015 §11): provider, period, amount and the password entered again. A native form
// bound to a server action, so it works without JavaScript; with it, it submits in a transition like ActionForm, so the
// provider, period and amount stay after a refusal. The password field never gets a value from the page: it is empty
// whenever the page is drawn, and emptied after every answer.
import type { AiCapPeriod } from '@poii/contracts';
import { startTransition, useActionState, useEffect, useRef, type FormEvent } from 'react';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import type { ActionState } from '@/lib/action-state';
import { boundsWords, PROVIDER_LABEL } from '@/lib/ai-spending';
import { changeCapAction } from './actions';

export function CapChangeForm({ maxCapUsd }: { maxCapUsd: Record<AiCapPeriod, number> }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(changeCapAction, null);
  const secret = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (state && secret.current) secret.current.value = '';
  }, [state]);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  };
  return (
    <div className="card" data-testid="cap-change">
      <h2>Change a limit</h2>
      {state && !state.ok ? (
        <div className="notice danger break" role="alert" data-testid="problem" data-code={state.problem.code}>
          <strong>The limit was not changed.</strong> {state.problem.message}
          {/* The stable code and the request stay reachable for support and agents, out of the plain words (ADR-0014 §3). */}
          <TechnicalDetails testId="problem-details" rows={[['Code', state.problem.code], ['Request', state.problem.requestId]]} />
        </div>
      ) : null}
      {state?.ok && state.message ? (
        <p className="notice ok" role="status" data-testid="action-message">
          {state.message}
        </p>
      ) : null}
      <form action={action} onSubmit={onSubmit} className="stack" aria-label="Change a limit" data-testid="cap-change-form" aria-busy={pending}>
        <label htmlFor="cap-provider">Provider</label>
        <select id="cap-provider" name="provider" defaultValue="anthropic">
          {Object.entries(PROVIDER_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <fieldset>
          <legend>Which limit</legend>
          <label className="check">
            <input type="radio" name="period" value="daily" defaultChecked /> For each day (UTC)
          </label>
          <label className="check">
            <input type="radio" name="period" value="monthly" /> For each month (UTC)
          </label>
        </fieldset>
        <label htmlFor="cap-amount">New limit in US dollars</label>
        <input id="cap-amount" name="capUsd" inputMode="decimal" autoComplete="off" required maxLength={12} aria-describedby="cap-amount-hint" />
        <p className="hint" id="cap-amount-hint">
          Whole cents, from $0 to {boundsWords(maxCapUsd)}. 0 stops AI with that provider for the period. It applies from the next AI
          call on.
        </p>
        <label htmlFor="cap-current">Your password</label>
        <input
          id="cap-current"
          ref={secret}
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          required
          maxLength={128}
          aria-describedby="cap-current-hint"
        />
        <p className="hint" id="cap-current-hint">
          Only the owner changes a limit, with the password entered again. It is checked and not kept. After three wrong ones
          you wait a few seconds.
        </p>
        <div className="row actions">
          <button type="submit" disabled={pending} aria-disabled={pending}>
            {pending ? 'Working…' : 'Change the limit'}
          </button>
        </div>
      </form>
    </div>
  );
}
