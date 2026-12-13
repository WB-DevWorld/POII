import type { RecordCurrentFacts } from '@poii/contracts';
import { AnchorBadge } from '@/components/Badges';
import { formatTime, lineRange } from '@/lib/format';
import { authorityTerms, codeTitle, labelOf, stalenessTerms } from '@/lib/labels';
import { spanHref } from '@/lib/offsets';
import s from './records.module.css';

// What a row of Records says about a record that counts now, under "Decided now" (ADR-0023 §5; `current` on each row
// of GET /v1/records?current=true). These are the details the old Current decisions page gave each decision, kept
// with the same words, codes and test ids: whether it was seen in practice lately, who confirmed it and with what
// authority, the chain of records it replaced, and the passage it rests on with the way back to it. The quoted words
// themselves are new here (ADR-0023 §6: a record is shown with the quote it came from).

/** How much of the quoted passage a row shows; the record's page and the source show all of it. */
const QUOTE_CHARS = 240;

function shortQuote(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= QUOTE_CHARS) return flat;
  const cut = flat.slice(0, QUOTE_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${(space > QUOTE_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function Staleness({ staleness }: { staleness: RecordCurrentFacts['staleness'] }) {
  const { label, lastObservedAt } = staleness;
  const tone = label === 'observed' ? 'ok' : label === 'stale' ? 'warn' : 'danger';
  return (
    <p className="row tags">
      <span className={`tag ${tone}`} data-testid="staleness" data-code={label} title={codeTitle(stalenessTerms, label)}>
        {labelOf(stalenessTerms, label)}
      </span>
      <span className="hint">
        {lastObservedAt ? (
          <>
            {' '}last seen in practice <time dateTime={lastObservedAt}>{formatTime(lastObservedAt)}</time>
          </>
        ) : (
          ' never recorded as seen in practice'
        )}
      </span>
    </p>
  );
}

export function CurrentFacts({ facts }: { facts: RecordCurrentFacts }) {
  const { approval, replaced, primaryEvidence: evidence } = facts;
  return (
    <div className={s.facts} data-testid="current-facts">
      <Staleness staleness={facts.staleness} />
      <p data-testid="current-approval">
        Confirmed by <strong>{approval.approvedByDisplayName}</strong> (
        <span data-code={approval.authority} title={codeTitle(authorityTerms, approval.authority)}>
          {labelOf(authorityTerms, approval.authority)}
        </span>{' '}
        authority) at <time dateTime={approval.approvedAt}>{formatTime(approval.approvedAt)}</time>
      </p>
      {replaced.length ? (
        <div data-testid="current-replaced">
          <span className="muted">Replaced earlier records: </span>
          <ol className="chain">
            {replaced.map(r => (
              <li key={r.id}>
                <a href={`/records/${r.id}`}>{r.title}</a>
                {r.approvedAt ? <span className="hint"> (confirmed {formatTime(r.approvedAt)})</span> : null}
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <p className="hint" data-testid="current-replaced">Replaced no earlier record.</p>
      )}
      {evidence ? (
        evidence.available && evidence.sourceId ? (
          <div data-testid="current-evidence">
            <blockquote className={s.quote} data-testid="current-quote">{shortQuote(evidence.locator.excerpt)}</blockquote>
            <p>
              <a href={spanHref(evidence.sourceId, evidence.revisionId ?? evidence.locator.revisionId, evidence.locator.startChar, evidence.locator.endChar)}>
                Main evidence: {evidence.sourceTitle ?? 'source'}, {lineRange(evidence.locator.startLine, evidence.locator.endLine)}
              </a>{' '}
              <AnchorBadge result={evidence.anchorResult} />
            </p>
          </div>
        ) : (
          <p data-testid="current-evidence">
            <span className="tag danger" data-code="unavailable">evidence unavailable</span> the quoted source was deleted.
          </p>
        )
      ) : (
        <p className="hint" data-testid="current-evidence">No main evidence.</p>
      )}
    </div>
  );
}
