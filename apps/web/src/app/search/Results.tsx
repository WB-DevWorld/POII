import { Fragment, type ReactNode } from 'react';
import type { SearchPageRecord } from '@poii/contracts';
import { AiBadge, KindBadge, RetoldTag, ReviewBadge } from '@/components/Badges';
import { Icon, type IconName } from '@/components/Icon';
import { actorName, formatDay, headlineParts, type HeadlinePart } from '@/lib/format';
import {
  hitHref, hitOpens, nameParts, quoteFrom, READ_WHERE_SAID, snippetBeyondTitle, titleParts, type Hit, type JumpRow, type RowPlace, type RowQuote,
  type RowSource, withoutQuoteMarks,
} from './logic';
import s from './search.module.css';

// The rows of the search results page, by the rules of ADR-0023 §6: a name under "Jump to" is the name, with what it is
// and where; a passage leads with the words found, then its source's title, where it is filed and the day of the
// version searched, and "Never sent to AI" when that applies; a record leads with its sentence, then the quote it came
// from and the way back to where it was said, then who said it, the project and the day, then its kind and state as
// plain-word tags that keep their codes (ADR-0014 §1). No id, hash or code in a row: those are under "Technical details" at the foot
// of the page.
//
// The record row follows the markup of the shared record row that is being written for every list (the same parts
// in the same order, the same test ids), so this page can take that component when it lands. Until then it lives here.

/** The tile that opens a row (ADR-0023 §3), decorative: the row's words say what it is. */
function Tile({ name }: { name: IconName }) {
  return (
    <span className={s.tile} aria-hidden="true">
      <Icon name={name} />
    </span>
  );
}

const JUMP_ICON: Record<JumpRow['kind'], IconName> = { project: 'picture', folder: 'files', file: 'document', chat: 'chat' };

/** Text with the words the search found marked. Bold and underlined, never by colour alone (search.module.css). */
function Marked({ parts }: { parts: readonly HeadlinePart[] }) {
  return <>{parts.map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}</>;
}

