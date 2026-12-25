// ADR-0023 §2 and §4: a chat sits beside its evidence. One panel with three views of one question's evidence: "Where it
// was said" (the passages and records its answer cites, each with its quote and a link to the place), "Marks" (what is
// marked in the chat's text, each opening in the reading view) and "What was sent" (the request, as its own page shows
// it). Beside the chat on a desktop; on a tablet it slides over the chat from the side, and on a phone it is a sheet
// from the foot of the screen, opened and closed by links (chat.module.css), so it works without JavaScript. Each view
// is a link too: the server draws the one asked for.
//
// Nothing here confirms or approves: a chat can suggest records, never confirm them. Everything a source or an answer
// says is rendered as text, never as HTML.
//
// The New look (the prototype's `#pane`): the three views as a segmented switch, with the count of marks in a bubble;
// a full-height column beside the chat on a desktop; over the chat from the side with a close button and a dimmed page
// that closes it on a tablet; a sheet of 84% of the screen with a handle on a phone. "Where it was said" opens at one
// place of the answer (the number of a citation's chip): its label, its name, the quoted words in the marker with the
// words around them, who said it, where and when, and "Open where it was said"; for a record, the passage it rests on,
// told the same way, and "Open the record". A fact POII does not hold has no row. Then "Sources in this answer", the
// numbered places as rows. Marks are rows that lead with the record's sentence.
import type { ReactNode } from 'react';
import type { AiSentView, ChatEvidenceView, ChatTurnView, ReadingMark, RecordDetail } from '@poii/contracts';
import { AskRequest } from '@/components/ai/AskRequest';
import { AskWorkSent } from '@/components/ai/AskWorkSent';
import { RetoldTag } from '@/components/Badges';
import { Icon } from '@/components/Icon';
import { requestNote, unavailableWords } from '@/app/ai/logic';
import {
  chatReadingHref, citedByWords, EVIDENCE_ANCHOR, EVIDENCE_VIEWS, evidenceHref, sentHref, type EvidenceView,
  type NumberedPlace,
} from '@/lib/ai-ask';
import { formatUsd, providerLabel, tierLabel } from '@/lib/ai-spending';
import { placeSuffix } from '@/lib/file-parts';
import { actorName, formatTime } from '@/lib/format';
import { aiConsentModeTerms, aiSentUnavailableTerms, codeTitle, labelOf, statedRoleTerms } from '@/lib/labels';
import type { MarkState } from '@/lib/reading';
import { readWhereSaidHref } from '@/lib/rows';
import e from './chat.module.css';
import { MarkRow } from './MarkRow';
import { ItemRow, LabelTag, PlaceWords } from './PlaceRow';

type Props = {
  chatId: string;
  /** The `before` of the page, kept by every link of the panel. */
  before: number | null;
  /** The question whose evidence is shown; none while the chat has no question. */
  turn: ChatTurnView | undefined;
  view: EvidenceView;
  /** Opened by a link: drawn over the chat on a phone and a tablet (beside it on a desktop, always). */
  open: boolean;
  /** The chat's marks; null when they could not be loaded. */
  marks: ReadingMark[] | null;
  /** The chat's text, for the words each mark covers; null when it could not be loaded. */
  text: string | null;
  stateOf: (mark: ReadingMark) => MarkState;
  /** "What was sent" for the question, read only for that view; null when nothing was sent. */
  sent: AiSentView | null;
  /** The answer's places, numbered as its chips are (lib/ai-ask.ts numberedPlaces). */
  places: NumberedPlace[];
  /** The place "Where it was said" opens at, and the words around it with who said them (null: not known). */
  focus: NumberedPlace | undefined;
  focusContext: ChatEvidenceView['place'];
  /** Where that place is a record: the record, for the passage it rests on (null: not read). */
  focusRecord: RecordDetail | null;
  /** Where "Close" leads: the chat at the question, the panel closed. */
  closeHref: string;
};

