import type { Metadata } from 'next';
import type { ImportBatchView } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry } from '@/lib/api';
import { formatTime } from '@/lib/format';
import s from './library.module.css';

export const metadata: Metadata = { title: 'Import library' };

// ADR-0015 §4: every batch brought in, with how far its review has come.
export default async function LibraryPage() {
  const batches = await apiTry<ImportBatchView[]>('/v1/import-batches');
  return (
    <section className={s.library}>
      <p className="crumbs">
        <a href="/imports">Import</a>
      </p>
      <h1>Import library</h1>
      <p className={s.lede}>
        Each upload you bring in is read into a list of conversations and documents. Read any of them, choose what to bring in, then
        review what was imported. Nothing is imported until you choose.
      </p>
      <p>
        <a className="button" href="/imports/library/new">Bring in an export or files</a>
      </p>
      {batches.ok ? (
        batches.data.length ? (
          <ul className={s.batches} data-testid="batches">
            {batches.data.map(b => (
              <li key={b.id} className={s.batch}>
                <a href={`/imports/library/${b.id}`}>{b.uploads.map(u => u.fileName).join(', ')}</a>
                <p className={s.meta}>
                  {formatTime(b.createdAt)} ·{' '}
                  {b.status === 'reading'
                    ? 'being read'
                    : b.status === 'failed'
                      ? 'could not be read'
                      : `${b.counts.conversations} conversations, ${b.counts.documents} documents · decided ${b.progress.total - b.progress.undecided} of ${b.progress.total} · imported ${b.progress.imported} · reviewed ${b.progress.reviewed}`}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">Nothing brought in yet.</p>
        )
      ) : (
        <ProblemNotice problem={batches.problem} title="The library could not be loaded." />
      )}
    </section>
  );
}
