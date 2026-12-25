// The places an answer rests on, as rows (ADR-0023 §6 and the prototype's "Sources in this answer"): the title first, its
// version or revision quietly under it, then its state as a tag at the end. Used by the evidence panel, by an answer
// without AI, and by "Where POII looked".
import type { ChatCitationLabel, ChatTurnItemView } from '@poii/contracts';
import { itemHref, itemName, placeWordsOf } from '@/lib/ai-ask';
import { chatCitationLabelTerms, codeTitle, labelOf } from '@/lib/labels';
import e from './chat.module.css';

/** What a statement or a place rests on, as a state tag (ADR-0023 §3): the word on its state's colour pair. */
export const LabelTag = ({ code, short = false }: { code: ChatCitationLabel; short?: boolean }) => {
  const label = labelOf(chatCitationLabelTerms, code);
  // In a row "From a source, not a record" shows its one telling word, as the prototype's rows do ("Source"); the whole
  // label is still the tag's text for a screen reader and for a copy.
  const cut = short ? /^(From a )(source)(, not a record)$/.exec(label) : null;
  return (
    <span className="tag" data-code={code} title={codeTitle(chatCitationLabelTerms, code)} data-testid="ask-label">
      {cut ? (
        <>
          <span className="visually-hidden">{cut[1]}</span>
          <span className={e.tagWord}>{cut[2]}</span>
          <span className="visually-hidden">{cut[3]}</span>
        </>
      ) : label}
    </span>
  );
};

/** A place's name in its two parts: "Meeting notes", then "revision 2" quietly under it; read as "Meeting notes, revision 2". */
export const PlaceWords = ({ title, detail }: { title: string; detail: string }) => (
  <>
    <span>{title}</span>
    {detail ? (
      <>
        <span className="visually-hidden">, </span>
        <span className={e.placeDetail}>{detail}</span>
      </>
    ) : null}
  </>
);

/** An item POII found, as a row: its words are the link that opens it, named as everywhere else; its state beside it. */
export function ItemRow({ item, testId }: { item: ChatTurnItemView; testId?: string }) {
  const href = itemHref(item);
  const words = <PlaceWords {...placeWordsOf(item)} />;
  return (
    <li data-testid={testId} data-code={item.label}>
      <div className={e.itemRow}>
        {href ? <a className={e.itemLink} href={href} aria-label={itemName(item)}>{words}</a> : <span className={e.itemLink}>{words}</span>}
        <LabelTag code={item.label} short />
      </div>
    </li>
  );
}
