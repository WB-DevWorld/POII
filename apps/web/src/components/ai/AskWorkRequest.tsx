// ADR-0024 §3 and §11: a request of "Work with a model" as it would be sent ("Check before it is sent") or as it was sent
// ("What was sent"): the read requests the model may make, folded; the instructions POII sends first, folded; then every
// message in order, each in its own scroll box that the keyboard can reach. An earlier step's reply is shown only by its
// sha256 and the number of its items (the model's reasoning is never shown); the results of reads are shown as sent.
// Everything is text, never HTML: what a source, a file or an answer says is data.
import type { ChatWorkMessage } from '@poii/contracts';
import s from '@/app/ask/ask.module.css';
import x from '@/components/ai/ExactText.module.css';

type Tool = { name: string; description: string; parameters: Record<string, unknown> };

type Props = {
  /** The read requests' definitions and the instructions; null to show only the messages (what a later step added). */
  head: { tools: readonly Tool[]; instructions: string } | null;
  messages: readonly ChatWorkMessage[];
  /** "will be sent" before sending, "was sent" after. */
  tense: 'will be sent' | 'was sent';
  /** Makes the headings' ids unique where several requests share a page. */
  idPrefix: string;
  /** The number of the first message shown (a later step's messages follow the request before it). */
  firstNo?: number;
};

function heading(message: ChatWorkMessage): string {
  switch (message.kind) {
    case 'user':
      return 'your message, with what POII sends with it';
    case 'assistant':
      return 'an earlier answer';
    case 'reply':
      return 'the model’s reply in the step before';
    default:
      return 'what POII sent back for the reads';
  }
}

export function AskWorkRequest({ head, messages, tense, idPrefix, firstNo = 1 }: Props) {
  const total = firstNo - 1 + messages.length;
  return (
    <div className={s.request} data-testid="ask-work-request">
      {head ? (
        <>
          <details className={s.more}>
            <summary>The read requests the model may make ({head.tools.length})</summary>
            {head.tools.map(tool => (
              <section key={tool.name} aria-labelledby={`${idPrefix}-tool-${tool.name}`}>
                <h3 id={`${idPrefix}-tool-${tool.name}`} className="mono">{tool.name}</h3>
                <p className={s.statementText}>{tool.description}</p>
                <pre className={`source ${x.text}`} role="region" aria-label={`What ${tool.name} takes`} tabIndex={0}>
                  {JSON.stringify(tool.parameters, null, 2)}
                </pre>
              </section>
            ))}
          </details>
          <details className={s.more}>
            <summary>The instructions POII sends first ({head.instructions.length.toLocaleString('en-US')} characters)</summary>
            <pre className={`source ${x.text}`} role="region" aria-label="The instructions that are sent first" tabIndex={0} data-testid="ask-work-request-instructions">
              {head.instructions}
            </pre>
          </details>
        </>
      ) : null}
      {messages.map((message, i) => {
        const no = firstNo + i;
        const hid = `${idPrefix}-message-${no}`;
        return (
          <section key={no} aria-labelledby={hid} data-testid="ask-work-message" data-kind={message.kind}>
            <h3 id={hid}>
              Message {no}
              {head ? ` of ${total}` : ''}: {heading(message)}
            </h3>
            {message.kind === 'user' || message.kind === 'assistant' ? (
              <pre className={`source ${x.text}`} role="region" aria-label={`Message ${no}, the text that ${tense}`} tabIndex={0}>
                {message.text}
              </pre>
            ) : message.kind === 'reply' ? (
              <p className="hint mono break">
                {message.itemCount} item{message.itemCount === 1 ? '' : 's'}, returned as received · sha256 {message.replySha256}. The model’s own
                reasoning is never shown.
              </p>
            ) : (
              <>
                {message.results.map((result, j) => (
                  <pre
                    key={`${result.callId}-${j}`}
                    className={`source ${x.text}`}
                    role="region"
                    aria-label={`Message ${no}, the result of read ${j + 1}, the text that ${tense}`}
                    tabIndex={0}
                  >
                    {result.text}
                  </pre>
                ))}
                {message.note ? <p className={s.statementText}>{message.note}</p> : null}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}
