// ADR-0023 §2 and §4: a chat sits beside its evidence. One panel with three views of one question's evidence: "Where it
// was said" (the passages and records its answer cites, each with its quote and a link to the place), "Marks" (what is
// marked in the chat's text, each opening in the reading view) and "What was sent" (the request, as its own page shows
// it). Beside the chat on a desktop; on a tablet it slides over the chat from the side, and on a phone it is a sheet
// from the foot of the screen, opened and closed by links (chat.module.css), so it works without JavaScript. Each view
// is a link too: the server draws the one asked for.
//
// Nothing here confirms or approves: a chat can suggest records, never confirm them. Everything a source or an answer
// says is rendered as text, never as HTML.
import type { ReactNode } from 'react';
import type { AiSentView, ChatCitationLabel, ChatTurnView, ReadingMark } from '@poii/contracts';
import { AskRequest } from '@/components/ai/AskRequest';
import { AskWorkSent } from '@/components/ai/AskWorkSent';
import { ProblemNotice } from '@/components/ProblemNotice';
import { requestNote, unavailableWords } from '@/app/ai/logic';
import {
  chatReadingHref, EVIDENCE_ANCHOR, EVIDENCE_VIEWS, evidenceHref, itemHref, itemName, placeHref, placeName, sentHref, type EvidenceView,
} from '@/lib/ai-ask';
import { formatUsd, providerLabel, tierLabel } from '@/lib/ai-spending';
import type { Result } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { aiConsentModeTerms, aiSentUnavailableTerms, codeTitle, labelOf, markStateTerms, recordKindTerms, shapeOf } from '@/lib/labels';
import type { MarkState } from '@/lib/reading';
import s from '../ask.module.css';
import e from './chat.module.css';
import { LabelTag } from './ChatTurn';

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
  stateOf: (mark: ReadingMark) => MarkState;
  /** "What was sent" for the question, read only for that view; null when nothing was sent. */
  sent: Result<AiSentView> | null;
  /** Where "Close" leads: the chat at the question, the panel closed. */
  closeHref: string;
};

const VIEW_WORDS: Record<EvidenceView, string> = { where: 'Where it was said', marks: 'Marks', sent: 'What was sent' };

/** One place an answer cites, with every statement that cites it. */
type Place = { key: string; href: string | null; name: string; label: ChatCitationLabel; quote: string | null; statements: number[] };

function placesOf(turn: ChatTurnView): Place[] {
  const places = new Map<string, Place>();
  for (const st of turn.answer?.statements ?? []) {
    for (const c of st.citations) {
      const href = placeHref(c);
      const key = `${href ?? placeName(c)}\u0000${c.quote ?? ''}`;
      const place = places.get(key);
      if (place) {
        if (!place.statements.includes(st.statementNo)) place.statements.push(st.statementNo);
      } else {
        places.set(key, { key, href, name: placeName(c), label: c.label, quote: c.quote, statements: [st.statementNo] });
      }
    }
  }
  return [...places.values()];
}

function Where({ turn }: { turn: ChatTurnView | undefined }) {
  if (!turn) return <p className="hint">This chat has no questions yet.</p>;
  if (!turn.answer) {
    return <p className="hint" data-testid="ask-where-none">{turn.state === 'waiting' ? 'The answer is on its way.' : 'This question has no answer yet.'}</p>;
  }
  if (turn.state === 'answered_without_ai') {
    return turn.items.length ? (
      <ul className={e.places} data-testid="ask-where">
        {turn.items.map(item => {
          const href = itemHref(item);
          return (
            <li key={item.key} data-testid="ask-where-item" data-code={item.label}>
              <p className={e.placeHead}>
                <LabelTag code={item.label} /> {href ? <a href={href}>{itemName(item)}</a> : <span>{itemName(item)}</span>}
              </p>
            </li>
          );
        })}
      </ul>
    ) : (
      <p className="hint" data-testid="ask-where-none">POII found nothing that covers this question.</p>
    );
  }
  const places = placesOf(turn);
  if (!places.length) return <p className="hint" data-testid="ask-where-none">This answer cites nothing.</p>;
  return (
    <ul className={e.places} data-testid="ask-where">
      {places.map(p => (
        <li key={p.key} data-testid="ask-where-item" data-code={p.label}>
          <p className={e.placeHead}>
            <LabelTag code={p.label} /> {p.href ? <a href={p.href}>{p.name}</a> : <span>{p.name}</span>}
          </p>
          {p.quote ? <blockquote className={s.quote}>{p.quote}</blockquote> : null}
          <p className="hint">
            {p.statements.length === 1 ? `Cited by statement ${p.statements[0]}` : `Cited by statements ${p.statements.join(', ')}`}
          </p>
        </li>
      ))}
    </ul>
  );
}

