import type { BrowseResponse, ChangeView, ChatView, CurrentDecision, ImportBatchView, RecentResponse, RecordSummary, SourceFiling } from '@poii/contracts';
import type { Result } from '@/lib/api';
import { Icon, type IconName } from '@/components/Icon';
import { shortWhen } from '@/lib/format';
import { UNFILED_WORDS, waitingTag } from '@/lib/home';
import {
  chatStops, exportStops, knownFrom, knownRecords, openedStops, placeWords, recordStops, whereYouStopped, type ExportNews, type StopRow,
  type StopTag, type StopTone,
} from '@/lib/home-lists';
import s from './home.module.css';

// Home's two lists (ADR-0023 §4, §9 item 2; lib/home-lists): "Where you stopped" here, and the rows "Since your last
// visit" adds for exports. Server parts: plain links, no script. Every row leads with its words, then how far the
// person got (owner decision 24: "Message 40 of 212"), then where it is filed (or how far an export has come) and
// when, then its kind or state as a plain-word tag with the code in `data-code` (ADR-0023 §6, ADR-0014 §1). No row
// shows an id.

// Red is for Delete only (owner decision 8, 2026-12-15): "Never sent to AI" is said in words on the neutral pair, as
// components/Badges says it.
const TONE: Record<StopTone, string | undefined> = {
  source: s.tagSource, waiting: s.tagWaiting, open: s.tagOpen, confirmed: s.tagConfirmed, never: s.tagSource,
};
/** The picture on a card's tile, by what the row is: drawn only, never read out (the words say it). */
const TILE: Record<StopRow['kind'], IconName> = { chat: 'chat', export: 'import', file: 'document', record: 'records' };

