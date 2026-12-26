// ADR-0021 §10: what one organising reply shows ("Ask every time"): how many suggestions it stored, each waiting for a
// person to confirm or reject it (AI output is a candidate until a person confirms it: nothing is labelled, created or
// filed before), what POII's checks left out, the cost (ADR-0015 §11), what was sent (ADR-0019 §6), and the next part
// when the source has more to send. A stored answer used again (ADR-0018 §6) says that nothing was sent and nothing
// spent, and shows what its own request sent when it was made. Rendered by OrganiseSendForm.
import type { AiExecuteResponse } from '@poii/contracts';
import { aiSentHref, reuseCostWords, sentPreviewId } from '@/app/ai/logic';
import { SentText } from '@/app/ai/SentText';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { formatUsd, pricesAsOf, providerLabel, replyCostLines, tierLabel } from '@/lib/ai-spending';
import { formatDay, formatTime } from '@/lib/format';
import { aiTaskTerms, codeTitle, labelOf } from '@/lib/labels';
import { previewOrganiseAction, type OrganiseSentResult } from './actions';
import { nextPart, organiseHref, replyWords, scopeLabel } from './logic';
import styles from './organise.module.css';

type Props = {
  result: AiExecuteResponse;
  sent: OrganiseSentResult;
  sourceId: string;
  /** The preview is still drawn above the reply (not when the page is drawn again without JavaScript). */
  textAbove?: boolean;
};

export function OrganiseResult({ result, sent, sourceId, textAbove = false }: Props) {
  const reply = result.organise;
  const reuse = result.reuse;
  const next = reply ? nextPart(reply) : null;
  // "What was sent" has its own address, named by the request alone: a stored answer made by an earlier request,
  // possibly for another source with exactly the same text, opens that request's page.
  const sentHref = aiSentHref(sentPreviewId(result));
  const name = providerLabel(result.provider);
  // While the preview is above, what was sent is the same text, so it stays folded here; otherwise it shows in full.
  const showText = !textAbove || !!reuse;
  return (
    <section className={`card ${styles.result}`} data-testid="organise-result" data-outcome={result.outcome} data-reused={reuse ? 'true' : undefined} aria-live="polite">
      <h2>Result</h2>
      <p className="hint" data-testid="organise-result-model" data-tier={result.tier}>
        <span data-code={result.task} title={codeTitle(aiTaskTerms, result.task)}>{labelOf(aiTaskTerms, result.task)}</span> · answered by {name} ·{' '}
        {tierLabel(result.tier)} · <span className="mono">{result.model}</span>
        {reuse ? <> on <time dateTime={reuse.madeAt} title={formatTime(reuse.madeAt)}>{formatDay(reuse.madeAt)}</time>, a stored answer</> : null}
        {reply ? <> · part {reply.part} of {reply.parts} · {scopeLabel(reply.scope)}</> : null}
      </p>
      {reply ? (
        <p data-testid="organise-result-counts" data-suggestions={reply.suggestions.length}>
          {replyWords(reply)}.
        </p>
      ) : null}
      <p className="hint">
        Nothing is labelled, created or filed until a person confirms a suggestion; a rejected one is not suggested again.{' '}
        <a href={`/sources/${encodeURIComponent(sourceId)}`}>The source</a> keeps its labels, projects and folders as they are.
      </p>
      {reply && reply.suggestions.length ? (
        <p>
          <a className="button secondary" href={`/suggestions?source=${encodeURIComponent(sourceId)}`} data-testid="organise-result-decide">
            Confirm or reject the suggestions
          </a>
        </p>
      ) : null}
      {result.outcome === 'out_of_credit' ? (
        <p className="notice warn" role="status" data-testid="organise-out-of-credit">
          <strong>The AI provider has no credit left, so nothing was suggested and nothing was charged.</strong> Labelling and filing
          by hand work as usual.
        </p>
      ) : null}
      {result.errors.length ? (
        <div className="notice warn" role="status" data-code={result.outcome}>
          <strong>{result.outcome === 'ok' ? 'Some items of the answer were left out:' : 'The provider’s answer could not be used. Its passages stay new, and nothing was suggested.'}</strong>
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
          <div className="notice ok" data-testid="organise-cost" data-reuse={reuse.resultId}>
            <p>
              <strong>{reuseCostWords(reuse)}</strong>
            </p>
            <p className="hint" data-testid="organise-cost-then">
              The answer cost {reuse.costBasis === 'estimate' ? 'at most ' : ''}
              {formatUsd(reuse.costThenUsd)} when it was made ({pricesAsOf(reuse.priceVersion)}). Using it counted nothing against
              today&apos;s or this month&apos;s limit.
            </p>
          </div>
        </>
      ) : result.cost ? (
        <>
          <h3>What it cost</h3>
          <dl className="meta" data-testid="organise-cost" data-basis={result.cost.basis}>
            {replyCostLines(result.cost, result.provider, result.usage).map(line => (
              <div key={line.id} data-testid={`organise-cost-${line.id}`}>
                <dt>{line.label}</dt>
                <dd>{line.value}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        <p className="hint" data-testid="organise-cost">
          Cost {formatUsd(result.usage.costUsd)}. The totals could not be read just now: <a href="/settings/ai">AI spending</a> shows them.
        </p>
      )}
      <section data-testid="organise-sent" aria-labelledby="organise-sent-heading">
        <h3 id="organise-sent-heading">What was sent</h3>
        {reuse ? (
          <p data-testid="organise-sent-reuse">
            Nothing was sent this time. The stored answer was made from this text, sent on{' '}
            <time dateTime={reuse.madeAt} title={formatTime(reuse.madeAt)}>{formatDay(reuse.madeAt)}</time>.
          </p>
        ) : null}
        {sent.ok ? (
          showText || sent.view.promptText === null ? (
            <SentText view={sent.view} />
          ) : (
            <details>
              <summary className="fold">The same text as the preview above: {sent.view.promptText.length} characters</summary>
              <SentText view={sent.view} />
            </details>
          )
        ) : (
          <ProblemNotice problem={sent.problem} title="What was sent could not be read just now." />
        )}
        <p className="hint">
          <a href={sentHref} data-testid="organise-sent-link">What was sent, on its own page</a>, with when, to which provider and model.
        </p>
      </section>
      {next ? (
        <ActionForm action={previewOrganiseAction} aria-label="Prepare the next part" testId="organise-next-part">
          <input type="hidden" name="sourceId" value={sourceId} />
          <input type="hidden" name="provider" value={result.provider} />
          <input type="hidden" name="tier" value={result.tier} />
          <input type="hidden" name="scope" value={next.scope} />
          <input type="hidden" name="part" value={next.part} />
          <p>This source has more to send. Nothing is sent until you see the next preview and press Send.</p>
          <SubmitButton>Prepare the next part</SubmitButton>
        </ActionForm>
      ) : null}
      <p className="row">
        <a className="link" href={organiseHref({ source: sourceId })}>Organise again</a>
        <a className="link" href={`/sources/${encodeURIComponent(sourceId)}`}>Back to the source</a>
      </p>
    </section>
  );
}
