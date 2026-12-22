'use client';

// #13 AI: the "Send" step of "Ask every time". Same pattern as ActionForm (native form bound to a server action,
// transition submit with JavaScript), with its own state so the created candidates can be listed. The reply
// (AiResult) shows its cost (ADR-0015 §11): this call, the source's running total, and what is left today and this
// month; and what was sent (ADR-0019 §6).
//
// ADR-0018 §6: when POII holds a stored answer for exactly this request, the form says when it was made and what it
// cost then, and offers "Use it" (nothing is sent, nothing is spent) and "Run again" (sends at the estimate above). Two
// submit buttons of one plain form, so the choice works without JavaScript. Each drawing of the form carries one
// Idempotency-Key (`runId`, posted as the field `runKey`), as under an approval: after no answer the next press
// repeats it with the same choice, after a refusal a new one. After "the stored answer is no longer held" only "Run
// again" is offered.
//
// Without JavaScript the page is drawn again after a press, and by then the preview is used: the page still draws this
// form, in the same place, with `used`, so the reply (or the problem) of the press is shown. The preview itself is no
// longer drawn above it, so the reply then shows what was sent in full rather than folded; the part of the source comes
// from the page's address (logic.ts, previewAddress, names it there).
//
// The New look (its choice 15): the form is docked at the foot of the window while the page scrolls, with what it sends
// (`summary`), Cancel and Send; what a press needs said first (a problem, a stored answer, a limit) stands just above it.
// The reply takes its place and is brought into view.
import type { AiCapPeriod, AiReuseOffer } from '@poii/contracts';
import { startTransition, useActionState, useEffect, useRef, useState, type FormEvent } from 'react';
import { ProblemNotice } from '@/components/ProblemNotice';
import { explainOwnLimit } from '@/lib/ai-allowance';
import type { Problem } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { aiReuseChoiceTerms, codeTitle, labelOf } from '@/lib/labels';
import { executeAiAction, type AiSendState } from './actions';
import styles from './ai.module.css';
import { AiResult } from './AiResult';
import { aiPageHref, explainAiCode, manualPathHref, REUSE_NO_ANSWER, reuseChoiceOf, reuseOfferWords, submittedFormData, type ReuseChoice } from './logic';

type Props = {
  previewId: string;
  sourceId: string;
  /** The Idempotency-Key of this drawing of the form. */
  runId: string;
  providerLabel: string;
  startChar?: number;
  endChar?: number;
  /** The limit sending this preview would go over (the month first, as the API checks), or null. */
  blockedBy: AiCapPeriod | null;
  /** When today and this month start again (GET /v1/ai/usage), when known. */
  resetsAt: Record<AiCapPeriod, string> | null;
  /** ADR-0018 §6: the stored answer for exactly this request, or null. */
  reuse: AiReuseOffer | null;
  /** The preview's estimate, in words: what "Run again" may cost. */
  estimate: string | null;
  /** Set when the page could not show the preview because it was used (sent, or its stored answer used). */
  used?: Problem | null;
  /** What Send sends, in one line for the docked bar: "The whole file to Anthropic · Standard, at most $0.04. …". */
  summary?: string;
  /** Where Cancel leads: the file in the Reader. */
  cancelHref?: string;
};

/**
 * The button of each choice: its words, and the `reuse` value it carries (none for the default; the action sets
 * `reuse: false`). "This text" only while the preview is drawn above the form.
 */
function choiceButton(choice: ReuseChoice, providerLabel: string, textAbove: boolean): { label: string; value?: 'true' | 'false' } {
  if (choice === 'use') return { label: labelOf(aiReuseChoiceTerms, 'true'), value: 'true' };
  if (choice === 'again') return { label: labelOf(aiReuseChoiceTerms, 'false'), value: 'false' };
  return { label: `Send ${textAbove ? 'exactly this text' : 'the same text'} to ${providerLabel}` };
}

