// ADR-0024 §11, "What was sent" for a question of "Work with a model": the first request whole, then what each later
// step added to the request before it (the model's reply, by its hash, and the results of its reads), then every step's
// figures and the list of reads. The texts are shown only when every step rebuilds to the sha256 POII stored before it
// was sent, all or nothing; otherwise the page says why, and the steps' figures and the list of reads stay. Used by the
// question's own "What was sent" page, the one under AI spending, and the chat's evidence panel.
import type { AiSentView, AiSentWork } from '@poii/contracts';
import s from '@/app/ask/ask.module.css';
import { unavailableWords } from '@/app/ai/logic';
import { formatUsd } from '@/lib/ai-spending';
import { stepNo } from '@/lib/ai-work';
import { aiCostBasisTerms, aiSentUnavailableTerms, chatRoundEndTerms, codeTitle, labelOf } from '@/lib/labels';
import { AskWorkReads } from './AskWorkReads';
import { AskWorkRequest } from './AskWorkRequest';

type Props = {
  work: AiSentWork;
  view: Pick<AiSentView, 'unavailableReason' | 'sentAt'>;
  idPrefix: string;
  /** The level of this part's headings: 2 on a page, 3 in the evidence panel. */
  level?: 2 | 3;
};

/** What a request of this mode carried besides the texts shown (the provider's settings, no other text). */
export const WORK_REQUEST_NOTE =
  'Each request also carried the model name, the limit on the answer’s length, the setting that lets the model choose whether to ask to read, and the provider’s caching setting, and no other text.';

const tokens = (n: number | null) => (n === null ? '—' : n.toLocaleString('en-US'));

export function AskWorkSent({ work, view, idPrefix, level = 2 }: Props) {
  const H = level === 2 ? 'h2' : 'h3';
  const whole = !!(work.tools && work.instructions !== null && work.messages);
  let next = (work.messages?.length ?? 0) + 1;
  // Steps count from the first round of this sending (a question sent again after a failure numbers its rounds on).
  const first = work.rounds[0]?.roundNo ?? 1;
  return (
    <div data-testid="ask-work-sent">
      <H id={`${idPrefix}-steps`}>Step by step</H>
      <ol className={s.steps} aria-labelledby={`${idPrefix}-steps`} data-testid="ask-work-sent-steps">
        {work.rounds.map(round => (
          <li key={round.roundNo} data-testid="ask-work-sent-step" data-ended={round.endedAs ?? 'running'}>
            <strong>Step {stepNo(round.roundNo, first)}</strong>
            {round.endedAs ? (
              <>
                {' '}
                · <span data-code={round.endedAs} title={codeTitle(chatRoundEndTerms, round.endedAs)}>{labelOf(chatRoundEndTerms, round.endedAs)}</span>
              </>
            ) : ' · running'}{' '}
            · cost {round.costUsd !== null ? formatUsd(round.costUsd) : '—'}
            {round.basis ? (
              <span className="hint" data-code={round.basis} title={codeTitle(aiCostBasisTerms, round.basis)}>
                {' '}
                ({labelOf(aiCostBasisTerms, round.basis).toLowerCase()})
              </span>
            ) : null}{' '}
            · at most {formatUsd(round.boundUsd)} · tokens in {tokens(round.inputTokens)}, from the cache {tokens(round.cacheReadTokens)}, out{' '}
            {tokens(round.outputTokens)}
            <div className="hint mono break">request sha256 {round.requestSha256}</div>
          </li>
        ))}
      </ol>
      {work.turnLimitUsd !== null ? <p className="hint">The most this question could cost: {formatUsd(work.turnLimitUsd)}.</p> : null}

      <H id={`${idPrefix}-reads`}>What the model asked to read</H>
      <AskWorkReads reads={work.reads} testId="ask-work-sent-reads" firstRoundNo={first} />

      <H id={`${idPrefix}-texts`}>The requests</H>
      {whole ? (
        <>
          <p className="hint">
            Step 1 sent this request. Each later step sent the request before it, byte for byte, with the messages shown under it.
          </p>
          <AskWorkRequest head={{ tools: work.tools!, instructions: work.instructions! }} messages={work.messages!} tense="was sent" idPrefix={`${idPrefix}-r1`} />
          {work.rounds.filter(r => r.roundNo > first && r.added).map(round => {
            const firstNo = next;
            next += round.added!.length;
            return (
              <section key={round.roundNo} aria-labelledby={`${idPrefix}-added-${round.roundNo}`}>
                <h3 id={`${idPrefix}-added-${round.roundNo}`}>What step {stepNo(round.roundNo, first)} added</h3>
                <AskWorkRequest head={null} messages={round.added!} tense="was sent" idPrefix={`${idPrefix}-r${round.roundNo}`} firstNo={firstNo} />
              </section>
            );
          })}
          <p className="hint">{WORK_REQUEST_NOTE}</p>
        </>
      ) : (
        <div className="notice warn" role="status" data-testid="ask-work-sent-unavailable" data-code={view.unavailableReason ?? undefined}>
          <strong title={codeTitle(aiSentUnavailableTerms, view.unavailableReason)}>{labelOf(aiSentUnavailableTerms, view.unavailableReason) || 'Not shown'}.</strong>{' '}
          {unavailableWords(view)}
        </div>
      )}
    </div>
  );
}
