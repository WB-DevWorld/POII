import type { PackCheckResponse } from '@poii/contracts';
import rows from '@/components/PlainRows.module.css';
import { formatTime } from '@/lib/format';
import { codeTitle, labelOf, packChangeTerms } from '@/lib/labels';
import { packCheckSentence } from '@/lib/pack-check';

/** Whether a context pack is still current, and which of its records changed (GET /v1/exports/:id/still-current, ADR-0027). */
export function PackCheck({ answer }: { answer: PackCheckResponse }) {
  return (
    <div id="pack-check" data-testid="pack-check">
      <h3>Is this pack still current?</h3>
      <p data-testid="pack-check-answer">
        <strong>{answer.stillCurrent ? 'Yes.' : 'No.'}</strong> {packCheckSentence(answer)}
      </p>
      {answer.changed.length ? (
        <ul className={rows.rows}>
          {answer.changed.map(r => (
            <li key={r.recordId} className={rows.row} data-testid="pack-check-record">
              <p className={rows.title}>{r.title === null ? 'A record that was deleted' : <a href={`/records/${r.recordId}`}>{r.title}</a>}</p>
              <p className={rows.tags}>
                {r.changes.map(change => (
                  <span key={change} className="tag" data-code={change} title={codeTitle(packChangeTerms, change)}>
                    {labelOf(packChangeTerms, change)}
                  </span>
                ))}
              </p>
              {r.replacedByRecordId ? (
                <p className={rows.actions}>
                  <a href={`/records/${r.replacedByRecordId}`}>
                    Open what replaced it<span className="visually-hidden">: {r.title}</span>
                  </a>
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {answer.changedCount > answer.changed.length ? (
        <p className="hint">The first {answer.changed.length} of {answer.changedCount} are shown.</p>
      ) : null}
      <p className="hint">
        Checked {formatTime(answer.checkedAt)} against the pack as POII made it. A copy that somebody edited after downloading it is not checked.
        {answer.stillCurrent ? '' : ' The pack stays as it is. To give out what holds now, make a new one below.'}
      </p>
    </div>
  );
}