/** "Jump to": projects, folders, files and chats whose names hold the words, each a link to where it is. */
export function JumpGroup({ rows, words }: { rows: readonly JumpRow[]; words: readonly string[] }) {
  return (
    <section className={s.group} aria-labelledby="jump-title">
      <h2 id="jump-title">Jump to ({rows.length})</h2>
      <ul className={s.list} data-testid="jump-hits">
        {rows.map(row => (
          <li key={`${row.kind}-${row.id}`} className={`${s.row} ${s.jump}`} data-testid="jump-row" data-jump={row.kind}>
            <Tile name={JUMP_ICON[row.kind]} />
            <div className={s.words}>
              <a href={row.href} className={s.name} data-testid="jump-hit">
                <Marked parts={nameParts(row.name, words)} />
              </a>
              <p className={s.where} data-testid="jump-row-what">
                {row.what}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function PassageRow({
  hit,
  place,
  source,
}: {
  hit: Hit;
  /** Where its source is filed: null when it is filed nowhere, `undefined` when the API did not say, so nothing is claimed. */
  place: RowPlace | null | undefined;
  /** The day of its source's newest version and whether it may go to AI; `undefined` when the API did not say. */
  source: RowSource | undefined;
}) {
  const opens = hitOpens(hit);
  const parts: ReactNode[] = [];
  if (place) {
    parts.push(
      <a key="place" href={place.href} data-testid="passage-row-project">
        {place.name}
      </a>,
    );
  } else if (place === null) parts.push('Not filed in a project');
  if (source) {
    parts.push(
      <time key="day" dateTime={source.dayIso} data-testid="passage-row-day">
        {source.day}
      </time>,
    );
  }
  if (opens) parts.push(parts.length ? `opens ${opens}` : `Opens ${opens}`);
  return (
    <li className={s.row} data-testid="passage-row" data-source-id={hit.id}>
      <Tile name="sources" />
      <div className={s.words}>
        <p className={`headline ${s.said}`}>
          <Marked parts={headlineParts(withoutQuoteMarks(hit.headline))} />
        </p>
        <p className={s.source}>
          <a href={hitHref(hit)} data-testid="source-hit">
            {hit.title}
          </a>
        </p>
        {parts.length ? (
          <p className={s.where} data-testid="passage-row-where">
            {parts.map((part, i) => (
              <Fragment key={i}>
                {i ? ' · ' : ''}
                {part}
              </Fragment>
            ))}
          </p>
        ) : null}
        {source && !source.aiAllowed ? (
          <p className={`row tags ${s.tags}`} data-testid="passage-row-tags">
            <AiBadge allowed={false} />
          </p>
        ) : null}
      </div>
    </li>
  );
}

export function RecordRow({
  hit,
  detail,
  quote,
  place,
}: {
  hit: Hit;
  /** What the search page answer says of the record; null when it did not give it, and the row shows what the hit holds. */
  detail: SearchPageRecord | null;
  quote: RowQuote | null;
  /** Where the source it quotes is filed; left out when that is not known or it is filed nowhere. */
  place: RowPlace | undefined;
}) {
  const found = headlineParts(hit.headline);
  const beyond = snippetBeyondTitle(hit.title, found);
  return (
    <li className={s.row} data-testid="record-row" data-record-id={hit.id}>
      <Tile name="records" />
      <div className={s.words}>
        <a href={hitHref(hit)} className={s.title} data-testid="record-hit">
          <Marked parts={titleParts(hit.title, found)} />
        </a>
        {beyond.length ? (
          <p className={`headline ${s.found}`} data-testid="record-row-found">
            <Marked parts={beyond} />
          </p>
        ) : null}
        {quote ? (
          <div className={s.quoted} data-kind={hit.kind ?? undefined}>
            {quote.text ? (
              <blockquote className={s.quote} data-testid="record-row-quote">
                {quote.text}
              </blockquote>
            ) : null}
            <p className={s.from} data-testid="record-row-from">
              {quoteFrom(quote) ? `${quoteFrom(quote)} · ` : ''}
              {quote.retold ? <><RetoldTag /> </> : null}
              {quote.href ? (
                <a href={quote.href} data-testid="record-row-read" aria-label={`${READ_WHERE_SAID}: ${hit.title}`}>
                  {READ_WHERE_SAID}
                </a>
              ) : (
                'Where it was said is no longer available.'
              )}
            </p>
          </div>
        ) : detail ? (
          <p className={s.from}>It quotes no passage that is still available.</p>
        ) : null}
        {detail ? (
          <p className={s.where} data-testid="record-row-where">
            <span data-testid="stated-by">
              {detail.statedByDisplayName ? `Said by ${actorName(detail.statedByDisplayName)}` : 'Who said it was not recorded'}
            </span>
            {place ? (
              <>
                {' · '}
                <a href={place.href} data-testid="record-row-project">
                  {place.name}
                </a>
              </>
            ) : null}
            {' · '}Saved on <time dateTime={detail.recordedAt}>{formatDay(detail.recordedAt)}</time>
          </p>
        ) : null}
        <p className={`row tags ${s.tags}`} data-testid="record-row-tags">
          {hit.kind ? <KindBadge kind={hit.kind} /> : null}
          {hit.reviewState ? <ReviewBadge state={hit.reviewState} /> : null}
          {detail?.supersededByReviewState === 'confirmed' ? (
            <span className="tag open" data-code="superseded" title="A confirmed record replaced this one (supersededByRecordId)">
              replaced
            </span>
          ) : null}
          {detail && !detail.aiAllowed ? <AiBadge allowed={false} /> : null}
        </p>
      </div>
    </li>
  );
}

/**
 * "Technical details": the ids and codes of the search and of each result (ADR-0014 §1, ADR-0023 §6). A native
 * disclosure, closed until someone opens it, so people read the words first and support, scripts and agents can still
 * read the exact values.
 */
export function TechnicalDetails({ q, limit, rankLimit, truncated, hits }: { q: string; limit: number; rankLimit: number | undefined; truncated: boolean | undefined; hits: readonly Hit[] }) {
  return (
    <details className={s.technical} data-testid="search-technical">
      <summary className={`fold ${s.fold}`}>Technical details</summary>
      <dl className={`pairs mono ${s.pairs}`}>
        <dt>Query (q)</dt>
        <dd>{q}</dd>
        <dt>Results asked for (limit)</dt>
        <dd>{limit}</dd>
        {rankLimit !== undefined ? (
          <>
            <dt>Passages, and records, looked at at most (rankLimit)</dt>
            <dd>{rankLimit}</dd>
          </>
        ) : null}
        {truncated !== undefined ? (
          <>
            <dt>More held the words than were looked at (truncated)</dt>
            <dd>{String(truncated)}</dd>
          </>
        ) : null}
      </dl>
      {hits.length ? (
        // A scroll box of its own, reachable by keyboard: the ids are long, and the page never scrolls sideways.
        <div className={`table-wrap ${s.tableWrap}`} role="region" aria-label="The ids and codes of each result" tabIndex={0}>
          <table className="mono">
            <thead>
              <tr>
                <th scope="col">Result</th>
                <th scope="col">Type</th>
                <th scope="col">Id</th>
                <th scope="col">Revision id</th>
                <th scope="col">Passage (characters)</th>
                <th scope="col">Passages matching</th>
                <th scope="col">Kind</th>
                <th scope="col">Review state</th>
                <th scope="col">Rank</th>
              </tr>
            </thead>
            <tbody>
              {hits.map(hit => (
                <tr key={`${hit.type}-${hit.id}`} data-testid="search-technical-row">
                  <td>{hit.title}</td>
                  <td>{hit.type}</td>
                  <td>{hit.id}</td>
                  <td>{hit.passage?.revisionId ?? hit.span?.revisionId ?? ''}</td>
                  <td>{hit.passage ? `${hit.passage.startChar}–${hit.passage.endChar}` : ''}</td>
                  <td>{hit.matchingPassages ?? ''}</td>
                  <td>{hit.kind ?? ''}</td>
                  <td>{hit.reviewState ?? ''}</td>
                  <td>{hit.rank.toFixed(4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </details>
  );
}
