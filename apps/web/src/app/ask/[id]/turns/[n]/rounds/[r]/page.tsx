// ADR-0024 §3, "Ask every time" in a question of "Work with a model": the round check. After a step whose reply asks to
// read, the question waits; this page lists what the model asks for, with titles and sizes, as "Send these" would send
// it, and the exact next request for each choice by its sha256, and what the question has cost and may still cost. The
// person chooses "Send these" or "Answer without them" (each request then gets "(Not read: the person chose not to send
// this.)"). Opening the page reads nothing for the model and sends nothing (the API serves the reads in a transaction
// it rolls back). A server page; each choice is a plain form post. A sheet on a phone is the page itself.
import type { Metadata } from 'next';
import type { ChatDetail, ChatRoundCheckView, ChatRoundChoiceView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AskWorkReads } from '@/components/ai/AskWorkReads';
import { AskWorkRequest } from '@/components/ai/AskWorkRequest';
import { Crumbs } from '@/components/Crumbs';
import { ProblemNotice } from '@/components/ProblemNotice';
import { chatHref, isId, sentHref, turnAnchor, turnPageBefore, turnParam } from '@/lib/ai-ask';
import { formatUsd } from '@/lib/ai-spending';
import { apiTry, query } from '@/lib/api';
import { first, type SearchParams } from '@/lib/notices';
import { roundChoiceAction } from '../../../../../actions';
import c from '@/app/ai/ai.module.css';
import s from '../../../../../ask.module.css';

export const metadata: Metadata = { title: 'What the model asks to read' };

const TITLE = 'What the model asks to read';

type Params = Promise<{ id: string; n: string; r: string }>;

/** One choice: what its next request adds to the one before it, folded, with its size and its own upper estimate. */
function Choice({ id, words, choice }: { id: string; words: string; choice: ChatRoundChoiceView }) {
  return (
    <details className={s.more} data-testid={`ask-round-${id}`}>
      <summary>{words}</summary>
      <p className="hint mono break">
        {choice.requestChars.toLocaleString('en-US')} characters · at most {formatUsd(choice.estimatedCostUsd)} · sha256 {choice.requestSha256}
      </p>
      <AskWorkRequest head={null} messages={[{ kind: 'results', results: choice.results, note: choice.note }]} tense="will be sent" idPrefix={`ask-round-${id}`} />
    </details>
  );
}

