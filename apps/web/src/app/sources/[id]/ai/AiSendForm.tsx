'use client';

// #13 AI: the "Send" step. Same pattern as ActionForm (native form bound to a server action, transition
// submit with JavaScript), with its own state so the created candidates can be listed. The reply shows its cost
// (ADR-0015 §11): this call, the source's running total, and what is left today and this month.
import type { AiCapPeriod } from '@poii/contracts';
import { startTransition, useActionState, type FormEvent } from 'react';
import { ProblemNotice } from '@/components/ProblemNotice';
import { replyCostLines, tierLabel } from '@/lib/ai-spending';
import { formatTime } from '@/lib/format';
import { executeAiAction, type AiSendState } from './actions';
import { aiPageHref, explainAiCode, formatUsd, manualPathHref } from './logic';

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

const KIND_LABEL: Record<string, string> = { fact: 'Fact', requirement: 'Requirement', decision: 'Decision', question: 'Open question' };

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
    const { result } = state;
    return (
      <section className="card" data-testid="ai-result" data-outcome={result.outcome} aria-live="polite">
        <h2>Result</h2>
        <p className="hint" data-testid="ai-result-model" data-tier={result.tier}>
          Answered by {providerLabel} · {tierLabel(result.tier)} · <span className="mono">{result.model}</span>
        </p>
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
        {result.cost ? (
          <>
            <h3>What it cost</h3>
            <dl className="meta" data-testid="ai-cost" data-basis={result.cost.basis}>
              {replyCostLines(result.cost, result.provider, result.usage).map(line => (
                <div key={line.id} data-testid={`ai-cost-${line.id}`}>
                  <dt>{line.label}</dt>
                  <dd>{line.value}</dd>
                </div>
              ))}
            </dl>
            <p className="hint">
              <a href="/settings/ai">AI spending</a> shows every limit and what was spent.
            </p>
          </>
        ) : (
          <p className="hint" data-testid="ai-cost">
            Cost {formatUsd(result.usage.costUsd)}
            {result.usage.reconciled
              ? ` from the provider's reported usage (${result.usage.inputTokens ?? '?'} input${
                result.usage.cacheReadTokens ? `, ${result.usage.cacheReadTokens} of them read from the cache` : ''
              }, ${result.usage.outputTokens ?? '?'} output tokens).`
              : ` (no usage reported; ${result.usage.costUsd > 0 ? 'the reserved estimate is counted' : 'nothing was billed'}).`}{' '}
            The totals could not be read just now: <a href="/settings/ai">AI spending</a> shows them.
          </p>
        )}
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