/** "What you opened and your chats could not be loaded." */
function notLoaded(parts: string[]): string {
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]!;
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} could not be loaded.`;
}

/**
 * "Where you stopped": what the person opened last, where they were; their chats by when each was last used; the
 * records they worked on; the exports they are going through, at the step where they stopped. Newest first, one item
 * once. Where an item is filed comes from the lists the page read, else is asked for a source or a chat; for a record
 * POII did not place, nothing is claimed.
 */
export function StoppedList({ items, opened, chats, chatFilings, batches, work, decided, waiting, canPropose }: {
  /** The newest files, as Files and folders lists them: how each came in, where it is filed, what waits in it. */
  items: BrowseResponse['items'];
  /** What the person opened last (GET /v1/me/recent). */
  opened: Result<RecentResponse>;
  /** The person's own chats, last used first. */
  chats: Result<ChatView[]>;
  /** Where each chat, and each file the person opened, is filed when it is not among `items` (GET /v1/home `chatFilings`). */
  chatFilings: SourceFiling[];
  /** Null for someone who may not bring anything in (the import library is not theirs to read). */
  batches: Result<ImportBatchView[]> | null;
  /** The person's own changes to records (GET /v1/changes?mine=1); null for someone who may not propose. */
  work: Result<ChangeView[]> | null;
  /** The current decisions and the records waiting for review, as the page read them: a record's kind and place. */
  decided: CurrentDecision[] | null;
  waiting: RecordSummary[] | null;
  canPropose: boolean;
}) {
  const sources = knownFrom(items);
  const records = knownRecords({ work: work?.ok ? work.data : [], decided: decided ?? [], waiting: waiting ?? [] });
  let rows = whereYouStopped({
    opened: opened.ok ? openedStops(opened.data.items, { sources, records }) : [],
    chats: chats.ok ? chatStops(chats.data, sources) : [],
    records: work?.ok ? recordStops(work.data) : [],
    exports: batches?.ok ? exportStops(batches.data) : [],
  });
  // A file or a chat older than the items read for the page: where it is filed came with the rest of Home, so its row never claims "filed nowhere".
  const unknown = rows.filter(r => (r.kind === 'file' || r.kind === 'chat') && r.place === undefined);
  if (unknown.length) {
    // Read with the rest of Home (project API rules: no call per row, nor a round of its own).
    const found = new Map(chatFilings.map(f => [f.sourceId, f] as const));
    rows = rows.map(r => {
      const filing = found.get(r.id);
      return filing ? { ...r, place: placeWords(filing) } : r;
    });
  }
  const failed = [
    opened.ok ? '' : 'what you opened',
    chats.ok ? '' : 'your chats',
    work && !work.ok ? 'the records you worked on' : '',
    batches && !batches.ok ? 'your exports' : '',
  ].filter(Boolean);

  return (
    <section className={s.list} aria-labelledby="way-continue" data-testid="start-continue">
      <h2 id="way-continue">Where you stopped</h2>
      {rows.length ? (
        <>
          <p className={s.hint} data-testid="home-stopped-covers">
            {canPropose
              ? 'What you opened last, your latest chats, the records you worked on and the exports you are going through, newest first.'
              : 'What you opened last, newest first.'}
          </p>
          <ul className={s.stops}>
            {rows.map(row => (
              <StopItem key={`${row.kind}-${row.id}`} row={row} />
            ))}
          </ul>
        </>
      ) : failed.length ? null : canPropose ? (
        <p className={s.hint} data-testid="home-stopped-empty">
          Nothing to carry on yet. Open a file or a record, ask POII a question, or bring in a conversation or document, and you will find it here
          next time.
        </p>
      ) : (
        <p className={s.hint} data-testid="home-stopped-empty">
          Nothing to carry on yet: this lists what you open. Everything in POII can be read in{' '}
          <a href="/files">All files and folders</a>.
        </p>
      )}
      {failed.length ? (
        <p className={s.hint} data-testid="home-stopped-problem">{notLoaded(failed)}</p>
      ) : null}
      <a className={s.more} href="/files">All files and folders</a>
    </section>
  );
}

function Tag({ tag, testId }: { tag: StopTag; testId: string }) {
  return (
    <span className={`${s.tag} ${TONE[tag.tone] ?? ''}`} data-code={tag.code} title={tag.title} data-testid={testId}>
      {tag.label}
    </span>
  );
}

/**
 * One card of "Where you stopped" (the prototype's `.card.stop`): its words first, then where it is and when, then its
 * tags at the foot. The tile with a picture of what it is sits beside the words and is drawn only (aria-hidden), so
 * the card still leads with its words when it is read out (ADR-0023 §6).
 */
function StopItem({ row }: { row: StopRow }) {
  // Where it is filed, or how far an export has come; for an item POII could not place, nothing is claimed.
  const where = row.progress ?? (row.place === null ? <span data-code="unfiled">{UNFILED_WORDS}</span> : row.place);
  return (
    <li data-testid="home-row" data-kind={row.kind}>
      <a href={row.href} className={s.stop}>
        <span className={s.rowTitle}>{row.title}</span>
        {row.reached ? (
          <span className={s.rowReached} data-testid="home-row-reached">
            {row.reached}
          </span>
        ) : null}
        <span className={s.rowMeta} data-testid="start-row-meta">
          {where === undefined ? null : <>{where} · </>}
          {row.atWords} {shortWhen(row.at)}
        </span>
        <span className={s.tags}>
          <Tag tag={row.tag} testId={row.kind === 'export' || row.kind === 'record' ? 'home-row-state' : 'home-row-origin'} />
          {row.also.map(tag => (
            <Tag key={tag.code} tag={tag} testId="home-row-also" />
          ))}
          {row.waiting ? (
            <span className={`${s.tag} ${s.tagWaiting}`} data-code="candidate" data-testid="home-row-waiting">{waitingTag(row.waiting)}</span>
          ) : null}
        </span>
        <span className={s.tile} aria-hidden="true">
          <Icon name={TILE[row.kind]} />
        </span>
      </a>
    </li>
  );
}

/**
 * An export "Since your last visit" names: its files first, then what it holds and when it was read, then its state,
 * in plain words; the link at its right opens it ("See why" when it could not be read).
 */
export function ExportNewsRow({ news }: { news: ExportNews }) {
  return (
    <li className={s.plainRow} data-testid="home-export-news">
      <span className={s.rowTitle}>{news.title}</span>
      <span className={s.rowMeta}>
        {news.words} · {news.atWords} {shortWhen(news.at)}
      </span>
      <span className={s.tags}>
        <span className={`${s.tag} ${TONE[news.tag.tone] ?? ''}`} data-code={news.tag.code} title={news.tag.title}>
          {news.tag.label}
        </span>
      </span>
      <a className={s.action} href={news.href}>
        {news.tag.code === 'failed' ? 'See why' : 'Open the export'}
      </a>
    </li>
  );
}
