'use client';

// ADR-0019 §5: finding decisions under an approval. `approve` is the "Ask once" form: the person approves the scope the
// page shows and POII sends at once ("Approve and find decisions"). `consent` sends under the approval in force ("Find
// decisions"). Both go through one server action (runAiAction), so the reply (AiResult) or the refusal stays on screen
// when the page is drawn again: after an approval the page shows the approval's line above this form.
//
// A native form bound to the server action, so it works without JavaScript; with it, it submits in a transition like
// ActionForm. Each drawing of the form carries its own Idempotency-Key (`runKey`): pressing twice sends once, and
// after no answer the next press repeats the key, so the API replays the answer or says the request is on its way.
import type { AiTier } from '@poii/contracts';
import { startTransition, useActionState, type FormEvent } from 'react';
import { ProblemNotice } from '@/components/ProblemNotice';
import type { ExpiryChoice } from '@/lib/ai-consent';
import { runAiAction, type AiSendState } from './actions';
import { AiResult } from './AiResult';
import { aiPageHref, explainAiCode, manualPathHref } from './logic';

export type TierChoice = { tier: AiTier; label: string; disabled: boolean };

type Props = {
  intent: 'approve' | 'consent';
  sourceId: string;
  runKey: string;
  provider: string;
  providerLabel: string;
  /** `approve`: the model to use now, the models an earlier approval named (kept), and the approval it replaces. */
  tier?: AiTier;
  keep?: string;
  replaces?: string;
  ceilingDefault?: string;
  expiry?: ExpiryChoice[];
  /** Words for the most one request can cost at the chosen model (`perRequestMaxUsd`). */
  perRequestMax?: string | null;
  maxCeiling?: string;
  /** `consent`: the approval in force, and the models to choose from (those it does not name ask again). */
  consentId?: string;
  consentMode?: 'once' | 'standing';
  tiers?: TierChoice[];
  defaultTier?: AiTier;
  startChar: string;
  endChar: string;
  textLength: number;
  maxInputChars: number | null;
};

