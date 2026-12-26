'use client';

// ADR-0021 §10: the "Send" step of "Ask every time" on the organising page. A native form bound to a server action
// (submitted in a transition with JavaScript), with its own state so the reply (OrganiseResult) shows in its place.
//
// ADR-0018 §6: when POII holds a stored answer for exactly this request, the form says when it was made and what it cost
// then, and offers "Use it" (nothing is sent, nothing is spent) and "Run again" (sends at the estimate above): two submit
// buttons of one plain form, so the choice works without JavaScript. Each drawing of the form carries one
// Idempotency-Key (`runKey`): after no answer the next press repeats it with the same choice, after a refusal a new one.
//
// Without JavaScript the page is drawn again after a press, and by then the preview is used: the page still draws this
// form in the same place, with `used`, so the reply of the press shows. The preview is then no longer drawn above it,
// so the reply shows what was sent in full rather than folded.
import type { AiCapPeriod, AiReuseOffer } from '@poii/contracts';
import { startTransition, useActionState, useState, type FormEvent } from 'react';
import { aiSentHref, reuseChoiceOf, reuseOfferWords, submittedFormData, type ReuseChoice } from '@/app/ai/logic';
import { ProblemNotice } from '@/components/ProblemNotice';
import { formatTime } from '@/lib/format';
import { aiReuseChoiceTerms, codeTitle, labelOf } from '@/lib/labels';
import { executeOrganiseAction, type OrganiseSendState } from './actions';
import { organiseHref } from './logic';
import { OrganiseResult } from './OrganiseResult';
import styles from './organise.module.css';

type Props = {
  previewId: string;
  sourceId: string;
  /** The Idempotency-Key of this drawing of the form. */
  runId: string;
  providerLabel: string;
  /** The limit sending this preview would go over (the month first, as the API checks), or null. */
  blockedBy: AiCapPeriod | null;
  /** When today and this month start again (GET /v1/ai/usage), when known. */
  resetsAt: Record<AiCapPeriod, string> | null;
  /** ADR-0018 §6: the stored answer for exactly this request, or null. */
  reuse: AiReuseOffer | null;
  /** The preview's estimate, in words: what "Run again" may cost. */
  estimate: string | null;
  /** The preview was sent (or its stored answer used) already: the reply of that press shows here; otherwise it says so. */
  used?: boolean;
};

const PREVIEW_GONE = ['preview_expired', 'preview_used', 'preview_stale', 'invalid_part'];

/** The words of each button, and the `reuse` value it carries (none for a plain Send). */
function choiceButton(choice: ReuseChoice, providerLabel: string, textAbove: boolean): { label: string; value?: 'true' | 'false' } {
  if (choice === 'use') return { label: labelOf(aiReuseChoiceTerms, 'true'), value: 'true' };
  if (choice === 'again') return { label: labelOf(aiReuseChoiceTerms, 'false'), value: 'false' };
  return { label: `Send ${textAbove ? 'exactly this text' : 'the same text'} to ${providerLabel}` };
}

export function OrganiseSendForm(props: Props) {
  const { previewId, sourceId, runId, blockedBy, resetsAt, reuse, estimate, used = false } = props;
  const providerLabel = props.providerLabel || 'the AI provider';
  // Drawn again without JavaScript after a press, the page no longer shows the preview above this form.
  const textAbove = !used;
  const [state, formAction, pending] = useActionState<OrganiseSendState, FormData>(executeOrganiseAction, null);
  const [pressed, setPressed] = useState<ReuseChoice | null>(null);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    // The pressed button carries the choice (`reuse`), as it does when the form posts without JavaScript.
    const data = submittedFormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    setPressed(reuseChoiceOf(data));
    startTransition(() => formAction(data));
  };

  if (state?.ok) return <OrganiseResult result={state.result} sent={state.sent} sourceId={sourceId} textAbove={textAbove} />;

  const failed = state && !state.ok ? state : null;
  if (used && !failed) {
    return (
      <p className="notice" role="status" data-testid="organise-preview-used">
        This preview was sent already, so it cannot be sent again. <a href={organiseHref({ source: sourceId })}>Prepare a new preview</a>, or see{' '}
        <a href={aiSentHref(previewId)}>what was sent</a>.
      </p>
    );
  }

  const problem = failed?.problem ?? null;
  const key = failed?.retryId ?? runId;
  // After no answer only the same choice, with the same key; after "no longer held" only Run again.
  const repeat = failed?.repeat;
  const gone = problem?.code === 'reuse_unavailable';
  const offer = gone ? null : reuse;
  const choices: ReuseChoice[] = repeat ? [repeat] : gone ? ['again'] : offer ? ['use', 'again'] : ['default'];
  return (
    <form action={formAction} onSubmit={onSubmit} className={`card ${styles.form}`} aria-label="Send to AI" data-testid="organise-send-form" aria-busy={pending}>
      {problem ? (
        <div data-testid="organise-send-problem" data-code={problem.code}>
          <ProblemNotice
            problem={problem}
            title={problem.code === 'api_timeout' ? (repeat === 'use' ? 'No answer yet.' : 'Sent; no answer yet.') : 'Nothing was sent.'}
          />
          {PREVIEW_GONE.includes(problem.code) ? (
            <p>
              <a href={organiseHref({ source: sourceId })}>Prepare a new preview</a>
            </p>
          ) : null}
        </div>
      ) : null}
      <input type="hidden" name="previewId" value={previewId} />
      <input type="hidden" name="runKey" value={key} />
      {offer && choices.includes('use') ? (
        <div className="notice ok" data-testid="organise-reuse-offer" data-result={offer.resultId}>
          <p>
            <strong>{reuseOfferWords(offer)}</strong>
          </p>
          <p className="hint">
            Use it stores that answer&apos;s suggestions again, each waiting for a person to confirm or reject it; suggestions rejected
            before are left out. Nothing is sent.
          </p>
        </div>
      ) : null}
      {blockedBy && choices.some(c => c !== 'use') ? (
        <p className="notice warn" role="status" data-testid="organise-cap-warning" data-period={blockedBy}>
          This preview&apos;s estimate is more than what is left of {blockedBy === 'daily' ? 'today’s' : 'this month’s'} limit for {providerLabel}, so
          {offer ? ' Run again' : ' sending'} will be refused and nothing will be sent.
          {resetsAt ? ` The ${blockedBy === 'daily' ? 'daily' : 'monthly'} limit starts again ${formatTime(resetsAt[blockedBy])}.` : ''}{' '}
          {offer ? 'Use it costs nothing. ' : ''}Labelling and filing by hand work as usual.
        </p>
      ) : null}
      <div className="row actions">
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
              aria-describedby={choice === 'again' ? 'organise-run-again-hint' : undefined}
              disabled={pending}
              aria-disabled={pending}
              data-choice={choice}
            >
              {pending && pressed === choice ? (choice === 'use' ? 'Working…' : 'Sending…') : button.label}
            </button>
          );
        })}
      </div>
      {choices.includes('again') ? (
        <p className="hint" id="organise-run-again-hint" data-testid="organise-run-again-estimate">
          Run again sends {textAbove ? 'exactly the text above' : 'the same text'} to {providerLabel}
          {estimate ? `, at most ${estimate} (the estimate above)` : ', at the usual price'}
          {offer ? ', and its answer replaces the stored one.' : '.'}
        </p>
      ) : null}
      {choices.includes('default') || choices.includes('again') ? (
        <p className="hint">Sent together with fixed instructions on the answer format, the model name and a limit on the answer length; no other text.</p>
      ) : null}
    </form>
  );
}
