// ADR-0024 §13: what a question of "Work with a model" adds to its place in the chat (ChatTurn.tsx places them). Under the
// question: the files attached to it (a file POII could not read, or read in part, says so), the files still being read
// ("Reading the file…", the job watcher; the owner's decision of 2026-12-14) and how a reading ended without attaching
// its file, and a question that stopped at a limit (with "Go on") or that waits for the person's check of what the model
// asks to read. While it runs: the step it is on, of at most how many (the round limit the turn view carries), and the
// steps so far, from the stored rounds, drawn on every load ("Check again" without JavaScript; the job watcher draws the
// page again with it). Under the answer: its coverage line, "5 reads" opening What was sent, and what the model read,
// step by step.
//
// Server components with no script of their own. Nothing here confirms a record.
import type { ReactNode } from 'react';
import type { ChatAttachmentView, ChatTurnView } from '@poii/contracts';
import { JobWatcher } from '@/components/JobWatcher';
import { AskWorkReads } from '@/components/ai/AskWorkReads';
import { chatHref, failureWords, turnAnchor } from '@/lib/ai-ask';
import {
  attachmentReadingWords, currentStepWords, modelReads, readsWords, roundCheckHref, stepLines, stoppedWords, workCoverageWords,
} from '@/lib/ai-work';
import { formatUsd } from '@/lib/ai-spending';
import s from '../ask.module.css';

/** What ChatTurn.tsx places for a question of this mode. */
export type WorkParts = {
  /** Under the question: its attachments, a stop at a limit, a check waiting. */
  notes: ReactNode;
  /** While it runs, in place of "Waiting for the answer". */
  waiting: ReactNode;
  /** Under the answer's own coverage: the coverage line of this mode and "N reads". */
  answer: ReactNode;
  /** In place of "Where POII looked": the steps and the reads. */
  looked: ReactNode;
};

/** The steps so far, one line each with how it ended. */
function Steps({ turn }: { turn: ChatTurnView }) {
  if (!turn.work?.rounds.length) return null;
  return (
    <ol className={s.steps} aria-label={`The steps of question ${turn.turnNo}`} data-testid="ask-work-steps">
      {stepLines(turn.work).map(line => (
        <li key={line.roundNo} data-testid="ask-work-step" data-running={line.running ? 'true' : undefined}>
          {line.words}
          {line.ended ? ` · ${line.ended}` : ' · running now'}
        </li>
      ))}
    </ol>
  );
}

type Input = {
  chatId: string;
  turn: ChatTurnView;
  attachments: readonly ChatAttachmentView[];
  /** The person who started the chat, who may go on or check. */
  mine: boolean;
  /** The chat may take a new message now ("Go on" leads to it). */
  mayWrite: boolean;
  /** Opens the evidence panel's "What was sent" at this question. */
  sentEvidenceHref: string;
  /**
   * For the person's newest question: the jobs still reading files attached to it, and those the address named that
   * ended without attaching their file (each with the code its words are drawn from). `checkHref` reloads the page.
   */
  reading?: { pending: readonly string[]; ended: ReadonlyArray<{ jobId: string; code: string }>; checkHref: string } | null;
};

export function workParts({ chatId, turn, attachments, mine, mayWrite, sentEvidenceHref, reading = null }: Input): WorkParts {
  const n = turn.turnNo;
  const reads = modelReads(turn.work);
  const lastRound = turn.work?.rounds[turn.work.rounds.length - 1];
  const stopped = turn.state === 'stopped' ? stoppedWords(turn.failureCode) : null;

  const notes = (
    <>
      {attachments.length ? (
        <ul className={s.attached} aria-label={`Files attached to question ${n}`} data-testid="ask-work-attached">
          {attachments.map(a => {
            const readWords = attachmentReadingWords(a.reading);
            return (
              <li key={a.sourceId}>
                Attached:{' '}
                {a.available && a.title ? <a href={`/sources/${encodeURIComponent(a.sourceId)}/read`}>{a.title}</a> : <span>a file that is no longer there</span>}
                {a.aiAllowed === false ? ' · never send to AI' : ''}
                {readWords ? (
                  <>
                    <br />
                    <span className="hint" data-testid="ask-work-attached-reading" data-code={a.reading?.state}>{readWords}</span>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {reading?.pending.length ? (
        <div data-testid="ask-work-reading">
          {reading.pending.map(jobId => <JobWatcher key={jobId} jobId={jobId} label="Reading the file" checkHref={reading.checkHref} />)}
          <p className="hint">POII reads a PDF or an office file before anything is sent. Send waits until it is read, and only its text is ever sent.</p>
        </div>
      ) : null}
      {reading?.ended.map(e => (
        <p key={e.jobId} className="notice danger" role="alert" data-testid="ask-work-reading-failed" data-code={e.code}>
          <strong>Nothing was sent.</strong> {failureWords(e.code)}
        </p>
      ))}
      {stopped ? (
        <div className="notice warn" role="status" data-testid="ask-work-stopped" data-code={turn.failureCode ?? undefined}>
          <p>
            <strong>{stopped.label}.</strong> {stopped.meaning}
            {turn.cost ? ` It cost ${formatUsd(turn.cost.callUsd)} so far.` : ''}
          </p>
          {mine && mayWrite ? (
            <p>
              <a href={chatHref(chatId, { goOn: true }, 'ask-message')} data-testid="ask-work-go-on">Go on</a>
              <span className="hint"> puts “Go on.” in the message box; nothing is sent until you press Send.</span>
            </p>
          ) : null}
        </div>
      ) : null}
      {turn.state === 'to_check' ? (
        <div className="notice" role="status" data-testid="ask-work-to-check">
          <p>
            <strong>The model asks to read more.</strong> Under Ask every time, POII sends nothing until you choose.
          </p>
          {mine && lastRound ? (
            <p>
              <a href={roundCheckHref(chatId, n, lastRound.roundNo)} data-testid="ask-work-check-link">Check what it asks to read</a>
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );

  const step = currentStepWords(turn.work);
  const checkHref = chatHref(chatId, {}, turnAnchor(n));
  const waiting = (
    <div data-testid="ask-work-waiting">
      {turn.jobId ? (
        <JobWatcher jobId={turn.jobId} label={step ?? 'Sending your question to the model'} checkHref={checkHref} refreshEvery={4000} />
      ) : (
        <p role="status" data-testid="ask-waiting">
          {step ?? 'Waiting for the answer'}. <a href={checkHref}>Check again</a>
        </p>
      )}
      <Steps turn={turn} />
    </div>
  );

  const answer = turn.answer ? (
    <>
      {turn.answer.provider ? (
        <p className={s.coverage} data-testid="ask-work-coverage">
          {workCoverageWords(turn.answer.statements)}
        </p>
      ) : null}
      {reads.length ? (
        <p>
          <a href={sentEvidenceHref} data-testid="ask-work-reads-link">{readsWords(reads.length)}</a>
          <span className="hint"> · what the model asked to read, and what was sent</span>
        </p>
      ) : null}
    </>
  ) : null;

  const looked = turn.work ? (
    <>
      <Steps turn={turn} />
      <AskWorkReads reads={turn.work.reads} firstRoundNo={turn.work.rounds[0]?.roundNo ?? 1} />
    </>
  ) : (
    <p className="hint">Nothing was sent to a model for this question.</p>
  );

  return { notes, waiting, answer, looked };
}
