import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { RecordDetail } from '@poii/contracts';
import { AnchorBadge, Attribution, CodeTag, KindBadge, ReviewBadge, StatusBadge, TimeValue } from '@/components/Badges';
import { apiTry } from '@/lib/api';
import { citationWhere, placeWords } from '@/lib/file-parts';
import { formatTime } from '@/lib/format';
import { authorityTerms, changeKindTerms, evidenceRoleTerms, labelOf, reviewStateTerms } from '@/lib/labels';
import { offlinePerson } from '@/lib/offline-person';
import { itemOfPath, recordMeta } from '@/lib/offline-store';
import { readerPassageHref, spanHref } from '@/lib/offsets';
import { CopyMetaTag, CopyNotice, NotKeptPage } from '../../CopyParts';
import s from '../../offline.module.css';

// The copy of a record that a device keeps for reading offline (ADR-0015 §10): its story, as the record page tells
// it, without forms. The service worker fetches it after the person opens the record, and shows it, from the device,
// when the record is opened without a connection.
//
// A derived record (never-send, lib/offline-store.ts) gets a page that says so and shows nothing of it. The passages
// it quotes come from sources that may leave the server (a derived record is never kept); a deleted source's passage
// is not shown. Records it replaced or that replaced it are links without titles: their own copies say what they are.
// ADR-0023 §6: a quoted passage leads with its words, and a line of the history with when it happened.
// ADR-0025 §3, §9: a passage of a file is cited by its place ("page 4", "sheet Prices, B2:D9"), as the record page
// cites it; a passage of a text source by its lines, as before. The place is on the evidence's own locator, so it is
// still named once the file is deleted.
// A quoted passage links to that passage, as the record page links it: a file's in the Reader, under its page, sheet or
// slide; a text source's on the source's page. Offline, the service worker matches the address's path, not its query:
// the link opens the source's kept copy (the whole text, not the passage), or the offline page when none is kept, as a
// link to the source itself would.

export const metadata: Metadata = { title: 'Offline copy' };

export default async function RecordCopyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const item = itemOfPath(`/records/${id}`);
  if (!item) notFound();
  const key = `record:${item.id}`;
  const [result, person] = await Promise.all([apiTry<RecordDetail>(`/v1/records/${encodeURIComponent(item.id)}`), offlinePerson()]);
  if (!result.ok && result.problem.status === 404) notFound();
  if (!result.ok || !person) return <NotKeptPage item={key} reason="unavailable" />;

  const record = result.data;
  const meta = recordMeta(record, person, new Date());
  if (!meta.keep) return <NotKeptPage item={key} reason={meta.reason} />;

  const versions = [...record.versions].sort((a, b) => a.versionNo - b.versionNo);
  const replacedBy = record.supersededBy;
  return (
    <article data-testid="offline-copy" data-item={meta.item}>
      <CopyMetaTag meta={meta} />
      <CopyNotice savedAt={meta.savedAt} />
      <h1 data-testid="record-title">{record.title}</h1>
      <p className="row tags">
        <KindBadge kind={record.kind} />
        <ReviewBadge state={record.reviewState} />
        <StatusBadge status={record.lifecycleStatus} />
        <span className="hint">version {record.versionNo}</span>
      </p>
      {record.rejectedAt ? (
        <p className="notice danger" role="status">
          Rejected {formatTime(record.rejectedAt)}
          {record.rejectionReason ? `: ${record.rejectionReason}` : ''}
        </p>
      ) : null}
      {replacedBy.length ? (
        <p className="notice warn" role="status" data-testid="offline-replaced-by">
          {replacedBy.some(r => r.reviewState === 'confirmed') ? 'Replaced by ' : 'A replacement waits for review: '}
          {replacedBy.map((r, i) => (
            <span key={r.id}>
              {i ? ', ' : ''}
              <a href={`/records/${encodeURIComponent(r.id)}`}>a later record</a> ({labelOf(reviewStateTerms, r.reviewState).toLowerCase()})
            </span>
          ))}
          .
        </p>
      ) : null}
      <p className={s.body} data-testid="offline-body">{record.body}</p>
      <dl className="meta">
        <div>
          <dt>Who said it</dt>
          <dd><Attribution by={record.statedByDisplayName} role={record.statedRole} mode={record.statementMode} /></dd>
        </div>
        <div>
          <dt>In effect from</dt>
          <dd><TimeValue value={record.effectiveAt} status={record.effectiveAtStatus} /></dd>
        </div>
        <div>
          <dt>Last seen to hold</dt>
          <dd><TimeValue value={record.observedAt} status={record.observedAtStatus} /></dd>
        </div>
        <div>
          <dt>Recorded</dt>
          <dd>{formatTime(record.recordedAt)}</dd>
        </div>
      </dl>
      {record.supersedes ? (
        <p>
          It replaced <a href={`/records/${encodeURIComponent(record.supersedes.id)}`}>an earlier record</a>.
        </p>
      ) : null}
      <h2>Confirmed</h2>
      {record.approvals.length ? (
        <ul className="plain">
          {record.approvals.map(a => (
            <li key={a.id}>
              Confirmed by <strong>{a.approvedByDisplayName}</strong> <CodeTag terms={authorityTerms} code={a.authority} /> {formatTime(a.approvedAt)}
              {a.note ? <span className="hint"> · {a.note}</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">Not confirmed.</p>
      )}
      <h2>Where it was said ({record.evidence.length})</h2>
      {record.evidence.length ? (
        <ul className="evidence" data-testid="offline-evidence">
          {record.evidence.map(e => (
            <li key={e.id}>
              {e.available && e.sourceId ? (
                <>
                  <blockquote>{e.locator.excerpt}</blockquote>
                  <p className="row tags">
                    <a
                      href={(e.locator.place ? readerPassageHref : spanHref)(e.sourceId, e.revisionId ?? e.locator.revisionId, e.locator.startChar, e.locator.endChar)}
                      data-testid="offline-evidence-link"
                    >
                      {e.sourceTitle ?? 'A source'}
                    </a>
                    <span className="hint" data-testid="offline-evidence-where">{citationWhere(e.locator)}</span>
                    {e.revisionNo ? <span className="hint">version {e.revisionNo}</span> : null}
                    <CodeTag terms={evidenceRoleTerms} code={e.role} />
                    <AnchorBadge result={e.anchorResult} />
                  </p>
                </>
              ) : (
                <p className="hint" data-testid="offline-evidence-deleted">
                  Quoted from a source that was deleted{e.locator.place ? ` (it was on ${placeWords(e.locator.place)})` : ''}.
                </p>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">No quoted passage.</p>
      )}
      <h2 id="history-title">History</h2>
      <div className="table-wrap" role="region" aria-labelledby="history-title" tabIndex={0}>
        <table data-testid="offline-history">
          <thead>
            <tr><th>When</th><th>What changed</th><th>By</th><th>Note</th><th>Version</th></tr>
          </thead>
          <tbody>
            {versions.map(v => (
              <tr key={v.versionNo}>
                <td className="nowrap">{formatTime(v.changedAt)}</td>
                <td><CodeTag terms={changeKindTerms} code={v.changeKind} /></td>
                <td>{v.changedByDisplayName}</td>
                <td>{v.note ?? ''}</td>
                <td>{v.versionNo}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </article>
  );
}
