import type { Metadata } from 'next';
import type { MeetingStatus } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Crumbs } from '@/components/Crumbs';
import { ProblemNotice } from '@/components/ProblemNotice';
import { SwitchedOff } from '@/components/SwitchedOff';
import { apiTry } from '@/lib/api';
import { importTranscriptAction } from './actions';

export const metadata: Metadata = { title: 'Bring in a meeting' };

// ADR-0029: a transcript another tool made needs no AI and no key; recording one is a second page, there only when a
// transcription provider is set up. While meetings are switched off (ADR-0027) nothing links here and the page says so.
export default async function MeetingsPage() {
  const status = await apiTry<MeetingStatus>('/v1/meetings/status');
  if (!status.ok && status.problem.status === 404) return <SwitchedOff title="Meetings" />;
  return (
    <section>
      <Crumbs trail={[{ href: '/imports', label: 'Import' }]} />
      <h1>Bring in a meeting</h1>
      <p className="lede" data-testid="page-purpose">
        Add the transcript of a meeting, and POII keeps who said what as a source you can read, mark and quote.
      </p>
      {status.ok ? null : <ProblemNotice problem={status.problem} />}
      <ActionForm action={importTranscriptAction} className="card stack" aria-label="Meeting transcript" testId="transcript-form">
        <label htmlFor="meeting-file">Transcript file</label>
        <input id="meeting-file" name="file" type="file" accept=".vtt,.srt,.txt,.md,text/vtt,text/plain" aria-describedby="meeting-file-hint" />
        <p className="hint" id="meeting-file-hint">
          From Zoom, Teams, Google Meet, Otter or another tool: a .vtt, .srt or text file. Speakers keep the names that tool gave them.
        </p>

        <label htmlFor="meeting-content">…or paste the transcript</label>
        <textarea id="meeting-content" name="content" className="raw" spellCheck={false} />

        <label htmlFor="meeting-title">Title</label>
        <input id="meeting-title" name="title" maxLength={400} aria-describedby="meeting-title-hint" />
        <p className="hint" id="meeting-title-hint">Defaults to the file name.</p>

        <label htmlFor="meeting-started">When it started (UTC), if you know it</label>
        <input id="meeting-started" name="startedAt" type="datetime-local" />

        <label className="check">
          <input type="checkbox" name="proposeDecisions" defaultChecked /> Suggest the decisions said in it
        </label>
        <p className="hint">
          POII looks for sentences worded as a decision, such as “we decided”. No AI is used. Each one waits for review, and only a
          person can confirm it.
        </p>

        <label className="check">
          <input type="checkbox" name="neverSendToAi" /> Never send to AI
        </label>

        <div className="row actions">
          <SubmitButton>Save meeting</SubmitButton>
        </div>
      </ActionForm>
      {status.ok ? (
        <div className="card" data-testid="record-entry">
          <h2>Record a meeting, or use a recording</h2>
          {status.data.recording.available ? (
            <p>
              <a className="button secondary" href="/meetings/record">Open the recorder</a>
            </p>
          ) : (
            <p>{status.data.recording.reason}</p>
          )}
        </div>
      ) : null}
    </section>
  );
}