function Marks({ chatId, marks, stateOf }: { chatId: string; marks: ReadingMark[] | null; stateOf: (mark: ReadingMark) => MarkState }) {
  if (marks === null) return <p className="hint">The chat&apos;s marks could not be loaded.</p>;
  if (!marks.length) {
    return (
      <p className="hint" data-testid="ask-marks-none">
        Nothing in this chat is marked. Mark a passage in the <a href={chatReadingHref(chatId)}>reading view</a>.
      </p>
    );
  }
  return (
    <ul className={e.places} data-testid="ask-marks">
      {marks.map(m => {
        const state = stateOf(m);
        return (
          <li key={m.evidenceId} data-testid="ask-marks-item">
            <p className={e.placeHead}>
              <span className={s.label} data-code={state}>
                <span aria-hidden="true">{shapeOf(m.record.kind)}</span> {labelOf(recordKindTerms, m.record.kind)},{' '}
                {labelOf(markStateTerms, state).toLowerCase()}
              </span>{' '}
              {m.record.title}
            </p>
            <p className={e.placeHead}>
              <a href={chatReadingHref(chatId, m.evidenceId)}>Open in the reading view</a>
            </p>
          </li>
        );
      })}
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
  if (!sent.ok) {
    return (
      <>
        <ProblemNotice problem={sent.problem} title="What was sent could not be loaded." />
        <p className={e.placeHead}>{page}</p>
      </>
    );
  }
  const view = sent.data;
  return (
    <div data-testid="ask-evidence-sent">
      <dl className="meta">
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
      <p className={e.placeHead}>{page}</p>
    </div>
  );
}

export function ChatEvidence({ chatId, before, turn, view, open, marks, stateOf, sent, closeHref }: Props) {
  const views: Array<{ view: EvidenceView; words: ReactNode }> = EVIDENCE_VIEWS.map(v => ({
    view: v,
    words: v === 'marks' && marks ? `${VIEW_WORDS.marks} (${marks.length})` : VIEW_WORDS[v],
  }));
  return (
    <section
      id={EVIDENCE_ANCHOR}
      className={`${e.evidence}${open ? ` ${e.open}` : ''}`}
      aria-labelledby="ask-evidence-heading"
      data-testid="ask-evidence"
      data-view={view}
      data-turn={turn?.turnNo}
    >
      <div className={e.evidenceHead}>
        <h2 id="ask-evidence-heading">{turn ? `Evidence for question ${turn.turnNo}` : 'Evidence'}</h2>
        <a className={e.close} href={closeHref} data-testid="ask-evidence-close">
          Close
        </a>
      </div>
      <nav aria-label="Evidence views">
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
      {view === 'where' ? <Where turn={turn} /> : view === 'marks' ? <Marks chatId={chatId} marks={marks} stateOf={stateOf} /> : <Sent chatId={chatId} turn={turn} sent={sent} />}
      <p className="hint">A chat can suggest records, never confirm them: a person confirms them in the reading view.</p>
    </section>
  );
}
