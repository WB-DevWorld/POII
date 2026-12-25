// ADR-0024 §3, "Check before it is sent" for a question of "Work with a model": what the model may ask to read (the scope
// in words, whether titles are sent, earlier chats), what is sent now (the exact first request: the read requests it may
// make, the instructions, "Your own instructions", every message with the attachments), what is never sent, the model
// and its prices, and the limits (steps and reads per question, the most one question may cost, and under "Ask once" the
// approval's own limit and its end). Then one of two plain forms: "Approve for this chat and send" (Ask once) or "Send"
// (Ask every time, which checks every later step too), and "Find without AI instead". Opening the page sends nothing.
//
// A server component; without JavaScript each form is a post and a full page load.
import type { ChatWorkPreviewResponse, ChatWorkView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AskWorkRequest } from '@/components/ai/AskWorkRequest';
import { WORK_REQUEST_NOTE } from '@/components/ai/AskWorkSent';
import { modelValue, previewHref } from '@/lib/ai-ask';
import { capWarning, formatUsd, pricesAsOf, providerLabel, tierLabel } from '@/lib/ai-spending';
import type { ExpiryChoice } from '@/lib/ai-consent';
import { chatsScopeWords, filesScopeWords } from '@/lib/ai-work';
import { formatTime } from '@/lib/format';
import { aiTaskTerms, aiTierTerms, chatLeftOutTerms, chatReadOutcomeTerms, chatReadRefusalTerms, codeTitle, labelOf } from '@/lib/labels';
import { approveWorkAction, sendTurnAction } from '../../../../actions';
import c from '@/app/ai/ai.module.css';
import s from '../../../../ask.module.css';

type Props = {
  p: ChatWorkPreviewResponse;
  chatId: string;
  back: string;
  work: ChatWorkView | null;
  /** The way chosen: approve once here, or check every step. */
  how: 'approve' | 'every_request';
  /** The person may give an approval for this chat (ADR-0019). */
  canGrant: boolean;
  mayUseAi: boolean;
  /** When the cap that would be passed starts again, if known. */
  resets: { daily: string | null; monthly: string | null };
  /** The question's job as drawn: a second press after it was sent only opens it. */
  drawnJob: string;
  approval: { ceilingDefault: string; maxCeiling: string; expiry: readonly ExpiryChoice[] };
};

const n = (value: number) => value.toLocaleString('en-US');

