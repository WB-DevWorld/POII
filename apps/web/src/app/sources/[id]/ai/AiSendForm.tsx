'use client';

// #13 AI: the "Send" step of "Ask every time". Same pattern as ActionForm (native form bound to a server action,
// transition submit with JavaScript), with its own state so the created candidates can be listed. The reply
// (AiResult) shows its cost (ADR-0015 §11): this call, the source's running total, and what is left today and this
// month; and what was sent (ADR-0019 §6).
import type { AiCapPeriod } from '@poii/contracts';
import { startTransition, useActionState, type FormEvent } from 'react';
import { ProblemNotice } from '@/components/ProblemNotice';
import { formatTime } from '@/lib/format';
import { executeAiAction, type AiSendState } from './actions';
import { AiResult } from './AiResult';
import { aiPageHref, explainAiCode, manualPathHref } from './logic';

type Props = {
  previewId: string;
  sourceId: string;
  providerLabel: string;
  startChar: number;
  endChar: number;
  /** The limit sending this preview would go over (the month first, as the API checks), or null. */
  blockedBy: AiCapPeriod | null;
  /** When today and this month start again (GET /v1/ai/usage), when known. */
  resetsAt: Record<AiCapPeriod, string> | null;
};

export function AiSendForm({ previewId, sourceId, providerLabel, startChar, endChar, blockedBy, resetsAt }: Props) {
  const [state, formAction, pending] = useActionState<AiSendState, FormData>(executeAiAction, null);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  };
  const manual = manualPathHref(sourceId, startChar, endChar);

  if (state?.ok) {
    return <AiResult result={state.result} sent={state.sent} sourceId={sourceId} providerLabel={providerLabel} startChar={startChar} endChar={endChar} />;
  }

  const problem = state && !state.ok ? state.problem : null;
  return (
    <form action={formAction} onSubmit={onSubmit} aria-label="Send to AI" data-testid="ai-send-form" aria-busy={pending}>
      {problem ? (
        <>
          <ProblemNotice problem={problem} title={problem.code === 'api_timeout' ? 'Sent; no answer yet.' : 'Nothing was sent.'} />
          {explainAiCode(problem.code) ? <p className="hint">{explainAiCode(problem.code)}</p> : null}
          {problem.code === 'cap_reached' || problem.code === 'ai_disabled' ? (
            <p data-testid="ai-manual-path">
              <a href={manual}>Add the record by hand</a>: select the text and save it for review yourself.
            </p>
          ) : null}
          {['preview_expired', 'preview_used', 'preview_stale'].includes(problem.code) ? (
            <p>
              <a href={aiPageHref(sourceId, { start: startChar, end: endChar })}>Prepare a new preview</a>
            </p>
          ) : null}
        </>
      ) : null}
      <input type="hidden" name="previewId" value={previewId} />
      {blockedBy ? (
        <p className="notice warn" role="status" data-testid="ai-cap-warning" data-period={blockedBy}>
          This preview&apos;s estimate is more than what is left of {blockedBy === 'daily' ? 'today’s' : 'this month’s'} limit for {providerLabel}, so
          sending will be refused and nothing will be sent.
          {resetsAt ? ` The ${blockedBy === 'daily' ? 'daily' : 'monthly'} limit starts again ${formatTime(resetsAt[blockedBy])}.` : ''}{' '}
          <a href={manual}>Add records by hand</a> instead.
        </p>
      ) : null}
      <button type="submit" disabled={pending} aria-disabled={pending}>
        {pending ? 'Sending…' : `Send exactly this text to ${providerLabel}`}
      </button>
      <p className="hint">Sent together with fixed instructions on the answer format, the model name and a limit on the answer length; no other text.</p>
    </form>
  );
}
