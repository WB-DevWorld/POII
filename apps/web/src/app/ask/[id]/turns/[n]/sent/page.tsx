// ADR-0019 §6 and ADR-0020 §3: "What was sent" for one question of a chat. The API rebuilds the whole request (the
// instructions and every message, history included) and gives it only when its sha256 matches what was sent and
// nothing in it is never send to AI now, all or nothing; otherwise the page says why and shows only what the ledger
// keeps. A withheld answer in its history is never shown here. Capability `read`; it answers with AI off too.
//
// ADR-0023 §5: "What was sent" for a question of a chat, drawn as the one for any request is (app/ai/sent): what came
// back and the way to the answer, the request, then its text, each a card. The chat's evidence panel shows the same
// under "What was sent". ADR-0023 §6: the sha256, the length, the request id, the model id and the codes are under
// "Technical details"; the page ends with "Back to the chat" and "Your AI approvals".
//
// ADR-0024 §11: a question of "Work with a model" shows every step (its figures and what its request added), the list
// of reads and the first request whole (components/ai/AskWorkSent.tsx).
import type { Metadata } from 'next';
import type { AiSentView, AiUsageResponse, ChatDetail, ChatTurnView } from '@poii/contracts';
import { AskRequest } from '@/components/ai/AskRequest';
import { AskWorkSent } from '@/components/ai/AskWorkSent';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { leftNowWords, outcomeLead, requestNote, unavailableWords } from '@/app/ai/logic';
import { sentTechnicalRows } from '@/app/ai/SentText';
import { chatHref, isId, turnAnchor, turnPageBefore, turnParam } from '@/lib/ai-ask';
import { formatUsd, providerLabel, tierLabel } from '@/lib/ai-spending';
import { apiTry, query } from '@/lib/api';
import { frameCall } from '@/lib/frame';
import { formatTime, modelName } from '@/lib/format';
import { aiConsentModeTerms, aiCostBasisTerms, aiOutcomeTerms, aiSentUnavailableTerms, aiTaskTerms, aiTierTerms, codeTitle, labelOf } from '@/lib/labels';
import c from '@/app/ai/ai.module.css';

export const metadata: Metadata = { title: 'What was sent' };

type Params = Promise<{ id: string; n: string }>;

