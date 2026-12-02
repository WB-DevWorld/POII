'use client';

// #13 AI: the "Send" step. Same pattern as ActionForm (native form bound to a server action, transition
// submit with JavaScript), with its own state so the created candidates can be listed.
import { startTransition, useActionState, type FormEvent } from 'react';
import { ProblemNotice } from '@/components/ProblemNotice';
import { executeAiAction, type AiSendState } from './actions';
import { aiPageHref, explainAiCode, formatUsd, manualPathHref } from './logic';

type Props = {
  previewId: string;
  sourceId: string;
  providerLabel: string;
  startChar: number;
  endChar: number;
  blockedByCap: boolean;
};

const KIND_LABEL: Record<string, string> = { fact: 'Fact', requirement: 'Requirement', decision: 'Decision', question: 'Open question' };

export function AiSendForm({ previewId, sourceId, providerLabel, startChar, endChar, blockedByCap }: Props) {
  const [state, formAction, pending] = useActionState<AiSendState, FormData>(executeAiAction, null);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  };
  const manual = manualPathHref(sourceId, startChar, endChar);

  if (state?.ok) {
    const { result } = state;
    return (
      <section className="card" data-testid="ai-result" data-outcome={result.outcome} aria-live="polite">
        <h2>Result</h2>
        <p>
          {result.records.length === 0
            ? 'No records were drafted.'
            : `${result.records.length} record${result.records.length === 1 ? '' : 's'} drafted. Each is saved awaiting review and counts only once a person confirms it.`}
        </p>
        {result.records.length ? (
          <ul className="record-list" data-testid="ai-candidates">
            {result.records.map(r => (
              <li key={r.id}>
                <a href={`/records/${r.id}`}>{r.title}</a>{' '}
                <span className="tag" data-code={r.kind}>{KIND_LABEL[r.kind] ?? r.kind}</span>
                <span className="tag warn" data-code="candidate" title="code: candidate">Awaiting review</span>
                <span className="tag" data-code="ai_extracted" title="code: ai_extracted">Drafted by AI</span>
              </li>
            ))}
          </ul>
        ) : null}
        {result.outcome === 'out_of_credit' ? (
          <p className="notice warn" role="status" data-testid="ai-out-of-credit">
            <strong>The AI provider has no credit left, so no records were drafted and nothing was charged.</strong>{' '}
            <a href={manualPathHref(sourceId, startChar, endChar)}>Add the record by hand</a>: select the text and save it for review
            yourself. Drafting with AI works again once the provider account has credit.
          </p>
        ) : null}
        {result.errors.length ? (
          <div className="notice warn" role="status">
            <strong>{result.outcome === 'ok' ? 'Some drafts were dropped:' : `The provider's answer could not be used (code: ${result.outcome}).`}</strong>
            <ul className="compact">
              {result.errors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="hint">
          Cost {formatUsd(result.usage.costUsd)}
          {result.usage.reconciled
            ? ` from the provider's reported usage (${result.usage.inputTokens ?? '?'} input, ${result.usage.outputTokens ?? '?'} output tokens).`
            : ` (no usage reported; ${result.usage.costUsd > 0 ? 'the reserved estimate is counted' : 'nothing was billed'}).`}
        </p>
        <p className="row">
          <a href={aiPageHref(sourceId, { start: startChar, end: endChar })}>Prepare another preview</a>
          <a href={`/sources/${encodeURIComponent(sourceId)}`}>Back to the source</a>
        </p>
      </section>
    );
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
      {blockedByCap ? (
        <p className="notice warn" role="status" data-testid="ai-cap-warning">
          This preview&apos;s estimate is more than what is left of the monthly cap, so sending will be refused and nothing will be sent.{' '}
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
