'use client';

// ADR-0022: the owner's fold for one approver's AI allowance. The form: a daily limit per provider, whether they may
// choose Most capable, and the password entered again; while it is on, "Take AI away" without a password. Native forms
// bound to server actions, so they work without JavaScript; with it, they submit in a transition like ActionForm, so
// the amounts stay after a refusal. The fold is drawn open once either form has answered, so the answer is seen also
// when the page comes back without JavaScript. The password field never gets a value from the page: it is empty
// whenever the page is drawn, and emptied after every answer.
import type { AiProvider } from '@poii/contracts';
import { startTransition, useActionState, useEffect, useRef, type FormEvent } from 'react';
import type { ActionState } from '@/lib/action-state';
import { ALLOWANCE_PROVIDERS, capField } from '@/lib/ai-allowance';
import { PROVIDER_LABEL } from '@/lib/ai-spending';
import { removeAiAllowanceAction, setAiAllowanceAction } from './actions';

/** With JavaScript: send in a transition (React then keeps the fields after a refusal). */
const submitWith = (send: (data: FormData) => void, pending: boolean) => (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  if (pending) return;
  const data = new FormData(event.currentTarget);
  startTransition(() => send(data));
};

function Answer({ state, refused }: { state: ActionState; refused: string }) {
  if (state && !state.ok) {
    return (
      <div className="notice danger break" role="alert" data-testid="problem" data-code={state.problem.code}>
        <strong>{refused}</strong> {state.problem.message}
        {/* ADR-0023 §6: the stable code and the request stay reachable for support and agents, closed until opened. */}
        <details data-testid="problem-details">
          <summary className="fold">Technical details</summary>
          <dl className="pairs mono">
            <dt>Code</dt>
            <dd>{state.problem.code}</dd>
            {state.problem.requestId ? (
              <>
                <dt>Request</dt>
                <dd>{state.problem.requestId}</dd>
              </>
            ) : null}
          </dl>
        </details>
      </div>
    );
  }
  return state?.ok && state.message ? (
    <p className="notice ok" role="status" data-testid="action-message">
      {state.message}
    </p>
  ) : null;
}

export function AiAllowanceFold({
  actorId,
  name,
  on,
  dailyCapUsd,
  topTierAllowed,
  maxDaily,
}: {
  actorId: string;
  name: string;
  on: boolean;
  dailyCapUsd: Record<AiProvider, string>;
  topTierAllowed: boolean;
  /** The highest daily limit, in words: "$100.00". */
  maxDaily: string;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(setAiAllowanceAction, null);
  const [removed, remove, removing] = useActionState<ActionState, FormData>(removeAiAllowanceAction, null);
  const secret = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (state && secret.current) secret.current.value = '';
  }, [state]);
  const id = (part: string) => `ai-${actorId}-${part}`;
  return (
    <details data-testid="member-ai-allowance" open={state || removed ? true : undefined}>
      <summary className="fold">AI allowance…</summary>
      <p className="hint">
        {on
          ? `${name} may use AI within these limits. Changing them needs your password; taking AI away does not.`
          : `${name} may not use AI. Allow it with a daily limit for each provider; whatever AI drafts waits for review until someone confirms it.`}
      </p>
      <Answer state={state} refused="Nothing was changed." />
      <Answer state={removed} refused="AI was not taken away." />
      <form
        action={action}
        onSubmit={submitWith(action, pending)}
        className="stack"
        aria-label={`AI allowance for ${name}`}
        data-testid="ai-allowance-form"
        aria-busy={pending}
      >
        <input type="hidden" name="actorId" value={actorId} />
        {ALLOWANCE_PROVIDERS.map(provider => (
          <div key={provider}>
            <label htmlFor={id(provider)}>Daily limit with {PROVIDER_LABEL[provider]}, in US dollars</label>
            <input
              id={id(provider)}
              name={capField(provider)}
              inputMode="decimal"
              autoComplete="off"
              required
              maxLength={12}
              defaultValue={dailyCapUsd[provider]}
              aria-describedby={id('limits-hint')}
            />
          </div>
        ))}
        <p className="hint" id={id('limits-hint')}>
          Their own limit for each day (UTC), from $0 to {maxDaily}; 0 stops their AI with that provider. The workspace’s
          limits apply too, and the first one reached stops.
        </p>
        <label className="check">
          <input type="checkbox" name="topTierAllowed" defaultChecked={topTierAllowed} /> May choose Most capable
        </label>
        <label htmlFor={id('password')}>Your password</label>
        <input
          id={id('password')}
          ref={secret}
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          required
          maxLength={128}
          aria-describedby={id('password-hint')}
        />
        <p className="hint" id={id('password-hint')}>
          Allowing AI, or changing it, needs your password again. It is checked and not kept.
        </p>
        <div className="row actions">
          <button type="submit" disabled={pending} aria-disabled={pending}>
            {pending ? 'Working…' : on ? 'Save' : 'Allow AI'}
          </button>
        </div>
      </form>
      {on ? (
        <form
          action={remove}
          onSubmit={submitWith(remove, removing)}
          aria-label={`Take AI away from ${name}`}
          data-testid="ai-allowance-remove"
          aria-busy={removing}
        >
          <input type="hidden" name="actorId" value={actorId} />
          <button type="submit" className="danger" disabled={removing} aria-disabled={removing}>
            {removing ? 'Working…' : 'Take AI away'}
          </button>
        </form>
      ) : null}
    </details>
  );
}
