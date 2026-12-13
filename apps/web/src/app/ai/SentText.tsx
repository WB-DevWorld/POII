// ADR-0019 §6: "What was sent", with every reply and on its own page. The API rebuilds the request from what it keeps
// and gives the text only when its sha256 equals the one stored, all or nothing, after disclosure runs again: a source
// or record marked never send to AI since is never shown here. Without the text it says why, in one plain sentence.
import type { AiSentView } from '@poii/contracts';
import { aiSentUnavailableTerms, codeTitle, labelOf } from '@/lib/labels';
import { requestNote, unavailableWords } from './logic';

/** The text with its length and sha256, or the reason there is none. */
export function SentText({ view }: { view: AiSentView }) {
  if (view.promptText === null) {
    return (
      <div className="notice warn" role="status" data-testid="ai-sent-unavailable" data-code={view.unavailableReason ?? undefined}>
        <strong title={codeTitle(aiSentUnavailableTerms, view.unavailableReason)}>{labelOf(aiSentUnavailableTerms, view.unavailableReason) || 'Not shown'}.</strong>{' '}
        {unavailableWords(view)}
        <div className="hint mono break">sha256 {view.promptSha256}</div>
      </div>
    );
  }
  return (
    <>
      <p className="hint mono break" data-testid="ai-sent-proof">
        {view.promptText.length} characters · sha256 {view.promptSha256}
      </p>
      {/* Its own scroll box: focusable and named, so the keyboard can scroll it too. */}
      <pre className="source" data-testid="ai-sent-text" role="region" aria-label="The text that was sent" tabIndex={0}>
        {view.promptText}
      </pre>
      <p className="hint">{requestNote(view.maxOutputTokens)}</p>
    </>
  );
}
