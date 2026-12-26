import type { Metadata } from 'next';
import type { MeetingStatus, PastChatsRuns } from '@poii/contracts';
import { ImportConversations } from './ImportConversations';
import { Crumbs } from '@/components/Crumbs';
import { apiTry } from '@/lib/api';

export const metadata: Metadata = { title: 'Import conversations' };

// #20 conversation import: selected conversations from an official ChatGPT or Claude.ai export.
// The page opens with one sentence and has one main action, importing the conversations ticked in the list (ADR-0023 §6);
// the way to the import library is the quieter button.
export default async function ImportsPage() {
  // Off unless this POII switches them on (ADR-0029): the API then answers 404 and nothing is offered.
  const [meetings, pastChats] = await Promise.all([apiTry<MeetingStatus>('/v1/meetings/status'), apiTry<PastChatsRuns>('/v1/past-chats/runs')]);
  return (
    <section>
      <Crumbs trail={[{ href: '/home#way-bring', label: 'Bring in' }]} />
      <h1>Import conversations</h1>
      <p className="lede" data-testid="page-purpose">
        Choose a few conversations from a ChatGPT or Claude data export and bring them into POII, each kept unchanged as a source you
        can read and mark.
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
          <a className="button secondary" href="/imports/library/new">Bring in an export or files</a> <a href="/imports/library">Open the import library</a>
        </p>
      </div>
      {meetings.ok ? (
        <div className="card" data-testid="meetings-entry">
          <h2>A meeting</h2>
          <p>Add a meeting’s transcript{meetings.data.recording.available ? ', or record one,' : ''} and see the decisions said in it.</p>
          <p>
            <a className="button secondary" href="/meetings">Bring in a meeting</a>
          </p>
        </div>
      ) : null}
      {pastChats.ok ? (
        <div className="card" data-testid="past-chats-entry">
          <h2>All your past chats, by themselves</h2>
          <p>A small program on your computer can bring in past ChatGPT, Claude and Claude Code chats, and keep looking for new ones.</p>
          <p>
            <a className="button secondary" href="/imports/past-chats">See how, and what arrived</a>
          </p>
        </div>
      ) : null}
      <h2>A few conversations from an export file</h2>
      <ImportConversations />
      <p className="hint">
        Every message keeps who said it and when. What the assistant said is kept as said by the assistant, never by you. Nothing
        becomes a record until you mark it and someone confirms it. Instructions inside a conversation are treated as text and never
        carried out.
      </p>
    </section>
  );
}