export default async function TurnSentPage({ params }: { params: Params }) {
  const { id, n } = await params;
  const turnNo = turnParam(n);
  const valid = isId(id) && turnNo !== null;
  const [chat, turn, frame] = await Promise.all([
    valid ? apiTry<ChatDetail>(`/v1/chats/${encodeURIComponent(id)}${query({ limit: 1 })}`) : null,
    valid ? apiTry<ChatTurnView>(`/v1/chats/${encodeURIComponent(id)}/turns/${turnNo}`) : null,
    frameCall(),
  ]);
  // Back to the page that shows this turn: an earlier one keeps its `before` ("Earlier questions").
  const back = valid ? chatHref(id, { before: chat?.ok ? turnPageBefore(turnNo, chat.data.turnCount) : undefined }, turnAnchor(turnNo)) : '/ask';
  const crumbs = (
    <p className="crumbs">
      <a href="/ask">Ask POII</a> / {chat?.ok ? <a href={back}>{chat.data.title}</a> : <span>A chat</span>} / <span>What was sent</span>
    </p>
  );
  const previewId = turn?.ok ? turn.data.previewId : null;
  const [sent, usage] = await Promise.all([
    previewId ? apiTry<AiSentView>(`/v1/ai/sent/${encodeURIComponent(previewId)}`) : null,
    // The spending left comes with the menu's own call when it is there (lib/frame).
    !previewId ? null : frame?.ok && frame.data.aiUsage ? ({ ok: true, data: frame.data.aiUsage } as const) : apiTry<AiUsageResponse>('/v1/ai/usage'),
  ]);

  if (!sent?.ok) {
    return (
      <section className={c.check} data-testid="ask-sent-page">
        {crumbs}
        <h1>What was sent</h1>
        {turn && !turn.ok ? (
          <ProblemNotice problem={turn.problem} title="The question could not be loaded." />
        ) : sent && !sent.ok && sent.problem.status !== 404 ? (
          <ProblemNotice problem={sent.problem} title="What was sent could not be loaded." />
        ) : (
          <p className="notice" role="status" data-testid="ask-sent-nothing">
            Nothing was sent to an AI provider for this question.
          </p>
        )}
        <p>
          <a href={back}>Back to the chat</a> · <a href="/settings/ai">AI spending</a>
        </p>
      </section>
    );
  }

  const view = sent.data;
  // A request belongs to one chat: under another chat's address it is not shown, so a link never misleads.
  if (view.sourceId && view.sourceId !== id) {
    return (
      <section className={c.check} data-testid="ask-sent-page">
        {crumbs}
        <h1>What was sent</h1>
        <p className="notice danger" role="alert" data-testid="ask-sent-mismatch">
          This request belongs to another chat or source, so it is not shown here.
        </p>
      </section>
    );
  }

  const lead = outcomeLead(view.task, view.outcome);
  const left = leftNowWords(usage?.ok ? usage.data : null, view.provider);
  const technical = <TechnicalDetails rows={sentTechnicalRows(view, 'ask-sent-proof')} testId="ask-sent-technical" />;
  // Under the request, and under a work question's steps (ADR-0024 §11), which take the request's place.
  const neverShown = (
    <p className="hint">
      Material marked never send to AI, and answers withheld because of it, are never shown here: if something this request carried is
      marked so later, this page stops showing the text and says why.
    </p>
  );
  return (
    <section className={c.check} data-testid="ask-sent-page">
      {crumbs}
      <h1>What was sent</h1>
      <p className="lede">
        Exactly what one question of this chat sent to an AI provider, history included, shown only when it matches what was sent, byte for byte.
      </p>
      <section className={`card ${c.part}`} aria-label="What came back" data-testid="ask-sent-outcome" data-code={view.outcome ?? undefined}>
        <div className={c.outcome}>
          <p>
            <strong>{lead.headline}</strong> <span className={c.after}>{lead.after}</span>
          </p>
          {view.outcome === 'ok' ? (
            <a className="button secondary" href={back}>
              Read the answer
            </a>
          ) : null}
        </div>
      </section>
      <section className={`card ${c.part}`} aria-labelledby="ask-sent-request-heading">
      <h2 id="ask-sent-request-heading">The request</h2>
      <dl className={c.rows} data-testid="ask-sent-facts">
        <div>
          <dt>When</dt>
          <dd>{formatTime(view.sentAt)}</dd>
        </div>
        <div>
          <dt>To which model</dt>
          <dd data-testid="ask-sent-model">
            {providerLabel(view.provider)}
            {view.tier ? <> · <span data-code={view.tier} title={codeTitle(aiTierTerms, view.tier)}>{tierLabel(view.tier)}</span></> : null} · {modelName(view.model)}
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
          <dd data-testid="ask-sent-mode" data-code={view.consentMode}>
            <span title={codeTitle(aiConsentModeTerms, view.consentMode)}>{labelOf(aiConsentModeTerms, view.consentMode)}</span>
            {view.consentId ? (
              <>
                {' '}
                · <a href={`/settings/ai/approvals/${encodeURIComponent(view.consentId)}`}>the approval it was sent under</a>
              </>
            ) : null}
          </dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd data-testid="ask-sent-cost">
            {view.costUsd !== null ? <span className={c.figure}>{formatUsd(view.costUsd)}</span> : '—'}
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
        <div>
          <dt>Left now</dt>
          <dd data-testid="ask-sent-left">
            {left ? `${left}.` : <><a href="/settings/ai">AI spending</a> shows what is left.</>}
          </dd>
        </div>
      </dl>
      </section>

      {view.work ? (
      <section className={`card ${c.part}`} aria-labelledby="ask-sent-work-steps" data-testid="ask-sent-work">
        <AskWorkSent work={view.work} view={view} idPrefix="ask-sent-work" />
        {neverShown}
      </section>
      ) : (
      <section className={`card ${c.part}`} aria-labelledby="ask-sent-text-heading">
      <h2 id="ask-sent-text-heading">The whole request</h2>
      {view.system && view.messages ? (
        <>
          <AskRequest system={view.system} messages={view.messages} tense="was sent" />
          <p className="hint">{requestNote(view.maxOutputTokens)}</p>
        </>
      ) : (
        <div className="notice warn" role="status" data-testid="ask-sent-unavailable" data-code={view.unavailableReason ?? undefined}>
          <strong title={codeTitle(aiSentUnavailableTerms, view.unavailableReason)}>{labelOf(aiSentUnavailableTerms, view.unavailableReason) || 'Not shown'}.</strong>{' '}
          {unavailableWords(view)}
        </div>
      )}
      {neverShown}
      {technical}
      </section>
      )}
      <p className={c.ends}>
        <a className="button secondary" href={back}>
          Back to the chat
        </a>
        <a href="/settings/ai#approvals">Your AI approvals</a>
      </p>
    </section>
  );
}
