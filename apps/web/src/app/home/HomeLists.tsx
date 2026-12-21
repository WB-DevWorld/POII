import type { BrowseResponse, ChatView, ImportBatchView, SourceFiling } from '@poii/contracts';
import type { Result } from '@/lib/api';
import { Icon, type IconName } from '@/components/Icon';
import { shortWhen } from '@/lib/format';
import { UNFILED_WORDS, waitingTag } from '@/lib/home';
import {
  chatStops, exportStops, fileStops, knownFrom, placeWords, whereYouStopped, type ExportNews, type StopRow, type StopTone,
} from '@/lib/home-lists';
import s from './home.module.css';

// Home's two lists (ADR-0023 §4, §9 item 2), from what POII already keeps (lib/home-lists): "Where you stopped" here,
// and the rows "Since your last visit" adds for exports. Server parts: plain links, no script. Every row leads with its
// words, then where it is filed (or how far it has come) and when, then its kind or state as a plain-word tag with the
// code in `data-code` (ADR-0023 §6, ADR-0014 §1). No row shows an id.

const TONE: Record<StopTone, string | undefined> = { source: s.tagSource, waiting: s.tagWaiting, open: s.tagOpen };
/** The picture on a card's tile, by what the row is: drawn only, never read out (the words say it). */
const TILE: Record<StopRow['kind'], IconName> = { chat: 'chat', export: 'import', file: 'document' };

/** "Your chats and what you brought in could not be loaded." */
function notLoaded(parts: string[]): string {
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]!;
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} could not be loaded.`;
}

/**
 * "Where you stopped": the person's own chats by when each was last used, the exports they are going through at the
 * step where they stopped, and what they brought in, newest first. What a person only read is not kept by POII, so it
 * cannot be listed; the list says so.
 */
export function StoppedList({ actorId, items, browseOk, chats, chatFilings, batches, canPropose }: {
  /** The person's actor id, or null when POII could not say who is asking. */
  actorId: string | null;
  items: BrowseResponse['items'];
  browseOk: boolean;
  chats: Result<ChatView[]>;
  /** Where each chat whose source is not among `items` is filed (GET /v1/home `chatFilings`). */
  chatFilings: SourceFiling[];
  /** Null for someone who may not bring anything in (the import library is not theirs to read). */
  batches: Result<ImportBatchView[]> | null;
  canPropose: boolean;
}) {
  const known = knownFrom(items);
  let rows = whereYouStopped({
    chats: chats.ok ? chatStops(chats.data, known) : [],
    exports: batches?.ok ? exportStops(batches.data) : [],
    files: actorId ? fileStops(items, actorId) : [],
  });
  // A chat older than the items read for the page: where it is filed came with the rest, so its row never claims "filed nowhere".
  const unknown = rows.filter(r => r.kind === 'chat' && r.place === undefined);
  if (unknown.length) {
    // Read with the rest of Home (project API rules: no call per row, nor a round of its own).
    const found = new Map(chatFilings.map(f => [f.sourceId, f] as const));
    rows = rows.map(r => {
      const filing = found.get(r.id);
      return filing ? { ...r, place: placeWords(filing) } : r;
    });
  }
  const failed = [
    chats.ok ? '' : 'your chats',
    batches && !batches.ok ? 'your exports' : '',
    browseOk && actorId ? '' : 'what you brought in',
  ].filter(Boolean);

  return (
    <section className={s.list} aria-labelledby="way-continue" data-testid="start-continue">
      <h2 id="way-continue">Where you stopped</h2>
      {rows.length ? (
        <>
          <p className={s.hint} data-testid="home-stopped-covers">
            Your latest chats, the exports you are going through and what you brought in, newest first. What you only read is not noted.
          </p>
          <ul className={s.stops}>
            {rows.map(row => (
              <StopItem key={`${row.kind}-${row.id}`} row={row} />
            ))}
          </ul>
        </>
      ) : failed.length ? null : canPropose ? (
        <p className={s.hint} data-testid="home-stopped-empty">
          Nothing to carry on yet. Ask POII a question, or bring in a conversation or document, and you will find it here next time.
        </p>
      ) : (
        <p className={s.hint} data-testid="home-stopped-empty">
          Nothing to carry on yet: this lists your own chats and what you bring in. Everything in POII can be read in{' '}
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

/**
 * One card of "Where you stopped" (the prototype's `.card.stop`): its words first, then where it is and when, then its
 * tags at the foot. The tile with a picture of what it is sits beside the words and is drawn only (aria-hidden), so
 * the card still leads with its words when it is read out (ADR-0023 §6).
 */
function StopItem({ row }: { row: StopRow }) {
  // Where it is filed, or how far an export has come; for a chat POII could not place, nothing is claimed.
  const where = row.progress ?? (row.place === null ? <span data-code="unfiled">{UNFILED_WORDS}</span> : row.place);
  return (
    <li data-testid="home-row" data-kind={row.kind}>
      <a href={row.href} className={s.stop}>
        <span className={s.rowTitle}>{row.title}</span>
        <span className={s.rowMeta} data-testid="start-row-meta">
          {where === undefined ? null : <>{where} · </>}
          {row.atWords} {shortWhen(row.at)}
        </span>
        <span className={s.tags}>
          <span
            className={`${s.tag} ${TONE[row.tag.tone] ?? ''}`}
            data-code={row.tag.code}
            title={row.tag.title}
            data-testid={row.kind === 'export' ? 'home-row-state' : 'home-row-origin'}
          >
            {row.tag.label}
          </span>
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