const VIEW_WORDS: Record<EvidenceView, string> = { where: 'Where it was said', marks: 'Marks', sent: 'What was sent' };

/** A number in an accent bubble, as the answer's chips draw it. */
const Num = ({ no }: { no: number }) => <span className={e.num}>{no}</span>;

type Row = [name: string, value: ReactNode];

/** What is known of a passage: who said it and in which message, where the text is a conversation, and its source. */
function passageRows(place: NumberedPlace, context: NonNullable<ChatEvidenceView['place']>): Row[] {
  const said = context.message;
  return [
    ...(said ? ([['Who said it', said.speaker]] as Row[]) : []),
    ['Where', said ? `${context.sourceTitle}, message ${said.index}` : `${context.sourceTitle}${place.detail ? `, ${place.detail}` : ''}`],
    ...(said?.at ? ([['When', formatTime(said.at)]] as Row[]) : []),
  ];
}

/** What is known of a record: who said it, as its own page tells it, where it was said, when it was recorded, and who confirmed it. */
function recordRows(record: RecordDetail, evidence: RecordDetail['evidence'][number] | undefined): Row[] {
  const confirmed = record.approvals[record.approvals.length - 1];
  return [
    ['Who said it', record.statedByDisplayName ? actorName(record.statedByDisplayName) : labelOf(statedRoleTerms, record.statedRole)],
    ...(evidence?.sourceTitle ? ([['Where', <>{evidence.sourceTitle}{placeSuffix(evidence.locator)}{evidence.retold ? <> <RetoldTag /></> : null}</>]] as Row[]) : []),
    ['Recorded', formatTime(record.recordedAt)],
    ...(confirmed ? ([['Confirmed', `${actorName(confirmed.approvedByDisplayName)}, ${formatTime(confirmed.approvedAt)}`]] as Row[]) : []),
  ];
}

/**
 * The place "Where it was said" opens at: its number and state, its name, the words in the marker, what is known of it,
 * and the way there. A record shows the passage it rests on, read with the page (`record`; null when it was not).
 */
