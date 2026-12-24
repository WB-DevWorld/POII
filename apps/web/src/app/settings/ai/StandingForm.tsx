'use client';

// ADR-0019 §4: the owner's form for a standing approval: the provider, the models it covers for each task, an optional
// spending limit of its own, when it ends, and the password entered again. ADR-0021 §8: organising is a task of its own,
// covered only when one of its models is ticked; none is ticked unless the owner ticks it (default, owner to confirm).
// The same pattern as CapChangeForm: a native
// form bound to a server action, so it works without JavaScript; with it, it submits in a transition, so the choices
// stay after a refusal. The password field never gets a value from the page: it is empty whenever the page is drawn,
// and emptied after every answer.
import type { AiTier } from '@poii/contracts';
import { startTransition, useActionState, useEffect, useRef, type FormEvent } from 'react';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import type { ActionState } from '@/lib/action-state';
import type { ExpiryChoice } from '@/lib/ai-consent';
import { PROVIDER_LABEL } from '@/lib/ai-spending';
import { grantStandingAction } from './actions';

export type StandingTier = { tier: AiTier; label: string; isDefault: boolean };

type Props = {
  tiers: StandingTier[];
  /** ADR-0021 §8: organising's models, each sent as `organise:<tier>`; none ticked unless the owner ticks one. */
  organiseTiers: StandingTier[];
  expiry: ExpiryChoice[];
  defaultProvider: string;
  /** "$1,000.00" */
  maxCeiling: string;
  /** "prices as of 3 Dec 2026": the price table it will name. */
  pricesAsOf: string;
};

export function StandingForm({ tiers, organiseTiers, expiry, defaultProvider, maxCeiling, pricesAsOf }: Props) {
  const [state, action, pending] = useActionState<ActionState, FormData>(grantStandingAction, null);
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
    <div className="card" data-testid="standing-grant" id="standing">
      <h3>Give a standing approval</h3>
      <p className="hint">
        A standing approval lets POII find decisions, or organise, in any source of this workspace without asking you each time,
        within the scope below, until it ends or you withdraw it. It covers each task only at the models ticked for it. Only your own
        requests use it, it never starts anything by itself, and each reply shows exactly what was sent. It confirms nothing, and
        material marked never send to AI is never sent. A new one for the same provider replaces the one in force. It names the
        models and the {pricesAsOf}; a change to either makes POII ask again.
      </p>
      {state && !state.ok ? (
        <div className="notice danger break" role="alert" data-testid="problem" data-code={state.problem.code}>
          <strong>No standing approval was given.</strong> {state.problem.message}
          {/* The stable code and the request stay reachable for support and agents, out of the plain words (ADR-0014 §3). */}
          <TechnicalDetails testId="problem-details" rows={[['Code', state.problem.code], ['Request', state.problem.requestId]]} />
        </div>
      ) : null}
      {state?.ok && state.message ? (
        <p className="notice ok" role="status" data-testid="action-message">
          {state.message}
        </p>
      ) : null}
      <form action={action} onSubmit={onSubmit} className="stack" aria-label="Give a standing approval" data-testid="standing-form" aria-busy={pending}>
        <label htmlFor="standing-provider">Provider</label>
        <select id="standing-provider" name="provider" defaultValue={defaultProvider}>
          {Object.entries(PROVIDER_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <fieldset>
          <legend>Finding decisions with</legend>
          <div className="checks">
            {tiers.map(t => (
              <label className="check" key={t.tier}>
                <input type="checkbox" name="tier" value={t.tier} defaultChecked={t.isDefault} /> {t.label}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset aria-describedby="standing-organise-hint">
          <legend>Organising with (optional)</legend>
          <div className="checks">
            {organiseTiers.map(t => (
              <label className="check" key={t.tier}>
                <input type="checkbox" name="taskTier" value={`organise:${t.tier}`} defaultChecked={t.isDefault} /> {t.label}
              </label>
            ))}
          </div>
          <p className="hint" id="standing-organise-hint">
            Organising sends a source&apos;s passages with the names of up to 500 labels and 200 projects and folders of this workspace,
            never a name withheld as never send to AI. It runs only when a person asks for it.
          </p>
        </fieldset>
        <label htmlFor="standing-ceiling">Its own spending limit, in US dollars (optional)</label>
        <input id="standing-ceiling" name="ceiling" inputMode="decimal" autoComplete="off" maxLength={12} aria-describedby="standing-ceiling-hint" />
        <p className="hint" id="standing-ceiling-hint">
          Whole cents from $0.01 to {maxCeiling}; leave it empty for none. It never raises the daily or monthly limit.
        </p>
        <label htmlFor="standing-expiry">It ends after</label>
        <select id="standing-expiry" name="expiry" defaultValue={String(expiry.find(c => c.isDefault)?.hours ?? '')}>
          {expiry.map(choice => (
            <option key={choice.hours} value={choice.hours}>
              {choice.label}
            </option>
          ))}
        </select>
        <label htmlFor="standing-current">Your password</label>
        <input
          id="standing-current"
          ref={secret}
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          required
          maxLength={128}
          aria-describedby="standing-current-hint"
        />
        <p className="hint" id="standing-current-hint">
          A standing approval lets AI spend without asking for up to a year, so it needs the password entered again. It is checked
          and not kept. After three wrong ones you wait a few seconds.
        </p>
        <div className="row actions">
          <button type="submit" disabled={pending} aria-disabled={pending}>
            {pending ? 'Working…' : 'Give the standing approval'}
          </button>
        </div>
      </form>
    </div>
  );
}
