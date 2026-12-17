// A mark of the chat's text as a row (ADR-0023 §6: a row leads with the words, then its tags): the record's sentence,
// then its kind and state in one tag on the state's colour pair, the whole row a link to the mark in the reading view.
// With `words`, the marked words follow in the marker. Used under an answer and in the evidence panel's Marks.
import type { ReadingMark } from '@poii/contracts';
import { codeTitle, labelOf, markStateTerms, recordKindTerms } from '@/lib/labels';
import type { MarkState } from '@/lib/reading';
import { shortQuote } from '@/lib/short-quote';
import e from './chat.module.css';

export function MarkRow({ mark, state, href, words, testId }: { mark: ReadingMark; state: MarkState; href: string; words?: string | null; testId: string }) {
  return (
    <li data-testid={testId} data-state={state}>
      <a className={e.row} href={href}>
        <span className={e.rowWords}>{mark.record.title}</span>
        <span className="tag" data-code={state} title={codeTitle(markStateTerms, state)}>
          {labelOf(recordKindTerms, mark.record.kind)}, {labelOf(markStateTerms, state).toLowerCase()}
        </span>
        <span className="visually-hidden">, open in the reading view</span>
      </a>
      {words ? (
        <p className={e.rowQuote}>
          <mark>{shortQuote(words, 160)}</mark>
        </p>
      ) : null}
    </li>
  );
}
