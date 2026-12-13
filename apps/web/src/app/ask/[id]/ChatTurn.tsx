// ADR-0020 §4, §5 and §9: one turn of an Ask POII chat, a section with its own heading: the person's question (with its
// marks, as the reading view draws them), then the answer: its coverage, its statements with their labels, each
// citation as a link naming the source and revision with its quote folded, "Where POII looked" and "Cost" folded, "What
// was sent", the proposals with "Propose as candidate", and "This did not help". Everything a source or an answer says
// is rendered as text, never as HTML.
//
// Nothing here confirms or approves: an answer is shown, never recorded as a record; a proposal becomes a candidate only
// when a person presses; a mark is confirmed in the reading view, never here.
//
// ADR-0019 §6-7 and ADR-0020 §7: every call to a provider shows its cost and "What was sent", also when POII saved the
// reply as its own (the model said nothing covers it, or the check removed every statement) and when the turn failed
// after the call (truncated, malformed, refused, interrupted).
import type { ReactNode } from 'react';
import type { ChatCitationLabel, ChatLeftOut, ChatScopeKind, ChatStatementView, ChatTurnView, ReadingMark } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { JobWatcher } from '@/components/JobWatcher';
import {
  answerHeading, chatHref, chatReadingHref, failureWords, itemHref, itemName, labelCountWords, lookedLines, notFromConfirmed, placeHref, placeName,
  removedWords, sentHref, turnAnchor,
} from '@/lib/ai-ask';
import { replyCostLines } from '@/lib/ai-spending';
import { formatTime } from '@/lib/format';
import {
  chatCitationLabelTerms, chatCoverageTerms, chatLeftOutTerms, chatStatementBasisTerms, chatTurnStateTerms, codeTitle, labelOf, markStateTerms,
  recordKindTerms, shapeOf,
} from '@/lib/labels';
import { passageHref } from '@/lib/labelling';
import type { MarkState } from '@/lib/reading';
import { didNotHelpAction, proposeAction } from '../actions';
import s from '../ask.module.css';
import type { WorkParts } from './WorkTurn';

type Props = {
  chatId: string;
  scope: ChatScopeKind;
  turn: ChatTurnView;
  /** The question with its marks (the reading view's renderer), or null to show its words plainly. */
  question: ReactNode | null;
  /** The marks on the answer's text, listed with "Open in the reading view". */
  answerMarks: ReadingMark[];
  /** A mark's state, as the question's marks show it: Replaced too for a confirmed decision an approval replaced. */
  stateOf: (mark: ReadingMark) => MarkState;
  leftOut: ChatLeftOut | undefined;
  mine: boolean;
  canPropose: boolean;
  /** "This did not help" is offered under this answer. */
  offerTop: boolean;
  /** The chat's provider: the cost of a reply POII saved as its own, or of a call with no answer, is told with it. */
  chatProvider: string | null;
  /** The person may use AI, but not the most capable model this chat uses (lib/ai-ask.ts failureWords). */
  topTierMissing: boolean;
  /** The `before` of the page this turn is on, kept by "Propose as candidate". */
  before: number | null;
  /** The form that sends this question (not sent yet, or no answer), from the page. */
  sendForm: ReactNode | null;
  /** Opens the chat's evidence panel at this answer (ADR-0023 §4): where it was said, the marks, what was sent. */
  evidenceHref: string;
  /** The evidence panel shows this answer now. */
  evidenceShown: boolean;
  /** ADR-0024: what a question of "Work with a model" adds (WorkTurn.tsx); null in a chat "From my records". */
  work?: WorkParts | null;
};

export const LabelTag = ({ code }: { code: ChatCitationLabel }) => (
  <span className={s.label} data-code={code} title={codeTitle(chatCitationLabelTerms, code)} data-testid="ask-label">
    {labelOf(chatCitationLabelTerms, code)}
  </span>
);

/** ADR-0024 §9: a statement of the model's own, labelled as such where a cited one shows its strongest label. */
const ModelTag = () => (
  <span className={s.label} data-code="model" title={codeTitle(chatStatementBasisTerms, 'model')} data-testid="ask-label">
    {labelOf(chatStatementBasisTerms, 'model')}
  </span>
);