function Place({ place, context, record }: { place: NumberedPlace; context: ChatEvidenceView['place']; record: RecordDetail | null }) {
  const evidence = record?.evidence.find(x => x.available && x.role === 'primary') ?? record?.evidence.find(x => x.available);
  const said = evidence ? readWhereSaidHref(evidence) : null;
  const quote = place.quote ?? (evidence?.locator.excerpt || null);
  const rows = record ? recordRows(record, evidence) : context ? passageRows(place, context) : [];
  const open = place.recordId ? said : place.href;
  return (
    <article className={e.place} data-testid="ask-where-place" data-code={place.label} data-cite={place.no} aria-labelledby={`ask-place-${place.no}`}>
      <p className={e.placeTop}>
        <Num no={place.no} />
        <LabelTag code={place.label} />
      </p>
      <h3 id={`ask-place-${place.no}`} className={e.placeTitle}><PlaceWords title={place.title} detail={place.detail} /></h3>
      {quote ? (
        <div>
          <h4 className={e.passageHeading}>{place.recordId ? 'The passage it rests on' : 'The passage'}</h4>
          <p className={e.passage} data-testid="ask-where-passage">
            {context?.before ? <span className={e.around}>{context.before}</span> : null}
            <mark>{quote}</mark>
            {context?.after ? <span className={e.around}>{context.after}</span> : null}
          </p>
        </div>
      ) : null}
      {rows.length ? (
        <dl className={e.pairs} data-testid="ask-where-facts">
          {rows.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {open ? <a className={`${e.ghost} ${e.wide}`} href={open} data-testid="ask-where-open">Open where it was said</a> : null}
      {place.recordId && place.href ? (
        <a className={open ? e.placeMore : `${e.ghost} ${e.wide}`} href={place.href} data-testid="ask-where-record">Open the record</a>
      ) : null}
      {place.href ? null : <p className="hint">No longer available: what it named was deleted.</p>}
      <p className="hint">{citedByWords(place.statements)}</p>
    </article>
  );
}

function Where({ chatId, before, turn, places, focus, context, record }: {
  chatId: string; before: number | null; turn: ChatTurnView | undefined; places: NumberedPlace[]; focus: NumberedPlace | undefined;
  context: ChatEvidenceView['place']; record: RecordDetail | null;
}) {
  if (!turn) return <p className="hint">This chat has no questions yet.</p>;
  if (!turn.answer) {
    return <p className="hint" data-testid="ask-where-none">{turn.state === 'waiting' ? 'The answer is on its way.' : 'This question has no answer yet.'}</p>;
  }
  if (turn.state === 'answered_without_ai') {
    return turn.items.length ? (
      <ul className={e.rows} data-testid="ask-where">
        {turn.items.map(item => <ItemRow key={item.key} item={item} testId="ask-where-item" />)}
      </ul>
    ) : (
      <p className="hint" data-testid="ask-where-none">POII found nothing that covers this question.</p>
    );
  }
  if (!places.length || !focus) return <p className="hint" data-testid="ask-where-none">This answer cites nothing.</p>;
  return (
    <div className={e.where} data-testid="ask-where">
      <Place place={focus} context={context} record={record} />
      <section aria-labelledby="ask-where-list-heading">
        <h3 id="ask-where-list-heading" className={e.smallHeading}>Sources in this answer</h3>
        <ol className={e.rows}>
          {places.map(p => (
            <li key={p.key} data-testid="ask-where-item" data-code={p.label} data-cite={p.no}>
              <a
                className={e.row}
                href={evidenceHref(chatId, { before, view: 'where', turn: turn.turnNo, cite: p.no })}
                aria-current={p.no === focus.no ? 'true' : undefined}
              >
                <Num no={p.no} />
                <span className={e.rowWords}><PlaceWords title={p.title} detail={p.detail} /></span>
                <LabelTag code={p.label} short />
              </a>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Marks({ chatId, marks, text, stateOf }: { chatId: string; marks: ReadingMark[] | null; text: string | null; stateOf: (mark: ReadingMark) => MarkState }) {
  if (marks === null) return <p className="hint">The chat&apos;s marks could not be loaded.</p>;
  if (!marks.length) {
    return (
      <p className="hint" data-testid="ask-marks-none">
        Nothing in this chat is marked. Mark a passage in the <a href={chatReadingHref(chatId)}>reading view</a>.
      </p>
    );
  }
  return (
    <ul className={e.rows} data-testid="ask-marks">
      {marks.map(m => (
        <MarkRow
          key={m.evidenceId}
          mark={m}
          state={stateOf(m)}
          href={chatReadingHref(chatId, m.evidenceId)}
          words={text && m.endChar > m.startChar ? text.slice(m.startChar, m.endChar) : null}
          testId="ask-marks-item"
        />
      ))}
    </ul>
  );
}

function Sent({ chatId, turn, sent }: { chatId: string; turn: ChatTurnView | undefined; sent: Props['sent'] }) {
  if (!turn || !turn.previewId || turn.state === 'waiting' || !sent) {
    return (
      <p className="hint" data-testid="ask-evidence-nothing-sent">
        {turn?.state === 'waiting' ? 'The question is on its way: what was sent shows here once it has an answer.' : 'Nothing was sent to an AI provider for this question.'}
      </p>
    );
  }
  const page = <a href={sentHref(chatId, turn.turnNo)}>What was sent, on its own page</a>;
  const view = sent;
  return (
    <div data-testid="ask-evidence-sent">
      <p data-testid="ask-evidence-sent-lede">Exactly what left POII for this reply. Sources marked never send to AI stay out.</p>
      <dl className={e.pairs}>
        <div>
          <dt>When</dt>
          <dd>{formatTime(view.sentAt)}</dd>
        </div>
        <div>
          <dt>Provider and model</dt>
          <dd>
            {providerLabel(view.provider)}
            {view.tier ? ` · ${tierLabel(view.tier)}` : ''}
          </dd>
        </div>
        <div>
          <dt>How POII asked</dt>
          <dd data-code={view.consentMode} title={codeTitle(aiConsentModeTerms, view.consentMode)}>{labelOf(aiConsentModeTerms, view.consentMode)}</dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd>{view.costUsd !== null ? formatUsd(view.costUsd) : '—'}</dd>
        </div>
      </dl>
      {view.work ? (
        <AskWorkSent work={view.work} view={view} idPrefix="ask-evidence-work" level={3} />
      ) : view.system && view.messages ? (
        <>
          <AskRequest system={view.system} messages={view.messages} tense="was sent" />
          <p className="hint">{requestNote(view.maxOutputTokens)}</p>
        </>
      ) : (
        <p className="notice warn" data-code={view.unavailableReason ?? undefined}>
          <strong title={codeTitle(aiSentUnavailableTerms, view.unavailableReason)}>{labelOf(aiSentUnavailableTerms, view.unavailableReason) || 'Not shown'}.</strong>{' '}
          {unavailableWords(view)}
        </p>
      )}
      <p className={e.placeLink}>{page}</p>
    </div>
  );
}

export function ChatEvidence({ chatId, before, turn, view, open, marks, text, stateOf, sent, places, focus, focusContext, focusRecord, closeHref }: Props) {
  // The count of marks in a bubble; read out as "Marks (3)", as the words were before.
  const views: Array<{ view: EvidenceView; words: ReactNode }> = EVIDENCE_VIEWS.map(v => ({
    view: v,
    words: v === 'marks' && marks ? (
      <>
        {VIEW_WORDS.marks}{' '}
        <span className={e.count}>
          <span className="visually-hidden">(</span>
          {marks.length}
          <span className="visually-hidden">)</span>
        </span>
      </>
    ) : VIEW_WORDS[v],
  }));
  return (
    <>
    {/* On a phone and a tablet the open panel dims the chat; a press beside it closes it, as "Close" does. Not a second
        stop for the keyboard or a screen reader: "Close" is the one. */}
    {open ? <a className={e.scrim} href={closeHref} tabIndex={-1} aria-hidden="true" data-testid="ask-evidence-scrim" /> : null}
    <section
      id={EVIDENCE_ANCHOR}
      className={`${e.evidence}${open ? ` ${e.open}` : ''}`}
      aria-labelledby="ask-evidence-heading"
      data-testid="ask-evidence"
      data-view={view}
      data-turn={turn?.turnNo}
    >
      <span className={e.handle} aria-hidden="true" />
      <h2 id="ask-evidence-heading" className="visually-hidden">{turn ? `Evidence for question ${turn.turnNo}` : 'Evidence'}</h2>
      <a className={e.close} href={closeHref} data-testid="ask-evidence-close">
        <Icon name="close" />
        <span className="visually-hidden">Close the evidence</span>
      </a>
      <nav aria-label="Evidence views" className={e.viewsNav}>
        <ul className={e.views}>
          {views.map(v => (
            <li key={v.view}>
              <a
                href={evidenceHref(chatId, { before, view: v.view, turn: turn?.turnNo })}
                aria-current={v.view === view ? 'page' : undefined}
                data-view={v.view}
                data-testid="ask-evidence-view"
              >
                {v.words}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      {view === 'where' ? (
        <Where chatId={chatId} before={before} turn={turn} places={places} focus={focus} context={focusContext} record={focusRecord} />
      ) : view === 'marks' ? (
        <Marks chatId={chatId} marks={marks} text={text} stateOf={stateOf} />
      ) : (
        <Sent chatId={chatId} turn={turn} sent={sent} />
      )}
      <p className={`hint ${e.paneFoot}`}>A chat can suggest records, never confirm them: a person confirms them in the reading view.</p>
    </section>
    </>
  );
}
