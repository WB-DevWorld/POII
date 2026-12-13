import type { Metadata } from 'next';
import { SubmitButton } from '@/components/ActionForm';
import { createSourceAction } from '@/app/actions';
import { DraftForm } from '@/app/offline/DraftForm';
import { draftSpec } from '@/lib/offline-drafts-forms';
import { offlinePerson } from '@/lib/offline-person';

export const metadata: Metadata = { title: 'Add a source' };

export default async function NewSourcePage() {
  const person = await offlinePerson();
  return (
    <section>
      <h1>Add a source</h1>
      {/* One sentence saying what the page is for; its one main action is "Save source" (ADR-0023 §6). */}
      <p className="lede" data-testid="page-purpose">
        Paste a conversation or notes, or upload a text or Markdown file, and POII keeps it exactly as it is for you to read and
        mark what matters.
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
        <label htmlFor="src-title">Title</label>
        <input id="src-title" name="title" maxLength={500} aria-describedby="src-title-hint" />
        <p className="hint" id="src-title-hint">Defaults to the file name for uploads.</p>

        <label htmlFor="src-content">Paste text or Markdown</label>
        <textarea id="src-content" name="content" className="raw" spellCheck={false} />

        <label htmlFor="src-file">…or upload a file</label>
        <input id="src-file" name="file" type="file" accept=".md,.markdown,.txt,.json,text/plain,text/markdown,application/json" />
        <p className="hint">
          If a file is chosen, its content is used instead of the pasted text. Instructions inside the text are treated as text and
          never carried out.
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