/** "a confirmed record and 2 passages of sources": what the citations of an answer rest on, by label. */
function citedWords(statements: readonly ChatStatementView[]): string {
  const counts = { confirmed: 0, replaced: 0, candidate: 0, source: 0 };
  let earlier = 0;
  for (const st of statements) {
    for (const c of st.citations) {
      if (c.label === 'earlier_answer' || c.label === 'earlier_message') earlier += 1;
      else counts[c.label] += 1;
    }
  }
  const words = labelCountWords(counts);
  if (!earlier) return words;
  const fromChats = earlier === 1 ? 'a passage of an earlier chat' : `${earlier} passages of earlier chats`;
  return words === 'nothing' ? fromChats : `${words}, and ${fromChats}`;
}

function leftOutWords(left: ChatLeftOut): string {
  const parts = [
    left.itemKeys.length ? `${left.itemKeys.length === 1 ? 'one item it drew on' : `${left.itemKeys.length} items it drew on`}` : '',
    left.answer ? 'its answer' : '',
    left.message ? 'the question' : '',
  ].filter(Boolean);
  return parts.join(', ');
}

export function ChatTurn({
  chatId, scope, turn, question, answerMarks, stateOf, leftOut, mine, canPropose, offerTop, chatProvider, topTierMissing, before, sendForm,
  evidenceHref, evidenceShown, work = null,
}: Props) {
  const n = turn.turnNo;
  const answer = turn.answer;
  const statements = answer?.statements ?? [];
  const looked = lookedLines(turn, scope);
  const removed = removedWords(turn.counts);
  const withoutAi = turn.state === 'answered_without_ai';
  const notCovered = !!answer && (answer.coverage === 'not_covered' || (!statements.length && !withoutAi) || (withoutAi && !turn.items.length));
  // A call was made: its cost, told with the provider that answered, or the chat's when POII saved the reply or none
  // came. Not while the turn waits: the call may not have been made yet.
  const settled = turn.state !== 'waiting';
  const costProvider = answer?.provider ?? chatProvider;
  const cost = settled && turn.cost ? replyCostLines(turn.cost, costProvider ?? 'the AI provider') : null;
  const sent = settled && !!turn.previewId;
  const costAndSent = (
    <>
      {cost ? (
        <details className={s.more} data-testid="ask-cost">
          <summary>Cost</summary>
          <dl className="meta">
            {cost.map(line => (
              <div key={line.id} data-testid={`ask-cost-${line.id}`}>
                <dt>{line.label}</dt>
                <dd>{line.value}</dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
      {sent ? (
        <p>
          <a href={sentHref(chatId, n)} data-testid="ask-sent-link">What was sent</a>
        </p>
      ) : withoutAi && !cost ? (
        <p className="hint">Nothing was sent to an AI provider for this answer, and it cost nothing.</p>
      ) : null}
    </>
  );

  return (
    <li className={s.turn} id={turnAnchor(n)} data-testid="ask-turn" data-turn={n} data-state={turn.state}>
      <section aria-labelledby={`${turnAnchor(n)}-q`}>
        <h2 id={`${turnAnchor(n)}-q`}>
          {mine ? 'Your question' : `Question from ${turn.askedByDisplayName ?? 'someone'}`} <span className={s.turnNo}>· {n}</span>
        </h2>
        <p className={s.facts}>
          {formatTime(turn.askedAt)} ·{' '}
          <span data-code={turn.state} title={codeTitle(chatTurnStateTerms, turn.state)} data-testid="ask-turn-state">
            {labelOf(chatTurnStateTerms, turn.state)}
          </span>
        </p>
        <div className={`${s.question} ${s.statementText}`} data-testid="ask-question">
          {question ?? turn.message.text}
        </div>
        {leftOut ? (
          <p className="hint" data-testid="ask-left-out">
            {chatLeftOutTerms.left_out.label}: {leftOutWords(leftOut)}. {chatLeftOutTerms.left_out.meaning}
          </p>
        ) : null}
        {work?.notes}

      {turn.state === 'waiting' && work ? work.waiting : turn.state === 'waiting' ? (
        turn.jobId ? (
          <JobWatcher jobId={turn.jobId} label="Waiting for the answer" checkHref={chatHref(chatId, {}, turnAnchor(n))} />
        ) : (
          <p role="status" data-testid="ask-waiting">
            Waiting for the answer. <a href={chatHref(chatId, {}, turnAnchor(n))}>Check again</a>
          </p>
        )
      ) : null}

      {turn.state === 'failed' ? (
        <p className="notice warn" data-testid="ask-turn-failed" data-code={turn.failureCode ?? undefined}>
          <strong>No answer.</strong> {failureWords(turn.failureCode, { topTierMissing })}
          {cost ? ' The call to the AI provider was made, and it is counted: its cost is below.' : ''}
        </p>
      ) : null}
      {!answer ? costAndSent : null}
      {sendForm}

      {answer ? (
        <section className={s.answer} aria-labelledby={`${turnAnchor(n)}-a`} data-testid="ask-answer" data-coverage={answer.coverage ?? undefined}>
          <h3 id={`${turnAnchor(n)}-a`}>{answerHeading(answer)}</h3>
          {!turn.answerAiAllowed ? (
            <p className="notice warn" data-testid="ask-withheld">
              <strong>Withheld from AI.</strong> {turn.withheldNote ?? 'Something this answer drew on is marked never send to AI now.'} People can still read it.
            </p>
          ) : null}
          {answer.coverage ? (
            <p className={s.coverage} data-testid="ask-coverage" data-code={answer.coverage} title={codeTitle(chatCoverageTerms, answer.coverage)}>
              {labelOf(chatCoverageTerms, answer.coverage)}
            </p>
          ) : null}
          {work?.answer}

          {notCovered ? (
            <div data-testid="ask-not-covered">
              <p>{work ? 'Nothing the model read covers this.' : 'Nothing POII found covers this.'}</p>
              {work ? work.looked : (
              <ul className={s.lines}>
                {looked.map(line => <li key={line}>{line}</li>)}
              </ul>
              )}
            </div>
          ) : null}

          {withoutAi && turn.items.length ? (
            <>
              <p>What POII found, without AI. Nothing was sent to an AI provider, and nothing was confirmed:</p>
              <ul className={s.citations} data-testid="ask-found">
                {turn.items.map(item => {
                  const href = itemHref(item);
                  return (
                    <li key={item.key} data-testid="ask-found-item" data-code={item.label}>
                      <LabelTag code={item.label} /> {href ? <a href={href}>{itemName(item)}</a> : <span>{itemName(item)}</span>}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}

          {statements.length ? (
            <>
              {notFromConfirmed(statements) ? (
                <p className="notice warn" data-testid="ask-not-confirmed">
                  <strong>Not from confirmed records.</strong> This answer draws on {citedWords(statements)} instead.
                </p>
              ) : null}
              <ol className={s.statements} data-testid="ask-statements">
                {statements.map(st => (
                  <li key={st.statementNo} data-testid="ask-statement" data-code={st.label ?? st.basis}>
                    {st.label ? <LabelTag code={st.label} /> : <ModelTag />} <span className={s.statementText}>{st.text}</span>
                    {st.citations.length ? (
                    <ul className={s.citations} aria-label={`What statement ${st.statementNo} rests on`}>
                      {st.citations.map(c => {
                        const href = placeHref(c);
                        return (
                          <li key={c.citationNo} data-testid="ask-citation" data-code={c.label}>
                            <LabelTag code={c.label} />{' '}
                            {href ? <a href={href} data-testid="ask-citation-link">{placeName(c)}</a> : <span>{placeName(c)}</span>}
                            {c.quote ? (
                              <details>
                                <summary>The quote</summary>
                                <blockquote className={s.quote} data-testid="ask-quote">
                                  {c.quote}
                                </blockquote>
                              </details>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                    ) : null}
                  </li>
                ))}
              </ol>
            </>
          ) : null}
          {removed ? <p className="hint" data-testid="ask-removed">{removed}</p> : null}
          <p>
            <a href={evidenceHref} data-testid="ask-evidence-link" aria-current={evidenceShown ? 'true' : undefined}>
              Show the evidence for this answer
            </a>
          </p>

          {answerMarks.length ? (
            <div data-testid="ask-answer-marks">
              <h4>Marked in this answer</h4>
              <ul className={s.citations}>
                {answerMarks.map(m => {
                  const state = stateOf(m);
                  return (
                    <li key={m.evidenceId} data-testid="ask-answer-mark">
                      <span className={s.label} data-code={state}>
                        <span aria-hidden="true">{shapeOf(m.record.kind)}</span> {labelOf(recordKindTerms, m.record.kind)},{' '}
                        {labelOf(markStateTerms, state).toLowerCase()}
                      </span>{' '}
                      {m.record.title} · <a href={chatReadingHref(chatId, m.evidenceId)}>Open in the reading view</a>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {!notCovered && work ? (
            <details className={s.more} data-testid="ask-work-looked">
              <summary>What the model read</summary>
              {work.looked}
            </details>
          ) : !notCovered ? (
            <details className={s.more} data-testid="ask-looked">
              <summary>Where POII looked</summary>
              <ul className={s.lines}>
                {looked.map(line => <li key={line}>{line}</li>)}
              </ul>
              {turn.items.length && !withoutAi ? (
                <ul className={s.citations}>
                  {turn.items.map(item => {
                    const href = itemHref(item);
                    return (
                      <li key={item.key}>
                        <LabelTag code={item.label} /> {href ? <a href={href}>{itemName(item)}</a> : <span>{itemName(item)}</span>}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </details>
          ) : null}
          {costAndSent}

          {turn.proposals.length ? (
            <div data-testid="ask-proposals">
              <h4>Proposed records</h4>
              <p className="hint">
                Drafted by AI from a passage it cited. Nothing is saved until you propose one; it then waits for a person with authority to confirm it.
              </p>
              <ul className={s.proposals}>
                {turn.proposals.map(p => (
                  <li key={p.proposalNo} id={`proposal-${n}-${p.proposalNo}`} className={s.proposal} data-testid="ask-proposal" data-kind={p.kind}>
                    <p>
                      <span className={s.label} data-code={p.kind}>
                        <span aria-hidden="true">{shapeOf(p.kind)}</span> {labelOf(recordKindTerms, p.kind)}
                      </span>{' '}
                      <strong>{p.title}</strong>
                    </p>
                    {p.body ? <p className={s.proposalBody}>{p.body}</p> : null}
                    <p className="hint">
                      <a href={passageHref(p.sourceId, p.revisionId, p.startChar, p.endChar)}>The passage it quotes</a>
                    </p>
                    {p.recordId ? (
                      <p data-testid="ask-proposed">
                        Proposed as a candidate, awaiting review: <a href={`/records/${encodeURIComponent(p.recordId)}`}>open it</a>.
                      </p>
                    ) : canPropose && turn.answerAiAllowed ? (
                      <ActionForm action={proposeAction} aria-label={`Propose “${p.title}” as a candidate`} testId="ask-propose-form" className={s.actions}>
                        <input type="hidden" name="chatId" value={chatId} />
                        <input type="hidden" name="turnNo" value={n} />
                        <input type="hidden" name="proposalNo" value={p.proposalNo} />
                        {before ? <input type="hidden" name="before" value={before} /> : null}
                        <SubmitButton className="secondary">Propose as candidate</SubmitButton>
                      </ActionForm>
                    ) : !turn.answerAiAllowed ? (
                      <p className="hint">Withheld with its answer: it cannot be proposed. Mark the passage yourself in the reading view.</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {offerTop ? (
            <ActionForm action={didNotHelpAction} aria-label="This did not help" testId="ask-did-not-help" className={s.actions}>
              <input type="hidden" name="chatId" value={chatId} />
              <input type="hidden" name="turnNo" value={n} />
              <SubmitButton className="secondary">This did not help</SubmitButton>
              <span className="hint">Switches this chat to the most capable model and puts your question back in the box. Nothing is sent.</span>
            </ActionForm>
          ) : null}
        </section>
      ) : null}
      </section>
    </li>
  );
}
