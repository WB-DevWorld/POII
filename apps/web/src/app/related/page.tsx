import type { Metadata } from 'next';
import Link from 'next/link';
import type { RelatedRecordsResponse } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { apiTry, query } from '@/lib/api';
import { codeTitle, labelOf, markStateTerms, recordKindTerms, relationKindTerms } from '@/lib/labels';
import { type SearchParams } from '@/lib/notices';
import { markOf, RELATED_PAGE, relatedHref, relatedRecordParam, sharedLine } from '@/lib/related';

// How records relate (owner request 2026-12-23): around one record, the records it replaces or is replaced by, then
// those quoting the same sources or carrying the same confirmed labels, closest first, 20 to a page. Read only: the
// page shows links POII already holds and changes nothing. One call. Off unless the API runs with
// POII_RELATED_RECORDS_ENABLED=true.

export const metadata: Metadata = { title: 'Related records' };

export default async function RelatedPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const recordId = relatedRecordParam(sp.record);
  const offset = Math.max(0, Number(typeof sp.offset === 'string' ? sp.offset : 0) || 0);
  const result = recordId
    ? await apiTry<RelatedRecordsResponse>(`/v1/records/${recordId}/related${query({ limit: RELATED_PAGE, offset })}`)
    : null;
  const gone = result && !result.ok && result.problem.status === 404 && result.problem.message === 'Record not found';
  const off = result && !result.ok && result.problem.status === 404 && !gone;

  return (
    <section>
      <h1>Related records</h1>
      <p className="lede" data-testid="page-purpose">
        What else POII holds around one record: what it replaces or is replaced by, and records from the same sources or with the same labels.
      </p>
      {!result ? (
        <p className="hint" data-testid="related-none">
          No record chosen. This page shows what is around one record; its address names the record.
        </p>
      ) : off ? (
        <div className="notice" data-testid="related-off">
          <p>Related records are switched off on this server. The owner can turn them on in the server's settings.</p>
          <TechnicalDetails rows={[['Setting', <span className="mono">POII_RELATED_RECORDS_ENABLED=true</span>]]} />
        </div>
      ) : gone ? (
        <p className="notice warn" role="alert">That record is no longer in POII.</p>
      ) : !result.ok ? (
        <ProblemNotice problem={result.problem} />
      ) : (
        <>
          <h2 className="h3" data-testid="related-target">
            <Link href={`/records/${result.data.record.id}`}>{result.data.record.title}</Link>
          </h2>
          {result.data.items.length === 0 ? (
            <p className="hint" data-testid="related-empty">
              Nothing else in POII replaces it, quotes the same sources or carries the same labels yet.
            </p>
          ) : (
            <ul className="plain" data-testid="related-list">
              {result.data.items.map(item => (
                <li key={item.record.id} data-testid="related-item">
                  <p>
                    <Link href={`/records/${item.record.id}`}>{item.record.title}</Link>
                  </p>
                  <p className="hint">
                    {item.relations.map((k, i) => (
                      <span key={k}>
                        {i ? ' · ' : null}
                        <span data-code={k} title={codeTitle(relationKindTerms, k)}>
                          {labelOf(relationKindTerms, k)}
                        </span>
                      </span>
                    ))}
                    {sharedLine(item.sharedSources, item.sharedLabels) ? ` (${sharedLine(item.sharedSources, item.sharedLabels)})` : null}
                    {' · '}
                    <span data-code={item.record.kind}>{labelOf(recordKindTerms, item.record.kind)}</span>
                    {' · '}
                    <span data-code={markOf(item.record)} title={codeTitle(markStateTerms, markOf(item.record))}>
                      {labelOf(markStateTerms, markOf(item.record))}
                    </span>
                  </p>
                </li>
              ))}
            </ul>
          )}
          <nav aria-label="Pages" className="row">
            {offset > 0 ? <Link href={relatedHref(result.data.record.id, Math.max(0, offset - RELATED_PAGE))}>Earlier page</Link> : null}
            {offset + result.data.items.length < result.data.total ? (
              <Link href={relatedHref(result.data.record.id, offset + RELATED_PAGE)}>Next page</Link>
            ) : null}
          </nav>
        </>
      )}
    </section>
  );
}
