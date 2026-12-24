// ADR-0019 §5 and ADR-0020 §7, "Ask every time": the preview of one question of a chat. It shows exactly what would be
// sent (the instructions, then every message, history included), the provider and model, the estimate and what is
// left today and this month, and sends nothing until Send. The API keeps no preview's text and gives no way to read
// one back, so each visit makes a new preview (`POST /v1/chats/:id/turns/:n/preview`); Send sends the newest one, the
// one on the page. Nothing is sent by opening this page. A server page; without JavaScript Send is a form post.
//
// ADR-0023 §5 and ADR-0024 §13: this is "Check before it is sent" for a question of a chat, drawn as the one for a file
// is (app/ai/check): one sentence under the title, what will be sent and what is left, then the whole request, each a
// card, then Send docked at the foot of the window with "Find only, no AI" and the way back (the New look's choice 15).
// ADR-0023 §6: the request's length and sha256 are under "Technical details".
import type { Metadata } from 'next';
import type { AiUsageResponse, ChatDetail, ChatTurnPreviewResponse } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AskRequest } from '@/components/ai/AskRequest';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { explainAiCode } from '@/app/ai/logic';
import { frameCall } from '@/lib/frame';
import { meTry } from '@/lib/me';
import { chatHref, isId, labelCountWords, turnAnchor, turnPageBefore, turnParam } from '@/lib/ai-ask';
import { capWarning, formatUsd, pricesAsOf, providerLabel, tierLabel } from '@/lib/ai-spending';
import { apiTry, query, type Result } from '@/lib/api';
import { formatTime, modelName } from '@/lib/format';
import { aiTaskTerms, aiTierTerms, chatLeftOutTerms, codeTitle, labelOf } from '@/lib/labels';
import { sendTurnAction } from '../../../../actions';
import c from '@/app/ai/ai.module.css';

export const metadata: Metadata = { title: 'Check before it is sent' };

const TITLE = 'Check before it is sent';

type Params = Promise<{ id: string; n: string }>;