export function AiSendForm(props: Props) {
  const { previewId, sourceId, runId, startChar, endChar, blockedBy, resetsAt, reuse, estimate, used } = props;
  const providerLabel = props.providerLabel || 'the AI provider';
  // Drawn again without JavaScript after a press, the page no longer shows the preview above this form.
  const textAbove = !used;
  const [state, formAction, pending] = useActionState<AiSendState, FormData>(executeAiAction, null);
  const [pressed, setPressed] = useState<ReuseChoice | null>(null);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    // The pressed button carries the choice (`reuse`), as it does when the form posts without JavaScript.
    const data = submittedFormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    setPressed(reuseChoiceOf(data));
    startTransition(() => formAction(data));
  };
  const manual = manualPathHref(sourceId, startChar, endChar);
  // The reply takes the place of the docked form, at the end of the page: bring it into view.
  const reply = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state?.ok) reply.current?.scrollIntoView({ block: 'start' });
  }, [state]);

  if (state?.ok) {
    // Without the preview above, the reply shows what was sent in full instead of folded.
    return (
      <div ref={reply}>
        <AiResult result={state.result} sent={state.sent} sourceId={sourceId} startChar={startChar} endChar={endChar} textAbove={textAbove} />
      </div>
    );
  }

  const failed = state && !state.ok ? state : null;
  const problem = failed?.problem ?? null;
  const key = failed?.retryId ?? runId;
  // After no answer only the same choice, with the same key; after "no longer held" only Run again.
  const repeat = failed?.repeat;
  const gone = problem?.code === 'reuse_unavailable';
  const offer = gone ? null : reuse;
  const choices: ReuseChoice[] = repeat ? [repeat] : used ? [] : gone ? ['again'] : offer ? ['use', 'again'] : ['default'];
  const newPreview = (
    <p>
      <a href={aiPageHref(sourceId, startChar !== undefined && endChar !== undefined ? { start: startChar, end: endChar } : {})}>Prepare a new preview</a>
    </p>
  );

  // The preview was used before this drawing of the page: nothing to press, and the reason the page could not show it.
  if (used && !failed) {
    return (
      <div data-testid="ai-send-used">
        <ProblemNotice problem={used} title="That preview cannot be shown." />
        {explainAiCode(used.code) ? <p className="hint">{explainAiCode(used.code)}</p> : null}
        {newPreview}
      </div>
    );
  }

  const usedStored = repeat === 'use';
  // ADR-0022: a cap_reached names whose limit it was (the approver's own, or POII's); the hint says which.
  const explanation = problem
    ? problem.code === 'api_timeout' && usedStored
      ? REUSE_NO_ANSWER
      : (explainOwnLimit(problem.code, failed?.scope ?? null) ?? explainAiCode(problem.code))
    : null;
  return (
    <>
      {problem ? (
        <div data-testid="ai-send-problem" data-code={problem.code}>
          <ProblemNotice
            problem={problem}
            title={problem.code === 'api_timeout' ? (usedStored ? 'No answer yet.' : 'Sent; no answer yet.') : 'Nothing was sent.'}
          />
          {explanation ? <p className="hint" data-testid="ai-send-explanation">{explanation}</p> : null}
          {problem.code === 'cap_reached' || problem.code === 'ai_disabled' ? (
            <p data-testid="ai-manual-path">
              <a href={manual}>Add the record by hand</a>: select the text and save it for review yourself.
            </p>
          ) : null}
          {['preview_expired', 'preview_used', 'preview_stale'].includes(problem.code) ? newPreview : null}
        </div>
      ) : null}
      {offer && choices.includes('use') ? (
        <div className="notice ok" data-testid="ai-reuse-offer" data-result={offer.resultId}>
          <p>
            <strong>{reuseOfferWords(offer)}</strong>
          </p>
          <p className="hint">
            Use it drafts the records again from that answer, each awaiting review until a person confirms it; suggestions rejected
            before are left out. Nothing is sent.
          </p>
        </div>
      ) : null}
      {blockedBy && choices.some(c => c !== 'use') ? (
        <p className="notice warn" role="status" data-testid="ai-cap-warning" data-period={blockedBy}>
          This preview&apos;s estimate is more than what is left of {blockedBy === 'daily' ? 'today’s' : 'this month’s'} limit for {providerLabel}, so
          {offer ? ' Run again' : ' sending'} will be refused and nothing will be sent.
          {resetsAt ? ` The ${blockedBy === 'daily' ? 'daily' : 'monthly'} limit starts again ${formatTime(resetsAt[blockedBy])}.` : ''}{' '}
          {offer ? 'Use it costs nothing. ' : ''}
          <a href={manual}>Add records by hand</a> instead.
        </p>
      ) : null}
      {choices.includes('again') ? (
        <p className="hint" id="ai-run-again-hint" data-testid="ai-run-again-estimate">
          Run again sends {textAbove ? 'exactly the text above' : 'the same text'} to {providerLabel}
          {estimate ? `, at most ${estimate} (the estimate above)` : ', at the usual price'}
          {offer ? ', and its answer replaces the stored one.' : '.'}
        </p>
      ) : null}
      {choices.length ? (
        <form action={formAction} onSubmit={onSubmit} className={styles.bar} aria-label="Send to AI" data-testid="ai-send-form" aria-busy={pending}>
          <input type="hidden" name="previewId" value={previewId} />
          <input type="hidden" name="runKey" value={key} />
          {props.summary ? (
            <p className={styles.summary} data-testid="ai-send-summary">
              {props.summary}
            </p>
          ) : null}
          {props.cancelHref ? (
            <a className="button secondary" href={props.cancelHref}>
              Cancel
            </a>
          ) : null}
          {choices.map((choice, index) => {
            const button = choiceButton(choice, providerLabel, textAbove);
            return (
              <button
                key={choice}
                type="submit"
                name={button.value ? 'reuse' : undefined}
                value={button.value}
                className={index > 0 ? 'secondary' : undefined}
                title={button.value ? codeTitle(aiReuseChoiceTerms, button.value) : undefined}
                aria-describedby={choice === 'again' ? 'ai-run-again-hint' : undefined}
                disabled={pending}
                aria-disabled={pending}
                data-choice={choice}
              >
                {pending && pressed === choice ? 'Working…' : button.label}
              </button>
            );
          })}
        </form>
      ) : (
        newPreview
      )}
    </>
  );
}
