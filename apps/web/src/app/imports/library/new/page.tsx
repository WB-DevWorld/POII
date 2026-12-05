import type { Metadata } from 'next';
import { ExportUploader } from '@/components/ExportUploader';
import s from '../library.module.css';

export const metadata: Metadata = { title: 'Bring in an export or files' };

// ADR-0015 §4 and ADR-0017: a full export or many files, sent in parts that survive a dropped connection.
export default function NewBatchPage() {
  return (
    <section className={s.library}>
      <p className="crumbs">
        <a href="/imports">Import</a> <span aria-hidden="true">›</span> <a href="/imports/library">Import library</a>
      </p>
      <h1>Bring in an export or files</h1>
      <div className={s.lede}>
        <p>
          Choose a ChatGPT or Claude data export (the ZIP file as you downloaded it, or its <code>conversations.json</code>; a newer
          ChatGPT export splits that into <code>conversations-000.json</code>, <code>conversations-001.json</code> and so on, which
          you can choose together), or Markdown and text files. Large files are fine: they go up in parts, and if the connection
          drops, choose the same file again and it continues where it stopped.
        </p>
        <p>
          Every file is kept exactly as it arrived. POII then lists every conversation and document so you can read them; nothing is
          imported until you choose. Keep your own copy of the export too.
        </p>
      </div>
      <ExportUploader />
    </section>
  );
}