export default async function TurnPreviewPage({ params }: { params: Params }) {
  const { id, n } = await params;
  const turnNo = turnParam(n);
  const valid = isId(id) && turnNo !== null;
  // The chat, who is asking and the preview at once (owner's page budget: two rounds). Making a preview sends nothing:
  // it stores the request's sha256 and estimate, never its text, and the API refuses it for a chat that is not there.
  const [chat, me, made, frame] = await Promise.all([
    valid ? apiTry<ChatDetail>(`/v1/chats/${encodeURIComponent(id)}${query({ limit: 1 })}`) : null,
    meTry(),
    valid ? apiTry<ChatTurnPreviewResponse>(`/v1/chats/${encodeURIComponent(id)}/turns/${turnNo}/preview`, { method: 'POST' }) : null,
    frameCall(),
  ]);
  // Back to the page that shows this turn: an earlier one keeps its `before` ("Earlier questions").
  const back = valid ? chatHref(id, { before: chat?.ok ? turnPageBefore(turnNo, chat.data.turnCount) : undefined }, turnAnchor(turnNo)) : '/ask';
  const crumbs = (
    <p className="crumbs">
      <a href="/ask">Ask POII</a> / {chat?.ok ? <a href={back}>{chat.data.title}</a> : <span>A chat</span>}
    </p>
  );
  if (!valid || !chat?.ok) {
    return (
      <section className={c.check}>
        {crumbs}
        <h1>{TITLE}</h1>
        {chat && !chat.ok ? <ProblemNotice problem={chat.problem} title="The chat could not be loaded." /> : (
          <p className="notice warn" role="status">There is no such question.</p>
        )}
        <p><a href={back}>Back to the chat</a></p>
      </section>
    );
  }

  const preview = made!;
  // The spending left comes with the menu's own call when it is there (lib/frame).
  // (null there for someone who may not use AI, whom the API would refuse as well).
  const usage: Result<AiUsageResponse> | null = frame?.ok
    ? frame.data.aiUsage ? { ok: true, data: frame.data.aiUsage } : null
    : await apiTry<AiUsageResponse>('/v1/ai/usage');

  if (!preview.ok) {
    const explanation = explainAiCode(preview.problem.code);
    return (
      <section className={c.check} data-testid="ask-preview-page">
        {crumbs}
        <h1>{TITLE}</h1>
        <ProblemNotice problem={preview.problem} title="POII cannot prepare this question for sending. Nothing was sent." />
        {explanation ? <p className="hint">{explanation}</p> : null}
        <p>
          <a href={back}>Back to the chat</a>, where “Find only, no AI” still answers.
        </p>
      </section>
    );
  }

  const p = preview.data;
  const blocked = capWarning(p);
  const resets = usage?.ok ? (blocked === 'daily' ? usage.data.dayResetsAt : usage.data.monthResetsAt) : null;
  const newItems = { confirmed: 0, replaced: 0, candidate: 0, source: 0 };
  for (const item of p.items) newItems[item.label] += 1;
  const mayUseAi = me.ok && (me.data.allowed?.includes('ai_execute') ?? false);

  return (
    <section className={c.check} data-testid="ask-preview-page">
      {crumbs}
      <h1>{TITLE}</h1>
      <p className="lede">
        Exactly what POII would send to {providerLabel(p.provider)} for question {p.turnNo}, and what it may cost: nothing is sent until you press Send.
      </p>
      <section className={`card ${c.part}`} aria-labelledby="ask-preview-what-heading">
      <h2 id="ask-preview-what-heading">What will be sent</h2>
      <dl className="meta" data-testid="ask-preview-facts">
        <div>
          <dt>Task</dt>
          <dd data-code={p.task} title={codeTitle(aiTaskTerms, p.task)}>{labelOf(aiTaskTerms, p.task)}</dd>
        </div>
        <div>
          <dt>Provider and model</dt>
          <dd data-testid="ask-preview-model" data-tier={p.tier}>
            {providerLabel(p.provider)} · <span data-code={p.tier} title={codeTitle(aiTierTerms, p.tier)}>{tierLabel(p.tier)}</span> ·{' '}
            {modelName(p.model)}
            {p.tier !== p.defaultTier ? <span className="hint"> (the usual is {tierLabel(p.defaultTier)})</span> : null}
          </dd>
        </div>
        <div>
          <dt>Estimated cost (upper bound)</dt>
          <dd data-testid="ask-preview-estimate">
            {formatUsd(p.estimatedCostUsd)} · about {p.inputTokensEstimate.toLocaleString('en-US')} input tokens, at most{' '}
            {p.maxOutputTokens.toLocaleString('en-US')} output tokens · {pricesAsOf(p.priceVersion)}. It assumes nothing is read from the cache.
          </dd>
        </div>
        <div>
          <dt>Left today</dt>
          <dd data-testid="ask-preview-left-daily">{formatUsd(p.remainingDailyCapUsd)} of {formatUsd(p.dailyCapUsd)}</dd>
        </div>
        <div>
          <dt>Left this month</dt>
          <dd data-testid="ask-preview-left-monthly">{formatUsd(p.remainingCapUsd)} of {formatUsd(p.monthlyCapUsd)}</dd>
        </div>
        <div>
          <dt>What it carries</dt>
          <dd>
            {p.historyFrom > 1 ? `The chat from question ${p.historyFrom} on` : 'The whole chat'}; for this question, {labelCountWords(newItems)}.
          </dd>
        </div>
        <div>
          <dt>This preview ends</dt>
          <dd>{formatTime(p.expiresAt)}</dd>
        </div>
      </dl>
      {p.leftOut.length ? (
        <p className="hint" data-testid="ask-preview-left-out">
          {chatLeftOutTerms.left_out.label}: from {p.leftOut.length === 1 ? `question ${p.leftOut[0]!.turnNo}` : `questions ${p.leftOut.map(l => l.turnNo).join(', ')}`},
          replaced by a fixed line. {chatLeftOutTerms.left_out.meaning}
        </p>
      ) : null}
      </section>

      <section className={`card ${c.part}`} aria-labelledby="ask-preview-request-heading">
      <h2 id="ask-preview-request-heading">The request</h2>
      <AskRequest system={p.system} messages={p.messages} tense="will be sent" />
      <p className="hint">
        The request also carries the fixed answer format, the model name and the limit on the answer&apos;s length, and no other text. The
        answer is shown in the chat; nothing it says is recorded as a record or confirmed.
      </p>
      <TechnicalDetails
        testId="ask-preview-technical"
        rows={[
          ['Length', `${p.promptChars.toLocaleString('en-US')} characters`],
          ['SHA-256', <span data-testid="ask-preview-proof">{p.promptSha256}</span>],
          ['Preview id', p.previewId],
          ['Model id', p.model],
          ['Codes', `${p.task} · ${p.tier}`],
        ]}
      />
      </section>

      {blocked ? (
        <p className="notice danger" role="alert" data-testid="ask-preview-blocked">
          This would go over the {blocked} spending limit, so it cannot be sent.{resets ? ` The limit starts again ${formatTime(resets)}.` : ''} “Find only, no AI”
          still answers.
        </p>
      ) : null}
      <div className={c.bar} data-testid="ask-preview-bar">
        <p className={c.summary} data-testid="ask-preview-summary">
          Question {p.turnNo} to {modelName(p.model)}, at most {formatUsd(p.estimatedCostUsd)}. Left today {formatUsd(p.remainingDailyCapUsd)}.
        </p>
        {!blocked && mayUseAi ? (
          <ActionForm action={sendTurnAction} aria-label={`Send question ${p.turnNo}`} testId="ask-preview-send">
            <input type="hidden" name="formKey" value={crypto.randomUUID()} />
            <input type="hidden" name="chatId" value={id} />
            <input type="hidden" name="turnNo" value={p.turnNo} />
            <input type="hidden" name="how" value="every_request" />
            <input type="hidden" name="previewId" value={p.previewId} />
            <SubmitButton>Send</SubmitButton>
          </ActionForm>
        ) : null}
        <ActionForm action={sendTurnAction} aria-label={`Answer question ${p.turnNo} without AI`} testId="ask-preview-without-ai">
          <input type="hidden" name="formKey" value={crypto.randomUUID()} />
          <input type="hidden" name="chatId" value={id} />
          <input type="hidden" name="turnNo" value={p.turnNo} />
          <input type="hidden" name="how" value="without_ai" />
          <SubmitButton className="secondary">Find only, no AI</SubmitButton>
        </ActionForm>
        <a className="button secondary" href={back}>
          Back to the chat
        </a>
      </div>
    </section>
  );
}
