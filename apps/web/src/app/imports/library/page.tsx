import type { Metadata } from 'next';
import type { ImportBatchView } from '@poii/contracts';
import { Icon } from '@/components/Icon';
import { PageHead } from '@/components/PageHead';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { apiTry } from '@/lib/api';
import { formatBytes } from '@/lib/backup';
import { formatTime } from '@/lib/format';
import { codeTitle, importBatchStatusTerms, labelOf } from '@/lib/labels';
import s from './library.module.css';
import { nameOfUpload } from './upload-name';
import { Crumbs } from '@/components/Crumbs';

export const metadata: Metadata = { title: 'Import library' };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ADR-0015 §4: every upload brought in, with how far its review has come. Not a registry (ADR-0023 §6): the page opens
// with one sentence and one main action; each upload leads with its name in words ("ChatGPT export of 2 Dec 2026"),
// then its file names, when it came in and what it holds; where its reading stands is a plain-word tag; its ids and hashes sit under "Technical details".
export default async function LibraryPage() {
  const batches = await apiTry<ImportBatchView[]>('/v1/import-batches');
  const names = batches.ok ? batches.data.map(nameOfUpload) : [];
  const empty = batches.ok && !batches.data.length;
  const bringIn = (
    <a className="button" href="/imports/library/new">
      <Icon name="import" />
      Bring in an export or files
    </a>
  );
  return (
    <section className={s.library}>
      <Crumbs trail={[{ href: '/imports', label: 'Import' }]} />
      {/* With nothing uploaded yet, the empty card holds the one action instead. */}
      <PageHead title="Import library" actions={empty ? null : bringIn}>
        Every export or set of files you uploaded, with the conversations and documents POII found in it, so you can read them first
        and choose what to bring in.
      </PageHead>
      {batches.ok ? (
        batches.data.length ? (
          <ul className={s.batches} data-testid="batches">
            {batches.data.map((b, i) => (
              <li key={b.id} className={s.batch} data-testid="batch-row" data-batch-id={b.id}>
                <span className={s.tile}>
                  <Icon name="import" />
                </span>
                <a className={s.batchName} href={`/imports/library/${b.id}`}>{names[i]}</a>
                <p className={s.meta} data-testid="batch-files">
                  {b.uploads.map(u => u.fileName).join(', ')} · {formatTime(b.createdAt)}
                  {b.status === 'ready'
                    ? ` · ${plural(b.counts.conversations, 'conversation', 'conversations')}, ${plural(b.counts.documents, 'document', 'documents')} · decided ${b.progress.total - b.progress.undecided} of ${b.progress.total} · imported ${b.progress.imported} · reviewed ${b.progress.reviewed}`
                    : ''}
                </p>
                <p className={s.batchTag}>
                  <span
                    className={`tag ${b.status === 'ready' ? 'ok' : ''}`.trim()}
                    data-code={b.status}
                    title={codeTitle(importBatchStatusTerms, b.status)}
                  >
                    {labelOf(importBatchStatusTerms, b.status)}
                  </span>
                </p>
                <TechnicalDetails
                  testId="batch-technical"
                  rows={[
                    ['Import batch id', b.id],
                    ...b.uploads.map((u, i): [string, string] => [
                      `File ${i + 1}`,
                      `${u.fileName} · ${formatBytes(u.byteLength)} · SHA-256 ${u.sha256} · upload ${u.uploadId}`,
                    ]),
                  ]}
                />
              </li>
            ))}
          </ul>
        ) : (
          <div className="card empty" data-testid="library-empty">
            <h2>Nothing brought in yet</h2>
            <p>Upload an export or files: POII lists what is in it, and imports nothing until you choose.</p>
            <div className="row actions">{bringIn}</div>
          </div>
        )
      ) : (
        <ProblemNotice problem={batches.problem} title="The library could not be loaded." />
      )}
    </section>
  );
}
