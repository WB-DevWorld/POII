import type { Metadata } from 'next';
import type { ProjectView } from '@poii/contracts';
import { SubmitButton } from '@/components/ActionForm';
import { createSourceAction } from '@/app/actions';
import { DraftForm } from '@/app/offline/DraftForm';
import { FileSendField } from '@/components/FileSendField';
import { apiTry } from '@/lib/api';
import { FILE_ACCEPT } from '@/lib/file-parts';
import { idOrUndefined } from '@/lib/files';
import { first, type SearchParams } from '@/lib/notices';
import { draftSpec } from '@/lib/offline-drafts-forms';
import { offlinePerson } from '@/lib/offline-person';

export const metadata: Metadata = { title: 'Add a source' };

export default async function NewSourcePage({ searchParams }: { searchParams: SearchParams }) {
  // From a project's page (`?project=<id>`, ADR-0023 open point 2): the source is filed in that project when it is
  // saved, or for a file that is not text once the job has read it. Only a project that is there and not archived is
  // kept; anything else adds the source unfiled, as before.
  const asked = idOrUndefined(first((await searchParams).project));
  const [person, projects] = await Promise.all([offlinePerson(), asked ? apiTry<ProjectView[]>('/v1/projects') : null]);
  const project = projects?.ok ? projects.data.find(p => p.id === asked && !p.archivedAt) : undefined;
  return (
    <section>
      <h1>Add a source</h1>
      {/* One sentence saying what the page is for; its one main action is "Save source" (ADR-0023 §6). */}
      <p className="lede" data-testid="page-purpose">
        Paste a conversation or notes, or upload a file (text or Markdown, a PDF, a Word, Excel or PowerPoint file, or a picture), and
        POII keeps it exactly as it is for you to read and mark what matters.
      </p>
      {/* Typed drafts (ADR-0015 §10): the title and pasted text stay on the device until they can be sent, unless
          "Never send to AI" is ticked. The origin fields are not kept (a URL can hold a link's secret). */}
      <DraftForm
        action={createSourceAction}
        className="card stack"
        aria-label="New source"
        testId="new-source-form"
        draft={draftSpec(person, 'source-new', [], null, false, 'neverSendToAi')}
      >
        {project ? (
          <p className="hint" data-testid="new-source-project">
            <input type="hidden" name="projectId" value={project.id} />
            What you add is filed in the project {project.name}: pasted text or a text file when you save it, a PDF, an office file or a
            picture once POII has read it.
          </p>
        ) : null}
        <label htmlFor="src-title">Title</label>
        <input id="src-title" name="title" maxLength={500} aria-describedby="src-title-hint" />
        <p className="hint" id="src-title-hint">Defaults to the file name for uploads.</p>

        <label htmlFor="src-content">Paste text or Markdown</label>
        <textarea id="src-content" name="content" className="raw" spellCheck={false} />

        <label htmlFor="src-file">…or upload a file</label>
        <FileSendField id="src-file" name="file" accept={FILE_ACCEPT} describedBy="src-file-hint" />
        <p className="hint" id="src-file-hint">
          If a file is chosen, its content is used instead of the pasted text. Instructions inside the text are treated as text and
          never carried out. A PDF, an office file or a picture is kept unchanged as its original, and POII reads the text it holds; up
          to 200 MB. Sound, video and archives are not kept.
        </p>

        <label className="check">
          <input type="checkbox" name="neverSendToAi" /> Never send to AI
        </label>
        <p className="hint">Covers this source and every record that quotes it. Exports for an AI leave them out. It can be changed later on the source page.</p>

        <details>
          <summary>Origin (optional)</summary>
          <label htmlFor="src-platform">Platform</label>
          <input id="src-platform" name="platform" maxLength={200} placeholder="e.g. ChatGPT, Slack, email" />
          <label htmlFor="src-url">URL</label>
          <input id="src-url" name="url" type="url" maxLength={2000} />
          <label htmlFor="src-conv">Conversation id (from the platform, if any)</label>
          <input id="src-conv" name="conversationId" maxLength={500} />
        </details>

        <div className="row actions">
          <SubmitButton>Save source</SubmitButton>
          <a href="/sources" className="button secondary">Cancel</a>
        </div>
      </DraftForm>
    </section>
  );
}
