// ADR-0019 §6 and ADR-0020 §3: an Ask POII request as it would be sent (a turn's preview) or as it was sent (What was
// sent): the system part, folded, then every message in order, history included, each in its own scroll box that the
// keyboard can reach. The text is shown as text, never as HTML: what a source or an answer says is data.
import type { AiMessage } from '@poii/contracts';
import s from '@/app/ask/ask.module.css';
import x from '@/components/ai/ExactText.module.css';

type Props = {
  system: string;
  messages: readonly AiMessage[];
  /** "will be sent" before sending, "was sent" after. */
  tense: 'will be sent' | 'was sent';
};

const roleWords = (role: AiMessage['role']) => (role === 'user' ? 'your question, with what POII found' : 'an earlier answer');

export function AskRequest({ system, messages, tense }: Props) {
  return (
    <div className={s.request} data-testid="ask-request">
      <details className={s.more}>
        <summary className="fold">The instructions POII sends first ({system.length.toLocaleString('en-US')} characters)</summary>
        <pre className={`source ${x.text}`} role="region" aria-label="The instructions that are sent first" tabIndex={0} data-testid="ask-request-system">
          {system}
        </pre>
      </details>
      {messages.map((message, i) => (
        <section key={i} aria-labelledby={`request-message-${i + 1}`}>
          <h3 id={`request-message-${i + 1}`}>
            Message {i + 1} of {messages.length}: {roleWords(message.role)}
          </h3>
          <pre
            className={`source ${x.text}`}
            role="region"
            aria-label={`Message ${i + 1}, the text that ${tense}`}
            tabIndex={0}
            data-testid="ask-request-message"
            data-role={message.role}
          >
            {message.text}
          </pre>
        </section>
      ))}
    </div>
  );
}
