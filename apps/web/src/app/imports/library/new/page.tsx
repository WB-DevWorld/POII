import type { Metadata } from 'next';
import { ExportUploader } from '@/components/ExportUploader';
import { LIBRARY_ACCEPT } from '@/lib/file-parts';
import s from '../library.module.css';
import { MoreWords } from '@/components/MoreWords';
import { PageHead } from '@/components/PageHead';
import { Crumbs } from '@/components/Crumbs';

export const metadata: Metadata = { title: 'Bring in an export or files' };

// ADR-0015 §4 and ADR-0017: a full export or many files, sent in parts that survive a dropped connection.
// The page opens with one sentence, then its one action, the upload; which files work and what happens to them come
// after it, each a line that opens (ADR-0023 §6).
export default function NewBatchPage() {
  return (
    <section className={s.library}>
      <Crumbs trail={[{ href: '/imports', label: 'Import' }, { href: '/imports/library', label: 'Import library' }]} />
      <PageHead title="Bring in an export or files">
        Upload a ChatGPT or Claude data export, or documents (PDF, Word, Excel, PowerPoint, Markdown and text files), and POII lists
        every conversation and document in it for you to read before anything is imported.
      </PageHead>
      <ExportUploader accept={LIBRARY_ACCEPT} />
      <div className={s.help}>
        <MoreWords title="Which files">
          <p>
            A ChatGPT or Claude data export: the ZIP file as you downloaded it, or its <code>conversations.json</code>. A newer ChatGPT
            export splits that into <code>conversations-000.json</code>, <code>conversations-001.json</code> and so on, which you can
            choose together. Large files are fine: they go up in parts, and if the connection drops, choose the same file again and it
            continues where it stopped.
          </p>
          <p data-testid="library-kinds">
            Documents, on their own or inside the ZIP: PDF, Word (<code>.docx</code>, <code>.docm</code>), Excel (<code>.xlsx</code>,{' '}
            <code>.xlsm</code>), PowerPoint (<code>.pptx</code>, <code>.pptm</code>), Markdown and text files, CSV and TSV. POII
            recognises each by its content, not its name, and reads it before you choose, as it does on Add a source. A PDF or office
            file is kept unchanged as its original, up to 200 MB; a larger one is listed as not read.
          </p>
          <p data-testid="library-not-read">
            Pictures, old Office files (<code>.doc</code>, <code>.xls</code>, <code>.ppt</code>) and other kinds are listed as not read
            and are not imported. Bring them in one at a time on <a href="/sources/new">Add a source</a>, which keeps them unchanged.
          </p>
        </MoreWords>
        <MoreWords title="What happens to them">
          <p>
            Every file is kept exactly as it arrived. POII then lists every conversation and document so you can read them; nothing is
            imported until you choose. Keep your own copy of the export too.
          </p>
        </MoreWords>
      </div>
    </section>
  );
}
