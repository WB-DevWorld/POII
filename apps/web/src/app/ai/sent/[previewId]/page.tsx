// ADR-0019 §6: "What was sent", on its own page, linked from every reply and from each use of an approval. It shows when,
// to which provider, model and tier, how POII asked and under which approval, and the exact text of the single message
// with its sha256 and length, with the note that the request carried nothing else but the fixed answer format, the
// model name and the output limit. The API rebuilds the text and gives it only when its sha256 matches and nothing in
// it is never send to AI now; otherwise the page says why and shows only what the ledger keeps. Capability `read`;
// it answers with AI off too. Never kept offline (ADR-0019 §6): the service worker keeps only sources and records.
//
// ADR-0023 §5: the fold of `/sources/[id]/ai/sent/[previewId]`, which now leads here. The address names the request
// alone and the page takes its source from the request, so a request is never shown under another source's name. A
// question of an Ask POII chat shows its whole request, the instructions and every message (ADR-0020 §3), as the
// chat's own "What was sent" does. A question of "Work with a model" (ADR-0024 §11) shows every step, the list of
// reads and the first request whole (components/ai/AskWorkSent.tsx).
import type { Metadata } from 'next';
import type { AiSentView, SourceDetail } from '@poii/contracts';
import { AskRequest } from '@/components/ai/AskRequest';
import { AskWorkSent } from '@/components/ai/AskWorkSent';
import { ProblemNotice } from '@/components/ProblemNotice';
import { formatUsd, providerLabel, tierLabel } from '@/lib/ai-spending';
import { apiTry } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { aiConsentModeTerms, aiCostBasisTerms, aiOutcomeTerms, aiTaskTerms, aiTierTerms, codeTitle, labelOf } from '@/lib/labels';
import styles from '../../ai.module.css';
import { aiPageHref, requestNote } from '../../logic';
import { SentText } from '../../SentText';

export const metadata: Metadata = { title: 'What was sent' };

type Params = Promise<{ previewId: string }>;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function SentPage({ params }: { params: Params }) {
  const { previewId } = await params;
  const sent = ID.test(previewId) ? await apiTry<AiSentView>(`/v1/ai/sent/${encodeURIComponent(previewId)}`) : null;

  if (!sent?.ok) {
    return (
      <section className={styles.check} data-testid="ai-sent-page" data-found="false">
        <p className="crumbs">
          <a href="/settings/ai">AI spending</a>
        </p>
        <h1>What was sent</h1>
        {sent && sent.problem.status !== 404 ? (
          <ProblemNotice problem={sent.problem} title="What was sent could not be loaded." />
        ) : (
          <p className="notice warn" role="status" data-testid="ai-sent-nothing">
            Nothing was sent to an AI provider with this request.
          </p>
        )}
        <p>
          <a href="/settings/ai">AI spending</a> lists what was spent and your approvals.
        </p>
      </section>
    );
  }

  const view = sent.data;
  // The source the request was made for, when the text is shown (the API names it only then): the page it came from.
  const detail = view.sourceId ? await apiTry<SourceDetail>(`/v1/sources/${encodeURIComponent(view.sourceId)}`) : null;
  const chat = view.task === 'ask' || view.task === 'work';
  const title = detail?.ok ? detail.data.title : null;
  const from = view.sourceId
    ? chat
      ? { href: `/ask/${encodeURIComponent(view.sourceId)}`, words: 'Back to the chat' }
      : { href: aiPageHref(view.sourceId), words: 'Find decisions in this file' }
    : null;
  const crumbs = (
    <p className="crumbs">
      {view.sourceId ? (
        chat ? (
          <>
            <a href="/ask">Ask POII</a> / {title && from ? <a href={from.href}>{title}</a> : <span>A chat</span>}
          </>
        ) : (
          <>
            <a href="/sources">Sources</a> / {title ? <a href={`/sources/${encodeURIComponent(view.sourceId)}`}>{title}</a> : <span>A source</span>} /{' '}
            <a href={aiPageHref(view.sourceId)}>Find decisions in this file</a>
          </>
        )
      ) : (
        <a href="/settings/ai">AI spending</a>
      )}
    </p>
  );
  const whole = !!(view.system && view.messages);

  return (
    <section className={styles.check} data-testid="ai-sent-page" data-found="true">
      {crumbs}
      <h1>What was sent</h1>
      <p className="lede">
        Exactly what one request sent to an AI provider, rebuilt from what POII keeps and shown only when it matches what was sent,
        byte for byte. Material marked never send to AI is never shown here.
      </p>

      <section className={`card ${styles.part}`} aria-labelledby="ai-sent-request-heading">
        <h2 id="ai-sent-request-heading">The request</h2>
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
      </section>

      {view.work ? (
        <section className={`card ${styles.part}`} aria-labelledby="ai-sent-work-steps" data-testid="ai-sent-work">
          <AskWorkSent work={view.work} view={view} idPrefix="ai-sent-work" />
        </section>
      ) : (
      <section className={`card ${styles.part}`} aria-labelledby="ai-sent-text-heading">
        <h2 id="ai-sent-text-heading">{whole ? 'The whole request' : 'The text'}</h2>
        {whole ? (
          <>
            <p className="hint mono break" data-testid="ai-sent-proof">
              {view.promptChars !== null ? `${view.promptChars.toLocaleString('en-US')} characters · ` : ''}sha256 {view.promptSha256}
            </p>
            <AskRequest system={view.system!} messages={view.messages!} tense="was sent" />
            <p className="hint">{requestNote(view.maxOutputTokens)}</p>
          </>
        ) : (
          <SentText view={view} />
        )}
      </section>
      )}
      <p className="hint">
        {from ? (
          <>
            <a href={from.href}>{from.words}</a> ·{' '}
          </>
        ) : null}
        <a href="/settings/ai#approvals">Your AI approvals</a>
      </p>
    </section>
  );
}
