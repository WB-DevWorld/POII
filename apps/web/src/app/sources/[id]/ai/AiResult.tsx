// #13 AI: what a reply shows, in every mode (ADR-0019 §5, "With the reply"): the candidates, each "Drafted by AI" and
// awaiting review (AI output is a candidate until a person confirms it), the cost with the approval's part under an
// approval (ADR-0015 §11, ADR-0019 §7), and what was sent (ADR-0019 §6). Rendered by AiSendForm ("Ask every time") and
// AiRunForm ("Ask once", "Standing approval").
import type { AiExecuteResponse } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import { replyCostLines, tierLabel } from '@/lib/ai-spending';
import { aiConsentModeTerms, codeTitle, labelOf } from '@/lib/labels';
import type { SentResult } from './actions';
import { aiPageHref, formatUsd, manualPathHref } from './logic';
import { SentText } from './SentText';

const KIND_LABEL: Record<string, string> = { fact: 'Fact', requirement: 'Requirement', decision: 'Decision', question: 'Open question' };

type Props = {
  result: AiExecuteResponse;
  sent: SentResult;
  sourceId: string;
  providerLabel: string;
  startChar?: number;
  endChar?: number;
};

export function AiResult({ result, sent, sourceId, providerLabel, startChar, endChar }: Props) {
  const sentHref = `/sources/${encodeURIComponent(sourceId)}/ai/sent/${encodeURIComponent(result.previewId)}`;
  // "Ask every time" showed the text before it went: it is the same text, so it stays folded here.
  const showText = result.consentMode !== 'every_request';
  return (
    <section className="card" data-testid="ai-result" data-outcome={result.outcome} data-mode={result.consentMode} aria-live="polite">
      <h2>Result</h2>
      <p className="hint" data-testid="ai-result-model" data-tier={result.tier}>
        Answered by {providerLabel} · {tierLabel(result.tier)} · <span className="mono">{result.model}</span> ·{' '}
        <span data-code={result.consentMode} title={codeTitle(aiConsentModeTerms, result.consentMode)}>
          {labelOf(aiConsentModeTerms, result.consentMode)}
        </span>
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
      {result.consentMode !== 'every_request' ? (
        <p className="hint" data-testid="ai-result-approval-note">
          Your approval let POII send without asking again. It confirms nothing: every draft waits for a person to confirm it.
        </p>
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
            <a href="/settings/ai">AI spending</a> shows every limit, what was spent and your approvals.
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
      <section data-testid="ai-sent" aria-labelledby="ai-sent-heading">
        <h3 id="ai-sent-heading">What was sent</h3>
        {sent.ok ? (
          showText || sent.view.promptText === null ? (
            <SentText view={sent.view} />
          ) : (
            <details>
              <summary>
                The same text as the preview above: {sent.view.promptText.length} characters
              </summary>
              <SentText view={sent.view} />
            </details>
          )
        ) : (
          <ProblemNotice problem={sent.problem} title="What was sent could not be read just now." />
        )}
        <p className="hint">
          <a href={sentHref} data-testid="ai-sent-link">What was sent, on its own page</a>, with when, to which provider and model, and how POII asked.
        </p>
      </section>
      <p className="row">
        <a href={aiPageHref(sourceId, startChar !== undefined && endChar !== undefined ? { start: startChar, end: endChar } : {})}>Find decisions again</a>
        <a href={`/sources/${encodeURIComponent(sourceId)}`}>Back to the source</a>
      </p>
    </section>
  );
}
