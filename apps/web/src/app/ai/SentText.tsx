// ADR-0019 §6: "What was sent", with every reply and on its own page. The API rebuilds the request from what it keeps
// and gives the text only when its sha256 equals the one stored, all or nothing, after disclosure runs again: a source
// or record marked never send to AI since is never shown here. Without the text it says why, in one plain sentence.
// ADR-0023 §6: the length, the sha256, the request id and the codes are under "Technical details", after the text.
import type { ReactNode } from 'react';
import type { AiSentView } from '@poii/contracts';
import { TechnicalDetails, type TechnicalRow } from '@/components/TechnicalDetails';
import { aiSentUnavailableTerms, codeTitle, labelOf } from '@/lib/labels';
import { requestNote, unavailableWords } from './logic';
import x from '@/components/ai/ExactText.module.css';

/**
 * The ids, hashes and codes of one request, for its "Technical details": the length and the sha256 of what was sent
 * (`proofTestId` marks the sha256), the request id, the model id, the characters of the file and the codes.
 */
export function sentTechnicalRows(view: AiSentView, proofTestId = 'ai-sent-proof'): TechnicalRow[] {
  const length = view.promptChars ?? view.promptText?.length ?? null;
  const codes = [view.task, view.tier, view.consentMode, view.outcome, view.basis].filter(Boolean).join(' · ');
  return [
    ['Length', length !== null ? `${length.toLocaleString('en-US')} characters` : null],
    ['SHA-256', <span data-testid={proofTestId}>{view.promptSha256}</span>],
    ['Request id', view.previewId],
    ['Model id', view.model],
    ['Characters of the file', view.startChar !== null && view.endChar !== null && view.task !== 'ask' ? `${view.startChar.toLocaleString('en-US')}–${view.endChar.toLocaleString('en-US')}` : null],
    ['Codes', codes],
  ];
}

/** The text, or the reason there is none, then the page's own `note`, then its Technical details. */
export function SentText({ view, note }: { view: AiSentView; note?: ReactNode }) {
  if (view.promptText === null) {
    return (
      <>
        <div className="notice warn" role="status" data-testid="ai-sent-unavailable" data-code={view.unavailableReason ?? undefined}>
          <strong title={codeTitle(aiSentUnavailableTerms, view.unavailableReason)}>{labelOf(aiSentUnavailableTerms, view.unavailableReason) || 'Not shown'}.</strong>{' '}
          {unavailableWords(view)}
        </div>
        {note}
        <TechnicalDetails rows={sentTechnicalRows(view)} testId="ai-sent-technical" />
      </>
    );
  }
  return (
    <>
      {/* Its own scroll box: focusable and named, so the keyboard can scroll it too. */}
      <pre className={`source ${x.text}`} data-testid="ai-sent-text" role="region" aria-label="The text that was sent" tabIndex={0}>
        {view.promptText}
      </pre>
      <p className="hint">{requestNote(view.maxOutputTokens)}</p>
      {note}
      <TechnicalDetails rows={sentTechnicalRows(view)} testId="ai-sent-technical" />
    </>
  );
}