export default async function RoundCheckPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { id, n, r } = await params;
  const sp = await searchParams;
  const turnNo = turnParam(n);
  const roundNo = turnParam(r);
  const valid = isId(id) && turnNo !== null && roundNo !== null;
  const [chat, check] = await Promise.all([
    valid ? apiTry<ChatDetail>(`/v1/chats/${encodeURIComponent(id)}${query({ limit: 1 })}`) : null,
    valid ? apiTry<ChatRoundCheckView>(`/v1/chats/${encodeURIComponent(id)}/turns/${turnNo}/rounds/${roundNo}`) : null,
  ]);
  const back = valid ? chatHref(id, { before: chat?.ok ? turnPageBefore(turnNo!, chat.data.turnCount) : undefined }, turnAnchor(turnNo!)) : '/ask';
  const crumbs = (
    <Crumbs trail={[{ href: '/ask', label: 'Ask POII' }, ...(chat?.ok ? [{ href: back, label: chat.data.title }] : [])]} />
  );
  if (!valid || !check?.ok) {
    return (
      <section className={c.check} data-testid="ask-round-page" data-found="false">
        {crumbs}
        <h1>{TITLE}</h1>
        {check && !check.ok && check.problem.code !== 'chat_round_not_waiting' ? (
          <ProblemNotice problem={check.problem} title="POII cannot show this check. Nothing was sent." />
        ) : (
          <p className="notice" role="status" data-testid="ask-round-none">
            This question is not waiting for your check: it went on, or it ended. The chat shows where it is.
          </p>
        )}
        <p>
          <a href={back}>Back to the chat</a>
        </p>
      </section>
    );
  }

  const v = check.data;
  const fixed = (choice: 'send' | 'without', requestSha256: string) => (
    <>
      <input type="hidden" name="formKey" value={crypto.randomUUID()} />
      <input type="hidden" name="chatId" value={id} />
      <input type="hidden" name="turnNo" value={v.turnNo} />
      <input type="hidden" name="roundNo" value={v.roundNo} />
      <input type="hidden" name="choice" value={choice} />
      <input type="hidden" name="requestSha256" value={requestSha256} />
    </>
  );
  const left = Math.max(0, v.turnLimitUsd - v.spentUsd);
  // The step this round is, counted as the chat counts them (from the first round of the question's newest sending): a
  // round that waits is never the last one allowed, so the rounds left after it say which it is.
  const step = v.limits.maxRounds - v.roundsLeft;

  return (
    <section className={c.check} data-testid="ask-round-page" data-found="true" data-round={v.roundNo}>
      {crumbs}
      <h1>{TITLE}</h1>
      <p className="lede">
        Step {step} of question {v.turnNo} ended with the model asking to read. Under Ask every time POII sends nothing until you choose.
        Opening this page read nothing for the model.
      </p>
      {first(sp.stale) ? (
        <p className="notice warn" role="status" data-testid="ask-round-stale">
          Something changed since this page was drawn, so nothing was sent. This is what POII would send now.
        </p>
      ) : null}

      <section className={`card ${c.part}`} aria-labelledby="ask-round-asked-heading">
        <h2 id="ask-round-asked-heading">It asks for</h2>
        <AskWorkReads reads={v.asked} testId="ask-round-asked" ifSent />
        <p className="hint">
          Anything marked never send to AI is never sent, also when you choose Send these: the model gets one line saying it is not available.
        </p>
      </section>

      <section className={`card ${c.part}`} aria-labelledby="ask-round-cost-heading">
        <h2 id="ask-round-cost-heading">What it has cost, and may still cost</h2>
        <dl className={c.rows} data-testid="ask-round-facts">
          <div>
            <dt>So far</dt>
            <dd>{formatUsd(v.spentUsd)} of at most {formatUsd(v.turnLimitUsd)} for this question; {formatUsd(left)} left.</dd>
          </div>
          <div>
            <dt>Steps left</dt>
            <dd>
              {v.roundsLeft} after this one, of at most {v.limits.maxRounds}
            </dd>
          </div>
          <div>
            <dt>The step before</dt>
            <dd>
              <span className="hint mono break">request sha256 {v.requestSha256}</span> · the model’s reply: {v.reply.itemCount} item
              {v.reply.itemCount === 1 ? '' : 's'}, returned as received; its reasoning is never shown. <a href={sentHref(id, v.turnNo)}>What was sent</a>
            </dd>
          </div>
        </dl>
      </section>

      <section className={`card ${c.part}`} aria-labelledby="ask-round-next-heading">
        <h2 id="ask-round-next-heading">The next request</h2>
        <p className="hint">The next request is the one before it, byte for byte, then the model’s reply, then what is shown here.</p>
        <Choice id="send" words="With what it asks for (Send these)" choice={v.send} />
        <Choice id="without" words="Without it (Answer without them)" choice={v.without} />
      </section>

      <div className={s.actions}>
        <ActionForm action={roundChoiceAction} aria-label="Send these" testId="ask-round-send">
          {fixed('send', v.send.requestSha256)}
          <SubmitButton>Send these</SubmitButton>
        </ActionForm>
        <ActionForm action={roundChoiceAction} aria-label="Answer without them" testId="ask-round-without">
          {fixed('without', v.without.requestSha256)}
          <SubmitButton className="secondary">Answer without them</SubmitButton>
        </ActionForm>
        <a href={back}>Back to the chat</a>
      </div>
    </section>
  );
}
