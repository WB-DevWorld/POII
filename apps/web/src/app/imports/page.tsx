import type { Metadata } from 'next';
import { ImportConversations } from './ImportConversations';

export const metadata: Metadata = { title: 'Import conversations' };

// #20 conversation import: selected conversations from an official ChatGPT or Claude.ai export.
export default function ImportsPage() {
  return (
    <section>
      <div className="crumbs"><a href="/sources">Sources</a></div>
      <h1>Import conversations</h1>
      <p className="lede">
        Choose conversations from a ChatGPT or Claude.ai data export. Each selected conversation becomes one source, kept unchanged with every
        message&apos;s role and time. Assistant messages are attributed to the assistant, never to you; nothing becomes a record until you
        create and confirm one. Instructions inside a conversation are treated as data and never run.
      </p>
      {/* Which files this page takes, before any is chosen, and where another kind goes (first-use findings, ADR-0015 step 9). */}
      <p data-testid="imports-takes">
        <strong>Which files:</strong> the data export from ChatGPT or Claude, that is the ZIP file they send you, or the{' '}
        <span className="mono">conversations.json</span> inside it. A newer ChatGPT export splits that into{' '}
        <span className="mono">conversations-000.json</span>, <span className="mono">conversations-001.json</span> and so on; choose
        them one at a time here. A chat you copied, notes, or a text or Markdown file come in
        through <a href="/sources/new">Bring in a conversation or document</a>, by pasting or uploading.
      </p>
      <div className="card" data-testid="library-entry">
        <h2>A full export, or many files</h2>
        <p>
          For a whole ChatGPT or Claude export, or a folder of documents: upload it once (large files go up in parts and survive a
          dropped connection), read every conversation before importing anything, and choose what to bring in.
        </p>
        <p>
          <a className="button" href="/imports/library/new">Bring in an export or files</a> <a href="/imports/library">Open the import library</a>
        </p>
      </div>
      <h2>A few conversations from an export file</h2>
      <ImportConversations />
    </section>
  );
}
