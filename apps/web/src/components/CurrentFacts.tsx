import type { RecordCurrentFacts } from '@poii/contracts';
import { AnchorBadge, RetoldTag } from '@/components/Badges';
import { citationWhere } from '@/lib/file-parts';
import { authorityTerms, codeTitle, labelOf, stalenessTerms } from '@/lib/labels';
import { readerPassageHref } from '@/lib/offsets';
import { shortQuote } from '@/lib/short-quote';
import { formatDay, formatTime } from '@/lib/format';
import s from './CurrentFacts.module.css';

// What a record that counts now carries on the Records list filtered to "Decided now" (ADR-0023 §5): whether it was
// seen in practice lately, who confirmed it and with what authority, the chain it replaced and the passage it rests on.
// These are the parts the Current decisions page showed (it folded into that filter); the API works them out with the
// same code as GET /v1/decisions/current. Each row also quotes the words its record rests on, short (lib/short-quote.ts)
// (ADR-0023 §6: a record is shown with the quote it came from); the record's page and the source show all of it.

/** Whether it was seen in practice lately, as a tag; when that was is among the facts under the row. */
export function Staleness({ label }: { label: RecordCurrentFacts['staleness']['label'] }) {
  const tone = label === 'observed' ? 'ok' : label === 'stale' ? 'warn' : '';
  return (
    <span className={`tag ${tone}`.trim()} data-testid="staleness" data-code={label} title={codeTitle(stalenessTerms, label)}>
      {labelOf(stalenessTerms, label)}
    </span>
  );
}

/**
 * `quoted`: the row above already quotes the words (RecordRow's `quote`, right under the sentence, ADR-0023 §6), so
 * the main evidence keeps only its link and how its anchor holds.
 */
export function CurrentFacts({ facts, quoted = false }: { facts: RecordCurrentFacts; quoted?: boolean }) {
  const evidence = facts.primaryEvidence;
  const seen = facts.staleness.lastObservedAt;
  return (
    <div className={s.facts}>
      <p>
        Confirmed by <strong>{facts.approval.approvedByDisplayName}</strong> (
        <span data-code={facts.approval.authority}>{labelOf(authorityTerms, facts.approval.authority)}</span> authority) on{' '}
        <time dateTime={facts.approval.approvedAt}>{formatTime(facts.approval.approvedAt)}</time>
        {' · '}
        {seen ? <>last seen in practice <time dateTime={seen}>{formatTime(seen)}</time></> : 'never recorded as seen in practice'}
      </p>
      {facts.replaced.length ? (
        <div>
          <span className="muted">Replaced earlier records: </span>
          <ol className="chain">
            {facts.replaced.map(r => (
              <li key={r.id}>
                <a href={`/records/${r.id}`}>{r.title}</a>
                {r.approvedAt ? <span className="hint"> (confirmed {formatDay(r.approvedAt)})</span> : null}
              </li>
            ))}
          </ol>
          {facts.replacedMore ? <p className="hint">And older ones: the last record named here leads on to them.</p> : null}
        </div>
      ) : (
        <p className="hint">Replaced no earlier record.</p>
      )}
      {evidence ? (
        evidence.available && evidence.sourceId ? (
          <div className={s.evidence} data-testid="current-evidence">
            {/* The words, as every record card quotes them (components/RecordRow.tsx): "From the words:" and the marker. */}
            {quoted ? null : (
              <p className={s.words}>
                <span className={s.lead}>From the words: </span>
                <mark data-testid="current-quote">{shortQuote(evidence.locator.excerpt)}</mark>
              </p>
            )}
            <p>
              <a href={readerPassageHref(evidence.sourceId, evidence.revisionId ?? evidence.locator.revisionId, evidence.locator.startChar, evidence.locator.endChar)}>
                Main evidence: {evidence.sourceTitle ?? 'source'}, {citationWhere(evidence.locator)}
              </a>{' '}
              <AnchorBadge result={evidence.anchorResult} />
              {evidence.retold ? <> <RetoldTag /></> : null}
            </p>
          </div>
        ) : (
          <p>
            <span className="tag" data-code="unavailable">evidence unavailable</span> the quoted source was deleted.
          </p>
        )
      ) : (
        <p className="hint">No main evidence.</p>
      )}
    </div>
  );
}
