// ADR-0019 §6: "What was sent", on its own page, linked from every reply and from each use of an approval. It shows when,
// to which provider, model and tier, how POII asked and under which approval, and the exact text of the single message,
// with the note that the request carried nothing else but the fixed answer format, the model name and the output
// limit. The API rebuilds the text and gives it only when its sha256 matches and nothing in it is never send to AI now;
// otherwise the page says why and shows only what the ledger keeps. Capability `read`; it answers with AI off too.
// Never kept offline (ADR-0019 §6): the service worker keeps only sources and records.
//
// ADR-0023 §5: the fold of `/sources/[id]/ai/sent/[previewId]`, which now leads here. The address names the request
// alone and the page takes its source from the request, so a request is never shown under another source's name. A
// question of an Ask POII chat shows its whole request, the instructions and every message (ADR-0020 §3), as the
// chat's own "What was sent" does. A question of "Work with a model" (ADR-0024 §11) shows every step, the list of
// reads and the first request whole (components/ai/AskWorkSent.tsx).
//
// The New look (ADR-0023 §6, its choice 16): the page opens with what came back and the way to review it; then the
// request in rows, the part of the file in the words of its reading layout and what is left now; then the text. The
// sha256, the length, the request id, the model id, the offsets and the codes are under "Technical details". The
// crumbs lead to the file in the Reader and to the page the request was made from ("Find decisions in this file",
// or "Organise with AI" for organising); "Back to the file" ends the page.
import type { Metadata } from 'next';
import type { AiSentView, AiUsageResponse, ReadingView, SourceDetail } from '@poii/contracts';
import { AskRequest } from '@/components/ai/AskRequest';
import { AskWorkSent } from '@/components/ai/AskWorkSent';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { formatUsd, providerLabel, tierLabel } from '@/lib/ai-spending';
import { apiTry, query } from '@/lib/api';
import { formatTime, modelName } from '@/lib/format';
import { aiConsentModeTerms, aiCostBasisTerms, aiOutcomeTerms, aiTaskTerms, aiTierTerms, codeTitle, labelOf } from '@/lib/labels';
import styles from '../../ai.module.css';
import { aiPageHref, capitalised, contextWords, leftNowWords, outcomeLead, partWords, requestNote } from '../../logic';
import { organiseHref } from '../../organise/logic';
import { SentText, sentTechnicalRows } from '../../SentText';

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
          <a href="/settings/ai">AI spending</a> / <span>What was sent</span>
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
  const chat = view.task === 'ask' || view.task === 'work';
  const file = view.sourceId && !chat ? view.sourceId : null;
  // The source the request was made for, when the text is shown (the API names it only then): for a file its reading
  // layout at the revision that was sent, so the part can be said in messages; for a chat the chat itself.
  const [reading, detail, usage] = await Promise.all([
    file ? apiTry<ReadingView>(`/v1/sources/${encodeURIComponent(file)}/reading${query({ revisionId: view.revisionId })}`) : null,
    view.sourceId && chat ? apiTry<SourceDetail>(`/v1/sources/${encodeURIComponent(view.sourceId)}`) : null,
    apiTry<AiUsageResponse>('/v1/ai/usage'),
  ]);
  const title = reading?.ok ? reading.data.source.title : detail?.ok ? detail.data.title : null;
  const reader = file ? `/sources/${encodeURIComponent(file)}/read` : null;
  const chatHref = view.sourceId && chat ? `/ask/${encodeURIComponent(view.sourceId)}` : null;
  // The page a file's request was made from follows its task: organising (ADR-0021) or finding decisions.
  const from = file
    ? view.task === 'organise'
      ? { href: organiseHref({ source: file }), words: 'Organise with AI' }
      : { href: aiPageHref(file), words: 'Find decisions in this file' }
    : null;
  const crumbs = (
    <p className="crumbs">
      {file ? (
        <>
          {title && reader ? <a href={reader}>{title}</a> : <span>A file</span>} / <a href={from?.href} data-testid="ai-sent-task-crumb">{from?.words}</a> /{' '}
          <span>What was sent</span>
        </>
      ) : chatHref ? (
        <>
          <a href="/ask">Ask POII</a> / {title ? <a href={chatHref}>{title}</a> : <span>A chat</span>} / <span>What was sent</span>
        </>
      ) : (
        <>
          <a href="/settings/ai">AI spending</a> / <span>What was sent</span>
        </>
      )}
    </p>
  );
  const whole = !!(view.system && view.messages);
  const laterNote = (
    <p className="hint">
      If {chat ? 'something this request carried' : 'the file, or a record in it,'} is later marked never send to AI, this page stops showing the text and says why.
    </p>
  );
  const lead = outcomeLead(view.task, view.outcome);
  const left = leftNowWords(usage.ok ? usage.data : null, view.provider);
  const part = view.startChar !== null && view.endChar !== null && !chat
    ? capitalised(partWords(
      { start: view.startChar, end: view.endChar },
      reading?.ok ? reading.data.revision.contentText.length : Number.POSITIVE_INFINITY,
      reading?.ok ? reading.data.layout : null,
    ))
    : null;

  return (
    <section className={styles.check} data-testid="ai-sent-page" data-found="true">
      {crumbs}
      <h1>What was sent</h1>
      <p className="lede">Exactly what one request sent to an AI provider, shown only when it matches what was sent, byte for byte.</p>

      <section className={`card ${styles.part}`} aria-label="What came back" data-testid="ai-sent-outcome" data-code={view.outcome ?? undefined}>
        <div className={styles.outcome}>
          <p>
            <strong>{lead.headline}</strong> <span className={styles.after}>{lead.after}</span>
          </p>
          {lead.review ? (
            <a className="button" href={lead.review.href} data-testid="ai-sent-review">
              {lead.review.words}
            </a>
          ) : chatHref && view.outcome === 'ok' ? (
            <a className="button secondary" href={chatHref}>
              Read the answer in the chat
            </a>
          ) : null}
        </div>
      </section>

      <section className={`card ${styles.part}`} aria-labelledby="ai-sent-request-heading">
        <h2 id="ai-sent-request-heading">The request</h2>
        <dl className={styles.rows} data-testid="ai-sent-facts">
          <div>
            <dt>When</dt>
            <dd data-testid="ai-sent-when">{formatTime(view.sentAt)}</dd>
          </div>
          <div>
            <dt>To which model</dt>
            <dd data-testid="ai-sent-model" data-tier={view.tier ?? undefined}>
              {providerLabel(view.provider)}
              {view.tier ? (
                <>
                  {' '}
                  · <span data-code={view.tier} title={codeTitle(aiTierTerms, view.tier)}>{tierLabel(view.tier)}</span>
                </>
              ) : null}{' '}
              · {modelName(view.model)}
            </dd>
          </div>
          {view.task ? (
            <div>
              <dt>What for</dt>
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
              {view.costUsd !== null ? <span className={styles.figure}>{formatUsd(view.costUsd)}</span> : '—'}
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
              <dd>
                <span className={`tag${view.outcome === 'ok' ? ' ok' : ''}`} data-code={view.outcome} title={codeTitle(aiOutcomeTerms, view.outcome)}>
                  {labelOf(aiOutcomeTerms, view.outcome)}
                </span>
              </dd>
            </div>
          ) : null}
          {part ? (
            <div>
              <dt>Which part</dt>
              <dd data-testid="ai-sent-part">
                {part}
                {contextWords(view.recordIds.length)}.
              </dd>
            </div>
          ) : null}
          <div>
            <dt>Left now</dt>
            <dd data-testid="ai-sent-left">
              {left ? `${left}.` : <><a href="/settings/ai">AI spending</a> shows what is left.</>}
            </dd>
          </div>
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
            <AskRequest system={view.system!} messages={view.messages!} tense="was sent" />
            <p className="hint">{requestNote(view.maxOutputTokens)}</p>
            {laterNote}
            <TechnicalDetails rows={sentTechnicalRows(view)} testId="ai-sent-technical" />
          </>
        ) : (
          <SentText view={view} note={laterNote} />
        )}
      </section>
      )}
      <p className={styles.ends}>
        {file && reader ? (
          <a className="button secondary" href={reader}>
            Back to the file
          </a>
        ) : chatHref ? (
          <a className="button secondary" href={chatHref}>
            Back to the chat
          </a>
        ) : null}
        <a href="/settings/ai#approvals">Your AI approvals</a>
      </p>
    </section>
  );
}
