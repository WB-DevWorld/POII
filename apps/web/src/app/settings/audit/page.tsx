import type { Metadata } from 'next';
import type { AuditListResponse } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry } from '@/lib/api';
import { actionWords, auditApiPath, auditExportHref, auditHref, parseAuditPlace } from '@/lib/audit-log';
import { formatTime } from '@/lib/format';
import { auditAreaTerms } from '@/lib/labels';
import type { SearchParams } from '@/lib/notices';

// The audit log (ADR-0016 §4): who did what and when, newest first, by day and by what it is about, and the same range
// as a file. One API call; plain links and a GET form, so it works without JavaScript. While POII_AUDIT_LOG_ENABLED is
// not true the API answers 404 and the page says the log is off.

export const metadata: Metadata = { title: 'Audit log' };
export const dynamic = 'force-dynamic';

export default async function AuditLogPage({ searchParams }: { searchParams: SearchParams }) {
  const place = parseAuditPlace(await searchParams);
  const log = await apiTry<AuditListResponse>(auditApiPath(place));
  if (!log.ok && (log.problem.status === 404 || log.problem.code === 'role_not_allowed')) {
    return (
      <section>
        <h1>Audit log</h1>
        <p className="notice" role="status" data-testid={log.problem.status === 404 ? 'audit-off' : 'audit-not-allowed'}>
          {log.problem.status === 404
            ? 'Reading the audit log is off on this POII. POII still records who did what; the owner switches this page on in the server settings.'
            : 'Your role does not include the audit log. Ask the owner if you need something from it.'}
        </p>
      </section>
    );
  }
  const narrowed = !!(place.area || place.from || place.to || place.actorId);
  return (
    <section>
      <h1>Audit log</h1>
      <p className="lede" data-testid="page-purpose">
        Who did what in POII, and when. Nothing here can be changed or removed. Days are counted in UTC.
      </p>
      <form className="filters" method="get" action="/settings/audit" aria-label="Narrow the audit log">
        {place.actorId ? <input type="hidden" name="actorId" value={place.actorId} /> : null}
        <div>
          <label htmlFor="audit-area">About</label>
          <select id="audit-area" name="area" defaultValue={place.area ?? ''}>
            <option value="">Everything</option>
            {Object.entries(auditAreaTerms).map(([code, term]) => <option key={code} value={code}>{term.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="audit-from">From</label>
          <input id="audit-from" type="date" name="from" defaultValue={place.from} />
        </div>
        <div>
          <label htmlFor="audit-to">To</label>
          <input id="audit-to" type="date" name="to" defaultValue={place.to} />
        </div>
        <div className="filter-actions">
          <button type="submit">Show</button>
          {narrowed ? <a href="/settings/audit">Clear the filters</a> : null}
        </div>
      </form>
      {!log.ok ? (
        <ProblemNotice problem={log.problem} title="The audit log could not be loaded." />
      ) : (
        <>
          <p data-testid="audit-export">
            Download {narrowed ? 'everything that matches these filters' : 'the whole log'}:{' '}
            <a href={auditExportHref(place, 'csv')} download>for a spreadsheet (CSV)</a> or{' '}
            <a href={auditExportHref(place, 'jsonl')} download>for a program (JSON Lines)</a>. Each download is noted in the log.
          </p>
          {log.data.events.length === 0 ? (
            <p className="hint" data-testid="audit-empty">{narrowed ? 'Nothing matches these filters.' : 'Nothing has been recorded yet.'}</p>
          ) : (
            <div className="table-wrap" role="region" aria-label="Events" tabIndex={0}>
              <table data-testid="audit-list">
                <thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead>
                <tbody>
                  {log.data.events.map(event => (
                    <tr key={event.id} data-event-id={event.id}>
                      <td className="nowrap">{formatTime(event.at)}</td>
                      <td>
                        {event.actorId
                          ? <a href={auditHref({ ...place, actorId: event.actorId, cursor: undefined })}>{event.actorDisplayName ?? 'Someone'}</a>
                          : 'POII'}
                      </td>
                      <td data-code={event.action} title={`code: ${event.action}`}>{actionWords(event.action)}</td>
                      <td>
                        <details>
                          <summary className="fold">Details<span className="visually-hidden"> of {actionWords(event.action)}, {formatTime(event.at)}</span></summary>
                          <dl className="pairs mono">
                            <dt>action</dt><dd>{event.action}</dd>
                            <dt>{event.targetType}</dt><dd>{event.targetId ?? '—'}</dd>
                            <dt>details</dt><dd>{event.details}{event.detailsCut ? '… (all of it is in the download)' : ''}</dd>
                          </dl>
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="pager">
            {place.cursor ? <a href={auditHref({ ...place, cursor: undefined })}>Newest</a> : null}
            {place.cursor && log.data.nextCursor ? ' · ' : null}
            {log.data.nextCursor ? <a href={auditHref({ ...place, cursor: log.data.nextCursor })} data-testid="audit-older">Older</a> : null}
          </p>
        </>
      )}
    </section>
  );
}
