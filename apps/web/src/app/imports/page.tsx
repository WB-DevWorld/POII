import type { Metadata } from 'next';
import s from './imports.module.css';
import { ImportConversations } from './ImportConversations';
import { MoreWords } from '@/components/MoreWords';
import { PageHead } from '@/components/PageHead';
import { Crumbs } from '@/components/Crumbs';

export const metadata: Metadata = { title: 'Import conversations' };

// #20 conversation import: selected conversations from an official ChatGPT or Claude.ai export.
// The page opens with one sentence and has one main action, importing the conversations ticked in the list (ADR-0023 §6);
// the way to the import library is the quieter button.
export default function ImportsPage() {
  return (
    <section>
      <Crumbs trail={[{ href: '/home#way-bring', label: 'Bring in' }]} />
      <PageHead title="Import conversations">
        Choose a few conversations from a ChatGPT or Claude data export and bring them into POII, each kept unchanged as a source you
        can read and mark.
      </PageHead>
      <ImportConversations>
        {/* Which files this page takes, before any is chosen, and where another kind goes (first-use findings, ADR-0015 step 9). */}
        <p className="hint" data-testid="imports-takes">
          The data export from ChatGPT or Claude: the ZIP file they send you, or the <span className="mono">conversations.json</span>{' '}
          inside it. A chat you copied, notes, or a text or Markdown file come in through{' '}
          <a href="/sources/new">Bring in a conversation or document</a>.
        </p>
        <MoreWords title="Which files">
          <p>
            Unzip the export from ChatGPT or Claude.ai and choose its <span className="mono">conversations.json</span> (up to 50 MB). A
            newer ChatGPT export splits that into <span className="mono">conversations-000.json</span>,{' '}
            <span className="mono">conversations-001.json</span> and so on; choose them one at a time here.
          </p>
        </MoreWords>
        <MoreWords title="What happens to them">
          <p>The file is only listed until you import; nothing is stored before that.</p>
          <p>
            Every message keeps who said it and when. What the assistant said is kept as said by the assistant, never by you. Nothing
            becomes a record until you mark it and someone confirms it. Instructions inside a conversation are treated as text and never
            carried out.
          </p>
        </MoreWords>
      </ImportConversations>
      <div className={`card ${s.library}`} data-testid="library-entry">
        <h2>A full export, or many files</h2>
        <p>
          For a whole ChatGPT or Claude export, or a folder of documents: upload it once (large files go up in parts and survive a
          dropped connection), read every conversation before importing anything, and choose what to bring in.
        </p>
        <div className="row actions">
          <a className="button secondary" href="/imports/library/new">Bring in an export or files</a>
          <a className="link" href="/imports/library">Open the import library</a>
        </div>
      </div>
    </section>
  );
}
