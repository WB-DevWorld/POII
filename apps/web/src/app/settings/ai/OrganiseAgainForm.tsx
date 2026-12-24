'use client';

// ADR-0021 §8: "Approve again with organising added", for a person's own approval in force that does not name organising.
// It gives a new approval with the same terms plus organising at the model chosen, and the old one is replaced (never
// changed). The same pattern as StandingForm: a native form bound to a server action, so it works without JavaScript;
// with it, it submits in a transition. A standing approval needs the password entered again: that field never gets a
// value from the page, and is emptied after every answer.
import type { AiTier } from '@poii/contracts';
import { startTransition, useActionState, useEffect, useRef, type FormEvent } from 'react';
import type { ActionState } from '@/lib/action-state';
import { organiseAgainAction } from './actions';

export type OrganiseTierChoice = { tier: AiTier; label: string; disabled: boolean };

type Props = {
  consentId: string;
  mode: 'once' | 'standing';
  /** The organising page to go back to after approving, when the person came from there. */
  back: string | null;
  tiers: OrganiseTierChoice[];
  defaultTier: AiTier;
};

export function OrganiseAgainForm({ consentId, mode, back, tiers, defaultTier }: Props) {
  const [state, action, pending] = useActionState<ActionState, FormData>(organiseAgainAction, null);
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
    <form action={action} onSubmit={onSubmit} className="card stack" aria-label="Approve again with organising added" data-testid="organise-again-form" aria-busy={pending}>
      {state && !state.ok ? (
        <div className="notice danger break" role="alert" data-testid="problem" data-code={state.problem.code}>
          <strong>Nothing was approved.</strong> {state.problem.message}
          <div className="hint">
            <span className="mono">{state.problem.code}</span>
            {state.problem.requestId ? <> · request {state.problem.requestId}</> : null}
          </div>
        </div>
      ) : null}
      <input type="hidden" name="consentId" value={consentId} />
      {back ? <input type="hidden" name="back" value={back} /> : null}
      <label htmlFor="organise-again-tier">Organising with</label>
      <select id="organise-again-tier" name="tier" defaultValue={defaultTier} aria-describedby="organise-again-tier-hint">
        {tiers.map(t => (
          <option key={t.tier} value={t.tier} disabled={t.disabled}>
            {t.label}
          </option>
        ))}
      </select>
      <p className="hint" id="organise-again-tier-hint">
        Organising sends the passages of a source with the names of up to 500 labels and 200 projects and folders of this workspace,
        never a name withheld as never send to AI. Another model later makes POII ask again.
      </p>
      {mode === 'standing' ? (
        <>
          <label htmlFor="organise-again-current">Your password</label>
          <input
            id="organise-again-current"
            ref={secret}
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            required
            maxLength={128}
            aria-describedby="organise-again-current-hint"
          />
          <p className="hint" id="organise-again-current-hint">
            A standing approval lets AI spend without asking, so giving one again needs the password entered again. It is checked and
            not kept. After three wrong ones you wait a few seconds.
          </p>
        </>
      ) : null}
      <div className="row actions">
        <button type="submit" disabled={pending} aria-disabled={pending}>
          {pending ? 'Working…' : 'Approve again with organising added'}
        </button>
      </div>
    </form>
  );
}