export function WorkCheck({ p, chatId, back, work, how, canGrant, mayUseAi, resets, drawnJob, approval }: Props) {
  // The turn limit is set aside whole before the first step (ADR-0024 §4): it must fit what is left today and this month.
  const blocked = capWarning({ estimatedCostUsd: p.turnLimitUsd, remainingCapUsd: p.remainingCapUsd, remainingDailyCapUsd: p.remainingDailyCapUsd });
  const resetsAt = blocked === 'daily' ? resets.daily : blocked === 'monthly' ? resets.monthly : null;
  const once = how === 'approve' && canGrant;
  const own = work?.instructions?.text ?? null;
  const fixed = (
    <>
      <input type="hidden" name="formKey" value={crypto.randomUUID()} />
      <input type="hidden" name="chatId" value={chatId} />
      <input type="hidden" name="turnNo" value={p.turnNo} />
      <input type="hidden" name="mode" value="model" />
    </>
  );

  return (
    <>
      <p className="lede">
        What POII would send to {providerLabel(p.provider)} for question {p.turnNo}, what the model may then ask to read, and the most it may
        cost. Nothing is sent until you press {once ? 'Approve for this chat and send' : 'Send'}. The answer is shown in the chat; nothing it
        says is recorded as a record or confirmed.
      </p>

      <section className={`card ${c.part}`} aria-labelledby="ask-work-check-scope-heading" data-testid="ask-work-check-scope">
        <h2 id="ask-work-check-scope-heading">What the model may ask to read</h2>
        <dl className={c.rows}>
          <div>
            <dt>Files and folders</dt>
            <dd data-code={work?.scope.scope.files.kind}>{work ? filesScopeWords(work) : 'Only what you attach'}</dd>
          </div>
          <div>
            <dt>Earlier chats</dt>
            <dd data-code={work?.scope.scope.chats.kind}>{work ? chatsScopeWords(work) : 'No earlier chats'}</dd>
          </div>
          <div>
            <dt>Titles</dt>
            <dd>When the model asks for a list, POII sends the titles, lengths and dates of the files in scope, never their text.</dd>
          </div>
        </dl>
        {work && (work.scope.scope.files.kind === 'folder' || work.scope.scope.files.kind === 'project') ? (
          <p className="hint">A folder or a project is read as it is at each read: files filed there later are included; a file moved out is not.</p>
        ) : null}
        <p data-testid="ask-work-check-never">
          <strong>Never sent:</strong> anything marked never send to AI, also when the model asks for it.
        </p>
        <p className="hint">
          Narrowing what the model may read does not unsend what it already read: that stays in the chat and is sent again with later questions.
          To stop sending something this chat already read, mark it never send to AI, or start a new chat.
        </p>
      </section>

      <section className={`card ${c.part}`} aria-labelledby="ask-work-check-facts-heading">
        <h2 id="ask-work-check-facts-heading">The model and the limits</h2>
        <dl className={c.rows} data-testid="ask-preview-facts">
          <div>
            <dt>Task</dt>
            <dd data-code={p.task} title={codeTitle(aiTaskTerms, p.task)}>{labelOf(aiTaskTerms, p.task)}</dd>
          </div>
          <div>
            <dt>Provider and model</dt>
            <dd data-testid="ask-preview-model" data-tier={p.tier}>
              {providerLabel(p.provider)} · <span data-code={p.tier} title={codeTitle(aiTierTerms, p.tier)}>{tierLabel(p.tier)}</span> ·{' '}
              <span className="mono">{p.model}</span> · {pricesAsOf(p.priceVersion)}
              {p.tier !== p.defaultTier ? <span className="hint"> (the usual is {tierLabel(p.defaultTier)})</span> : null}
            </dd>
          </div>
          <div>
            <dt>The most this question may cost</dt>
            <dd data-testid="ask-work-check-turn-limit">
              {formatUsd(p.turnLimitUsd)}, set aside whole before the first step; what is not used is given back. The first step costs at most{' '}
              {formatUsd(p.estimatedCostUsd)} (about {n(p.inputTokensEstimate)} input tokens, at most {n(p.maxOutputTokens)} output tokens).
            </dd>
          </div>
          <div>
            <dt>Steps and reads</dt>
            <dd data-testid="ask-work-check-limits">
              At most {p.limits.maxRounds} steps and {p.limits.maxRequests} reads for one question; at most {n(p.limits.maxReadChars)} characters in
              one read and {n(p.limits.maxInputChars)} in one request. A question that reaches a limit stops; you can ask it to go on.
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
            <dt>This check ends</dt>
            <dd>{formatTime(p.expiresAt)}</dd>
          </div>
        </dl>
      </section>

      <section className={`card ${c.part}`} aria-labelledby="ask-work-check-request-heading">
        <h2 id="ask-work-check-request-heading">What is sent now</h2>
        {p.attachments.length ? (
          <ul className={s.attached} aria-label="The files attached to this message" data-testid="ask-work-check-attachments">
            {p.attachments.map(a => (
              <li key={a.sourceId} data-code={a.reason ?? a.outcome}>
                {a.readKey ? <span className="mono">{a.readKey}</span> : 'A file'}:{' '}
                {a.outcome === 'refused'
                  ? a.reason ? labelOf(chatReadRefusalTerms, a.reason) : labelOf(chatReadOutcomeTerms, 'refused')
                  : a.outcome === 'part' && a.startChar !== null && a.endChar !== null && a.totalChars !== null
                    ? `${labelOf(chatReadOutcomeTerms, 'part')}: characters ${n(a.startChar)} to ${n(a.endChar)} of ${n(a.totalChars)}; the model can ask for the rest`
                    : labelOf(chatReadOutcomeTerms, a.outcome)}
              </li>
            ))}
          </ul>
        ) : null}
        <p className="hint" data-testid="ask-work-check-own">
          {own ? 'Your own instructions for this chat are in the first message.' : 'This chat has no instructions of your own.'}{' '}
          {p.historyFrom > 1 ? `It carries the chat from question ${p.historyFrom} on` : 'It carries the whole chat'}
          {p.historyPlainTo ? `; up to question ${p.historyPlainTo} as plain text` : ''}.
        </p>
        {p.leftOut.length ? (
          <p className="hint" data-testid="ask-preview-left-out">
            {chatLeftOutTerms.left_out.label}: from {p.leftOut.length === 1 ? `question ${p.leftOut[0]!.turnNo}` : `questions ${p.leftOut.map(l => l.turnNo).join(', ')}`},
            replaced by a fixed line. {chatLeftOutTerms.left_out.meaning}
          </p>
        ) : null}
        <p className="hint mono break" data-testid="ask-preview-proof">
          {n(p.promptChars)} characters · sha256 {p.promptSha256} · envelope sha256 {p.envelopeSha256}
        </p>
        <AskWorkRequest head={{ tools: p.tools, instructions: p.instructions }} messages={p.messages} tense="will be sent" idPrefix="ask-work-check" />
        <p className="hint">{WORK_REQUEST_NOTE.replace('Each request also carried', 'Each request also carries')}</p>
      </section>

      {blocked ? (
        <p className="notice danger" role="alert" data-testid="ask-preview-blocked">
          Setting this question’s limit aside would go over the {blocked} spending limit, so it cannot be sent.
          {resetsAt ? ` The limit starts again ${formatTime(resetsAt)}.` : ''} Lower the question’s limit on the chat, or Find without AI.
        </p>
      ) : null}

      {!blocked && mayUseAi && once ? (
        <section className={`card ${c.part}`} aria-labelledby="ask-work-check-approve-heading" data-testid="ask-work-check-approve">
          <h2 id="ask-work-check-approve-heading">Ask once: approve for this chat</h2>
          <p data-testid="ask-work-check-sentence">
            After this page POII sends what the model asks to read from this scope without asking you each time. Every read is listed under What
            was sent.
          </p>
          <ActionForm action={approveWorkAction} aria-label="Approve for this chat and send" testId="ask-work-approve-form">
            {fixed}
            <input type="hidden" name="model" value={modelValue(p.provider, p.tier)} />
            <input type="hidden" name="drawnJob" value={drawnJob} />
            <label htmlFor="ask-work-ceiling">The approval’s own spending limit, in US dollars</label>
            <input
              id="ask-work-ceiling"
              name="ceiling"
              inputMode="decimal"
              autoComplete="off"
              maxLength={12}
              defaultValue={approval.ceilingDefault}
              aria-describedby="ask-work-ceiling-hint"
              data-testid="ask-ceiling"
            />
            <p className="hint" id="ask-work-ceiling-hint">
              POII stops sending under this approval before it would pass this amount, over every question of this chat. Whole cents from $0.01 to{' '}
              {approval.maxCeiling}. It never raises the daily or monthly limit.
            </p>
            <label htmlFor="ask-work-expiry">It ends after</label>
            <select id="ask-work-expiry" name="expiry" defaultValue={String(approval.expiry.find(e => e.isDefault)?.hours ?? '')} data-testid="ask-expiry">
              {approval.expiry.map(choice => (
                <option key={choice.hours} value={choice.hours}>
                  {choice.label}
                </option>
              ))}
            </select>
            <p className="hint">
              It covers this chat, this provider and model, and what the model may read now: reading more, a higher limit for one question or
              another model asks you again. It confirms nothing. Stop sharing with the model ends it at any time.
            </p>
            <div className={s.send}>
              <SubmitButton>Approve for this chat and send</SubmitButton>
            </div>
          </ActionForm>
          <p>
            <a href={previewHref(chatId, p.turnNo)} data-testid="ask-work-every-time">Ask every time instead</a>
            <span className="hint"> · POII then shows you what the model asks to read before every later step.</span>
          </p>
        </section>
      ) : null}

      {!blocked && mayUseAi && !once ? (
        <section className={`card ${c.part}`} aria-labelledby="ask-work-check-send-heading" data-testid="ask-work-check-every">
          <h2 id="ask-work-check-send-heading">Ask every time</h2>
          <p>
            POII sends this request when you press Send. Whenever the model then asks to read, POII shows you what it asks for, with titles and
            sizes, and the exact next request, and sends nothing until you choose.
          </p>
          <ActionForm action={sendTurnAction} aria-label={`Send question ${p.turnNo}`} testId="ask-preview-send">
            {fixed}
            <input type="hidden" name="how" value="every_request" />
            <input type="hidden" name="previewId" value={p.previewId} />
            <div className={s.send}>
              <SubmitButton>Send</SubmitButton>
            </div>
          </ActionForm>
          {canGrant ? (
            <p>
              <a href={previewHref(chatId, p.turnNo, 'approve')} data-testid="ask-work-once">Ask once instead</a>
              <span className="hint"> · approve for this chat on this page, and later reads go without asking.</span>
            </p>
          ) : null}
        </section>
      ) : null}

      <div className={s.actions}>
        <ActionForm action={sendTurnAction} aria-label={`Answer question ${p.turnNo} without AI`} testId="ask-preview-without-ai">
          {fixed}
          <input type="hidden" name="how" value="without_ai" />
          <SubmitButton className="secondary">Find without AI instead</SubmitButton>
        </ActionForm>
        <a href={back}>Back to the chat</a>
      </div>
    </>
  );
}
