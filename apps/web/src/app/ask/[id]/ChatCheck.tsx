// "Check before it is sent" for a question of a chat, as a short sheet over the chat (owner decision 34, ADR-0020 §9).
// With JavaScript, Send in "Ask every time" saves the question and opens the chat with this sheet (`?check=<n>`,
// lib/ai-ask.ts checkSheetHref). The page makes the question's preview as it draws the sheet, as
// the full page does on every visit (the API keeps no preview's text and gives none back), and the sheet's Send sends
// that preview. In one line: what is sent, to which model, at most what it costs and what is left today, in the words
// of the full page's docked bar. Then "See everything that will be sent" (the full page, every word of the request),
// Send and Cancel. Nothing is sent until Send; Cancel leaves the question in the chat, not sent, with its own Send.
// Without JavaScript Send opens the full page instead, as before.
//
// Drawn as the evidence is over a phone (chat.module.css): a sheet from the foot of the screen over a dimmed page, its
// top at 40% of the screen or lower, never over the page's head row; the message box under it is hidden until it
// closes. It takes focus when it opens (CheckFocus).
import type { AiUsageResponse, ChatTurnPreviewResponse } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { explainAiCode } from '@/app/ai/logic';
import { CHECK_SHEET_ID, checkSummary, previewHref } from '@/lib/ai-ask';
import { capWarning } from '@/lib/ai-spending';
import type { Result } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { sendTurnAction } from '../actions';
import e from './chat.module.css';
import { CheckFocus } from './CheckFocus';

type Props = {
  chatId: string;
  turnNo: number;
  preview: Result<ChatTurnPreviewResponse>;
  usage: Result<AiUsageResponse> | null;
  /** The chat at the question, the sheet closed. */
  cancelHref: string;
};

export function ChatCheck({ chatId, turnNo, preview, usage, cancelHref }: Props) {
  const p = preview.ok ? preview.data : null;
  const blocked = p ? capWarning(p) : null;
  const resets = blocked && usage?.ok ? (blocked === 'daily' ? usage.data.dayResetsAt : usage.data.monthResetsAt) : null;
  const explanation = preview.ok ? null : explainAiCode(preview.problem.code);
  return (
    <>
      {/* The chat dimmed under the sheet; a press on it cancels, as Cancel does. Not a second stop for the keyboard or a
          screen reader: Cancel is the one. */}
      <a className={e.checkScrim} href={cancelHref} tabIndex={-1} aria-hidden="true" data-testid="ask-check-scrim" />
      <section
        id={CHECK_SHEET_ID}
        className={e.checkSheet}
        aria-labelledby="ask-check-heading"
        tabIndex={-1}
        data-testid="ask-check"
        data-turn={turnNo}
        data-preview={p?.previewId}
      >
        <span className={e.handle} aria-hidden="true" />
        <h2 id="ask-check-heading">Check before it is sent</h2>
        {preview.ok ? (
          <>
            <p className={e.checkSummary} data-testid="ask-check-summary">{checkSummary(preview.data)}</p>
            {blocked ? (
              <p className="notice danger" role="alert" data-testid="ask-check-blocked">
                This would go over the {blocked} spending limit, so it cannot be sent.{resets ? ` The limit starts again ${formatTime(resets)}.` : ''} “Find only,
                no AI” still answers.
              </p>
            ) : null}
            <p className={e.checkAll}>
              <a href={previewHref(chatId, turnNo)} data-testid="ask-check-all">See everything that will be sent</a>
            </p>
          </>
        ) : (
          <>
            <ProblemNotice problem={preview.problem} title="POII cannot prepare this question for sending. Nothing was sent." />
            {explanation ? <p className="hint">{explanation}</p> : null}
          </>
        )}
        <div className={e.checkActions}>
          {p && !blocked ? (
            <ActionForm action={sendTurnAction} aria-label={`Send question ${turnNo}`} testId="ask-check-send">
              <input type="hidden" name="formKey" value={crypto.randomUUID()} />
              <input type="hidden" name="chatId" value={chatId} />
              <input type="hidden" name="turnNo" value={turnNo} />
              <input type="hidden" name="how" value="every_request" />
              <input type="hidden" name="previewId" value={p.previewId} />
              <SubmitButton>Send</SubmitButton>
            </ActionForm>
          ) : null}
          <a className="button secondary" href={cancelHref} data-testid="ask-check-cancel">Cancel</a>
        </div>
      </section>
      <CheckFocus target={CHECK_SHEET_ID} />
    </>
  );
}