export function AiRunForm(props: Props) {
  const { sourceId, runKey, provider, providerLabel } = props;
  const [state, formAction, pending] = useActionState<AiSendState, FormData>(runAiAction, null);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  };
  const start = /^\d+$/.test(props.startChar) ? Number(props.startChar) : undefined;
  const end = /^\d+$/.test(props.endChar) ? Number(props.endChar) : undefined;

  if (state?.ok) {
    return <AiResult result={state.result} sent={state.sent} sourceId={sourceId} providerLabel={providerLabel} startChar={start} endChar={end} />;
  }

  const failed = state && !state.ok ? state : null;
  // An approval given by the last press whose send then failed: the next press sends under it, never approves twice.
  const granted = failed?.granted ?? null;
  const intent = granted ? 'consent' : props.intent;
  const consentId = granted?.id ?? props.consentId;
  const consentMode = granted?.mode ?? props.consentMode;
  const key = failed?.retryKey ?? runKey;
  const problem = failed?.problem ?? null;
  const manual = manualPathHref(sourceId, start, end);
  const explanation = problem && failed?.stage !== 'approve' ? explainAiCode(problem.code, failed?.refusal) : null;

  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className="card stack"
      aria-label={intent === 'approve' ? 'Approve and find decisions' : 'Find decisions under your approval'}
      data-testid="ai-run-form"
      data-intent={intent}
      aria-busy={pending}
    >
      {problem && failed?.stage === 'approve' ? (
        <div className="notice danger break" role="alert" data-testid="problem" data-code={problem.code}>
          <strong>Nothing was approved.</strong> {problem.message}
          <div className="hint">
            <span className="mono">{problem.code}</span>
            {problem.requestId ? <> · request {problem.requestId}</> : null}
          </div>
        </div>
      ) : null}
      {problem && failed?.stage !== 'approve' ? (
        <div data-testid="ai-run-problem" data-code={problem.code} data-reason={failed?.refusal?.reason}>
          <ProblemNotice problem={problem} title={problem.code === 'api_timeout' ? 'Sent; no answer yet.' : 'Nothing was sent.'} />
          {explanation ? <p className="hint" data-testid="ai-refusal-words">{explanation}</p> : null}
          {granted ? (
            <p className="hint" data-testid="ai-approval-given">
              Your approval to ask once is given and stays in force; <a href="/settings/ai">AI spending</a> shows it, and you can withdraw it there.
            </p>
          ) : null}
          <p className="row">
            {failed?.again ? (
              <a href={failed.again} data-testid="ai-approve-again">
                Approve again with this scope
              </a>
            ) : null}
            {failed?.refusal?.consentMode === 'standing' && failed.again ? <a href="/settings/ai#standing">Give a new standing approval</a> : null}
            {problem.code.startsWith('consent_') ? <a href={aiPageHref(sourceId, { mode: 'every_request', start, end })}>Ask every time instead</a> : null}
          </p>
          {['cap_reached', 'ai_disabled', 'ai_not_allowed', 'consent_out_of_scope', 'consent_required'].includes(problem.code) ? (
            <p data-testid="ai-manual-path">
              <a href={manual}>Add the record by hand</a>: select the text and save it for review yourself.
            </p>
          ) : null}
        </div>
      ) : null}

      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="sourceId" value={sourceId} />
      <input type="hidden" name="provider" value={provider} />
      <input type="hidden" name="runKey" value={key} />
      {intent === 'consent' ? (
        <>
          <input type="hidden" name="consentId" value={consentId ?? ''} />
          <input type="hidden" name="consentMode" value={consentMode ?? ''} />
        </>
      ) : null}

      {intent === 'approve' || !props.tiers?.length ? (
        <input type="hidden" name="tier" value={props.tier ?? props.defaultTier ?? ''} />
      ) : (
        <>
          <label htmlFor="ai-run-tier">Model</label>
          <select id="ai-run-tier" name="tier" defaultValue={props.defaultTier} data-testid="ai-run-tier">
            {props.tiers.map(t => (
              <option key={t.tier} value={t.tier} disabled={t.disabled}>
                {t.label}
              </option>
            ))}
          </select>
        </>
      )}

      {props.intent === 'approve' && !granted ? (
        <>
          {props.keep ? <input type="hidden" name="keep" value={props.keep} /> : null}
          {props.replaces ? <input type="hidden" name="replaces" value={props.replaces} /> : null}
          <label htmlFor="ai-ceiling">Your approval’s own spending limit, in US dollars (optional)</label>
          <input
            id="ai-ceiling"
            name="ceiling"
            inputMode="decimal"
            autoComplete="off"
            maxLength={12}
            defaultValue={props.ceilingDefault ?? ''}
            aria-describedby="ai-ceiling-hint"
          />
          <p className="hint" id="ai-ceiling-hint">
            POII stops sending under this approval before it would pass this amount. Whole cents from $0.01 to {props.maxCeiling ?? '$1,000.00'};
            leave it empty for no limit of its own. It never raises the daily or monthly limit.
            {props.perRequestMax ? ` One request can cost at most ${props.perRequestMax} with this model.` : ''}
          </p>
          <label htmlFor="ai-expiry">The approval ends after</label>
          <select id="ai-expiry" name="expiry" defaultValue={String(props.expiry?.find(c => c.isDefault)?.hours ?? '')}>
            {(props.expiry ?? []).map(choice => (
              <option key={choice.hours} value={choice.hours}>
                {choice.label}
              </option>
            ))}
          </select>
        </>
      ) : null}

      <div className="inline-fields">
        <div>
          <label htmlFor="ai-run-start">Start position (optional)</label>
          <input id="ai-run-start" name="startChar" inputMode="numeric" defaultValue={props.startChar} />
        </div>
        <div>
          <label htmlFor="ai-run-end">End position (optional)</label>
          <input id="ai-run-end" name="endChar" inputMode="numeric" defaultValue={props.endChar} />
        </div>
      </div>
      <p className="hint">
        Leave both empty to use the whole current revision ({props.textLength} characters
        {props.maxInputChars ? `; at most ${props.maxInputChars} per request` : ''}).
      </p>
      <div className="row actions">
        <button type="submit" disabled={pending} aria-disabled={pending}>
          {pending ? 'Working…' : intent === 'approve' ? 'Approve and find decisions' : 'Find decisions'}
        </button>
      </div>
      <p className="hint">
        {intent === 'approve'
          ? `POII then sends this part of the source to ${providerLabel} without showing the text first; the reply shows exactly what was sent. `
          : `POII sends to ${providerLabel} within your approval without showing the text first; the reply shows exactly what was sent. `}
        Every draft stays awaiting review until a person confirms it.
      </p>
    </form>
  );
}
