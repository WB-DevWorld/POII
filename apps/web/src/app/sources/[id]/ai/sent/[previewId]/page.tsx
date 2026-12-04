// ADR-0019 §6: "What was sent", on its own page, linked from every reply and from each use of an approval. It shows when,
// to which provider, model and tier, how POII asked and under which approval, and the exact text of the single message
// with its sha256 and length, with the note that the request carried nothing else but the fixed answer format, the
// model name and the output limit. The API rebuilds the text and gives it only when its sha256 matches and nothing in
// it is never send to AI now; otherwise the page says why and shows only what the ledger keeps. Capability `read`;
// it answers with AI off too. Never kept offline (ADR-0019 §6): the service worker keeps only sources and records.
import type { Metadata } from 'next';
import type { AiSentView, SourceDetail } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import { formatUsd, providerLabel, tierLabel } from '@/lib/ai-spending';
import { apiTry } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { aiConsentModeTerms, aiCostBasisTerms, aiOutcomeTerms, aiTaskTerms, aiTierTerms, codeTitle, labelOf } from '@/lib/labels';
import { SentText } from '../../SentText';

export const metadata: Metadata = { title: 'What was sent to AI' };

type Params = Promise<{ id: string; previewId: string }>;

export default async function SentPage({ params }: { params: Params }) {
  const { id, previewId } = await params;
  const [sent, detail] = await Promise.all([
    apiTry<AiSentView>(`/v1/ai/sent/${encodeURIComponent(previewId)}`),
    apiTry<SourceDetail>(`/v1/sources/${encodeURIComponent(id)}`),
  ]);
  const sourceHref = `/sources/${encodeURIComponent(id)}`;
  const crumbs = (
    <p className="crumbs">
      <a href="/sources">Sources</a> / {detail.ok ? <a href={sourceHref}>{detail.data.title}</a> : <span>A source</span>} /{' '}
      {detail.ok ? <a href={`${sourceHref}/ai`}>Draft records with AI</a> : <span>Draft records with AI</span>}
    </p>
  );

  if (!sent.ok) {
    return (
      <section>
        {crumbs}
        <h1>What was sent to AI</h1>
        <ProblemNotice
          problem={sent.problem}
          title={sent.problem.status === 404 ? 'Nothing was sent to an AI provider with this request.' : 'What was sent could not be loaded.'}
        />
        <p>
          <a href="/settings/ai">AI spending</a> lists what was spent and your approvals.
        </p>
      </section>
    );
  }

  const view = sent.data;
  // A request belongs to one source: under another source's address it is not shown, so a link never misleads.
  if (view.sourceId && view.sourceId !== id) {
    return (
      <section>
        {crumbs}
        <h1>What was sent to AI</h1>
        <p className="notice danger" role="alert" data-testid="ai-sent-mismatch">
          This request belongs to another source, so it is not shown here.{' '}
          <a href={`/sources/${encodeURIComponent(view.sourceId)}/ai/sent/${encodeURIComponent(view.previewId)}`}>Open it under its own source</a>.
        </p>
      </section>
    );
  }

  return (
    <section data-testid="ai-sent-page">
      {crumbs}
      <h1>What was sent to AI</h1>
      <p className="lede">
        Exactly the text one request sent to an AI provider, rebuilt from what POII keeps and shown only when it matches what was
        sent, byte for byte. Material marked never send to AI is never shown here.
      </p>
      <dl className="meta" data-testid="ai-sent-facts">
        <div>
          <dt>When</dt>
          <dd data-testid="ai-sent-when">{formatTime(view.sentAt)}</dd>
        </div>
        <div>
          <dt>Provider and model</dt>
          <dd data-testid="ai-sent-model" data-tier={view.tier ?? undefined}>
            {providerLabel(view.provider)}
            {view.tier ? (
              <>
                {' '}
                · <span data-code={view.tier} title={codeTitle(aiTierTerms, view.tier)}>{tierLabel(view.tier)}</span>
              </>
            ) : null}{' '}
            · <span className="mono">{view.model}</span>
          </dd>
        </div>
        {view.task ? (
          <div>
            <dt>Task</dt>
            <dd data-code={view.task} title={codeTitle(aiTaskTerms, view.task)}>{labelOf(aiTaskTerms, view.task)}</dd>
          </div>
        ) : null}
        <div>
          <dt>How POII asked</dt>
          <dd data-testid="ai-sent-mode" data-code={view.consentMode}>
            <span title={codeTitle(aiConsentModeTerms, view.consentMode)}>{labelOf(aiConsentModeTerms, view.consentMode)}</span>
            {view.consentId ? (
              <>
                {' '}
                · <a href={`/settings/ai/approvals/${encodeURIComponent(view.consentId)}`} data-testid="ai-sent-consent">the approval it was sent under</a>
              </>
            ) : null}
          </dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd data-testid="ai-sent-cost">
            {view.costUsd !== null ? formatUsd(view.costUsd) : '—'}
            {view.basis ? (
              <span className="hint" data-code={view.basis} title={codeTitle(aiCostBasisTerms, view.basis)}>
                {' '}
                ({labelOf(aiCostBasisTerms, view.basis).toLowerCase()})
              </span>
            ) : null}
          </dd>
        </div>
        {view.outcome ? (
          <div>
            <dt>Answer</dt>
            <dd data-code={view.outcome} title={codeTitle(aiOutcomeTerms, view.outcome)}>{labelOf(aiOutcomeTerms, view.outcome)}</dd>
          </div>
        ) : null}
        {view.startChar !== null && view.endChar !== null ? (
          <div>
            <dt>Part of the source</dt>
            <dd>
              characters {view.startChar}–{view.endChar}
              {view.recordIds.length ? `, with ${view.recordIds.length} record${view.recordIds.length === 1 ? '' : 's'} as context` : ''}
            </dd>
          </div>
        ) : null}
      </dl>
      <h2>The text</h2>
      <SentText view={view} />
      <p className="hint">
        <a href={`${sourceHref}/ai`}>Draft records with AI</a> · <a href="/settings/ai#approvals">Your AI approvals</a>
      </p>
    </section>
  );
}
