'use client';

// "Copy the answer" (ADR-0023, the prototype's chat): copies an answer as plain text, as the page shows it: each
// statement with the numbers of the places it rests on, the words it quotes, then the numbered places. Read from the
// page itself, so the answer's words are not sent twice. Drawn with scripting only (chat.module.css hides it without):
// with nothing to copy with, the words can still be selected and copied by hand.
import { useState, type MouseEvent } from 'react';
import e from './chat.module.css';

function answerText(answer: Element): string {
  const places = new Map<string, string>();
  const statements = Array.from(answer.querySelectorAll('[data-testid="ask-statement"]')).map(statement => {
    const words = statement.querySelector('[data-copy="text"]')?.textContent?.trim() ?? '';
    const numbers: string[] = [];
    for (const chip of Array.from(statement.querySelectorAll('[data-cite]'))) {
      const no = chip.getAttribute('data-cite') ?? '';
      if (!numbers.includes(no)) numbers.push(no);
      places.set(no, (chip.getAttribute('aria-label') ?? '').replace(/^Source \d+: /, ''));
    }
    const quotes = Array.from(statement.querySelectorAll('[data-copy="quote"]')).map(q => `“${(q.textContent ?? '').trim()}”`);
    return [`${words}${numbers.length ? ` [${numbers.join(', ')}]` : ''}`, ...quotes].join('\n');
  });
  const sources = [...places].sort(([a], [b]) => Number(a) - Number(b)).map(([no, name]) => `[${no}] ${name}`);
  return [...statements, ...(sources.length ? [sources.join('\n')] : [])].join('\n\n');
}

export function CopyAnswer() {
  const [said, setSaid] = useState('');
  async function copy(event: MouseEvent<HTMLButtonElement>) {
    const answer = event.currentTarget.closest('[data-testid="ask-answer"]');
    try {
      if (!answer) throw new Error('no answer');
      await navigator.clipboard.writeText(answerText(answer));
      setSaid('Copied');
    } catch {
      setSaid('Not copied: select the answer and copy it');
    }
  }
  return (
    <span className={e.copy}>
      <button type="button" className={e.iconButton} onClick={copy} title="Copy the answer" data-testid="ask-copy">
        <svg className="icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1z" />
          <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
        </svg>
        <span className="visually-hidden">Copy the answer</span>
      </button>
      <span className={e.copied} role="status" data-testid="ask-copied">{said}</span>
    </span>
  );
}
