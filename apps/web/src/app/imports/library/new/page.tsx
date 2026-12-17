import type { Metadata } from 'next';
import { ExportUploader } from '@/components/ExportUploader';
import s from '../library.module.css';
import { Crumbs } from '@/components/Crumbs';

export const metadata: Metadata = { title: 'Bring in an export or files' };

// ADR-0015 §4 and ADR-0017: a full export or many files, sent in parts that survive a dropped connection.
// The page opens with one sentence, then its one action, the upload; which files work and what happens to them come
// after it, under their own headings (ADR-0023 §6).
export default function NewBatchPage() {
  return (
    <section className={s.library}>
      <Crumbs trail={[{ href: '/imports', label: 'Import' }, { href: '/imports/library', label: 'Import library' }]} />
      <h1>Bring in an export or files</h1>
      <p className={s.lede} data-testid="page-purpose">
        Upload a ChatGPT or Claude data export, or Markdown and text files, and POII lists every conversation and document in it for
        you to read before anything is imported.
      </p>
      <ExportUploader />
      <div className={s.help}>
        <h2>Which files</h2>
        <p>
          A ChatGPT or Claude data export: the ZIP file as you downloaded it, or its <code>conversations.json</code>. A newer ChatGPT
          export splits that into <code>conversations-000.json</code>, <code>conversations-001.json</code> and so on, which you can
          choose together. Markdown and text files work too. Large files are fine: they go up in parts, and if the connection drops,
          choose the same file again and it continues where it stopped.
        </p>
        <h2>What happens to them</h2>
        <p>
          Every file is kept exactly as it arrived. POII then lists every conversation and document so you can read them; nothing is
          imported until you choose. Keep your own copy of the export too.
        </p>
      </div>
    </section>
  );
}
