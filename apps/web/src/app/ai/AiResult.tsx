// #13 AI: what a reply shows, in every mode (ADR-0019 §5, "With the reply"): the candidates, each "Drafted by AI" and
// awaiting review (AI output is a candidate until a person confirms it), the cost with the approval's part under an
// approval (ADR-0015 §11, ADR-0019 §7), and what was sent (ADR-0019 §6). Rendered by AiSendForm ("Ask every time") and
// AiRunForm ("Ask once", "Standing approval").
//
// ADR-0018 §6: a reply that used a stored answer sent nothing and spent nothing. Its cost says so, with the day the
// answer was made; it names the suggestions left out because a person rejected them before; and "What was sent" is the
// request that made the answer. Its drafts are candidates like any other.
import type { ReactNode } from 'react';
import type { AiExecuteResponse } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import { pricesAsOf, providerLabel, replyCostLines, tierLabel } from '@/lib/ai-spending';
import { formatDay, formatTime, modelName } from '@/lib/format';
import { aiConsentModeTerms, codeTitle, labelOf } from '@/lib/labels';
import type { SentResult } from './actions';
import { aiPageHref, aiSentHref, formatUsd, leftOutWords, manualPathHref, reuseCostWords, sentPreviewId } from './logic';
import { SentText } from './SentText';

const KIND_LABEL: Record<string, string> = { fact: 'Fact', requirement: 'Requirement', decision: 'Decision', question: 'Open question' };

type Props = {
  result: AiExecuteResponse;
  sent: SentResult;
  sourceId: string;
  startChar?: number;
  endChar?: number;
  /** Under an approval, after a stored answer was used: the form to ask the provider instead ("Run again instead"). */
  runAgain?: ReactNode;
  /** "Ask every time": the page still shows the preview above the reply (not when drawn again without JavaScript). */
  textAbove?: boolean;
};

export function AiResult({ result, sent, sourceId, startChar, endChar, runAgain, textAbove = false }: Props) {
  const reuse = result.reuse;
  // A reused answer was made by an earlier request, possibly for another source with exactly the same text: its page,
  // which takes the source from the request itself (ADR-0023 §5).
  const sentHref = aiSentHref(sentPreviewId(result));
  // "Ask every time" showed the text before it went: while that preview is still above, it is the same text, so it stays
  // folded here. Drawn again without JavaScript the preview is gone (it was used), so the text shows here in full.
  const showText = result.consentMode !== 'every_request' || !textAbove;
  const span = startChar !== undefined && endChar !== undefined ? { start: startChar, end: endChar } : {};
  const leftOut = reuse ? leftOutWords(reuse.leftOutRejected) : null;
  return (
    <section
      className="card"
      data-testid="ai-result"
      data-outcome={result.outcome}
      data-mode={result.consentMode}
      data-reused={reuse ? 'true' : undefined}
      aria-live="polite"
    >
      <h2>Result</h2>
      <p className="hint" data-testid="ai-result-model" data-tier={result.tier}>
        Answered by {providerLabel(result.provider)} · {tierLabel(result.tier)} · {modelName(result.model)}
        {reuse ? <> on <time dateTime={reuse.madeAt} title={formatTime(reuse.madeAt)}>{formatDay(reuse.madeAt)}</time>, a stored answer</> : null} ·{' '}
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
      {leftOut ? (
        <p className="hint" data-testid="ai-reuse-left-out" data-count={reuse?.leftOutRejected}>
          {leftOut} A suggestion rejected from the same model on the same text does not come back.
        </p>
      ) : null}
      {result.consentMode !== 'every_request' ? (
        <p className="hint" data-testid="ai-result-approval-note">
          {reuse
            ? 'Nothing was sent under your approval, and nothing counted against its limit. '
            : 'Your approval let POII send without asking again. '}
          It confirms nothing: every draft waits for a person to confirm it.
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
      {reuse ? (
        <>
          <h3>What it cost</h3>
          <div className="notice ok" data-testid="ai-cost" data-reuse={reuse.resultId}>
            <p>
              <strong>{reuseCostWords(reuse)}</strong>
            </p>
            <p className="hint" data-testid="ai-cost-then">
              The answer cost {reuse.costBasis === 'estimate' ? 'at most ' : ''}
              {formatUsd(reuse.costThenUsd)} when it was made ({pricesAsOf(reuse.priceVersion)}). Using it counted nothing against
              today&apos;s or this month&apos;s limit{result.consentMode !== 'every_request' ? ', nor against your approval’s own' : ''}.
            </p>
          </div>
          {runAgain ?? (
            <p className="hint" data-testid="ai-run-again-hint">
              To ask {providerLabel(result.provider)} for a new answer, at the usual price,{' '}
              <a href={aiPageHref(sourceId, span)}>prepare a new preview</a> and choose Run again.
            </p>
          )}
        </>
      ) : result.cost ? (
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
            ? ` from the provider's reported usage (${result.usage.inputTokens?.toLocaleString('en-US') ?? '?'} input${
              result.usage.cacheReadTokens ? `, ${result.usage.cacheReadTokens.toLocaleString('en-US')} of them read from the cache` : ''
            }, ${result.usage.outputTokens?.toLocaleString('en-US') ?? '?'} output tokens).`
            : ` (no usage reported; ${result.usage.costUsd > 0 ? 'the reserved estimate is counted' : 'nothing was billed'}).`}{' '}
          The totals could not be read just now: <a href="/settings/ai">AI spending</a> shows them.
        </p>
      )}
      <section data-testid="ai-sent" aria-labelledby="ai-sent-heading">
        <h3 id="ai-sent-heading">What was sent</h3>
        {reuse ? (
          <p data-testid="ai-sent-reuse">
            Nothing was sent this time. The stored answer was made from this text, sent on{' '}
            <time dateTime={reuse.madeAt} title={formatTime(reuse.madeAt)}>{formatDay(reuse.madeAt)}</time>.
          </p>
        ) : null}
        {sent.ok ? (
          showText || sent.view.promptText === null ? (
            <SentText view={sent.view} />
          ) : (
            <details>
              <summary>
                The same text as the preview above: {sent.view.promptText.length.toLocaleString('en-US')} characters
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
        <a href={aiPageHref(sourceId, span)}>Find decisions again</a>
        <a href={`/sources/${encodeURIComponent(sourceId)}`}>Back to the source</a>
      </p>
    </section>
  );
}
