'use client';

import { createContext, use, useState, type ReactNode } from 'react';
import { DraftForm } from '@/app/offline/DraftForm';
import type { ActionState } from '@/lib/action-state';
import type { DraftSpec } from '@/lib/offline-drafts-forms';
import { titleFromExcerpt, type Span } from '@/lib/offsets';
import { sliceOf, type PageText } from '@/lib/page-text';
import { SubmitButton } from './ActionForm';
import { SpanFields, spanSummary, useSpanSelection, type EvidenceRoleValue } from './SpanPicker';

type Props = {
  action: (state: ActionState, formData: FormData) => Promise<ActionState>;
  sourceId: string;
  revisionId: string;
  /** The page of the text being read. */
  content: PageText;
  /** The record's own fields (components/RecordFields.tsx), rendered on the server, with `CandidateTitle` as the title's. */
  children: ReactNode;
  initialSpan: Span | null;
  preId?: string;
  /** Typed drafts (app/offline/DraftForm.tsx): the title and text stay on the device until they can be sent. */
  draft?: DraftSpec;
  /** The second button (components/SaveAndConfirm.tsx), for someone who may confirm. */
  saveAndConfirm?: ReactNode;
};

const Title = createContext<{ title: string; setTitle: (title: string) => void }>({ title: '', setTitle: () => {} });

/** The title's input: it follows the first passage picked, until it is typed in. */
export function CandidateTitle({ id }: { id: string }) {
  const { title, setTitle } = use(Title);
  return <input id={id} name="title" required maxLength={500} value={title} onChange={e => setTitle(e.target.value)} />;
}

type KeptSpan = Span & { role: EvidenceRoleValue };

/**
 * "Create candidate from selection": select text in the source and the offsets, excerpt and a title prefill
 * follow. A candidate can cite several passages of this source: keep a span, then select the next one. Without
 * JavaScript the offset inputs can be typed by hand and the form still submits (with one span).
 */
export function CandidateForm({ action, sourceId, revisionId, content, initialSpan, preId, draft, saveAndConfirm, children }: Props) {
  const [title, setTitle] = useState(initialSpan ? titleFromExcerpt(sliceOf(content, initialSpan.start, initialSpan.end)) : '');
  const [kept, setKept] = useState<KeptSpan[]>([]);
  const selection = useSpanSelection({
    content,
    initialSpan,
    preId,
    // The title follows the first passage only; later ones must not overwrite it.
    onPick: span => {
      if (kept.length === 0) setTitle(titleFromExcerpt(sliceOf(content, span.start, span.end)));
    },
  });
  const { picked, role, enhanced } = selection;

  const keep = () => {
    if (!picked) return;
    setKept(list => (list.some(s => s.start === picked.start && s.end === picked.end) ? list : [...list, { ...picked, role }]));
    selection.clear();
  };

  return (
    <DraftForm action={action} className="card candidate-form" aria-label="New record from the selected text" testId="candidate-form" draft={draft}>
      <h2 id="candidate">New record from the selected text</h2>
      <p className="hint">
        {enhanced
          ? 'Select the passage in the text, then press "Use current selection". The quote and a title fill in here. "Save for review" saves the record awaiting review.'
          : 'Open "Give the passage by its position" and enter where the passage starts and ends (the start and end values of a link to it).'}
      </p>
      <input type="hidden" name="sourceId" value={sourceId} />
      <input type="hidden" name="revisionId" value={revisionId} />
      {kept.length ? (
        <fieldset data-testid="kept-spans">
          <legend>Passages kept for this record</legend>
          <ul className="plain">
            {kept.map(s => {
              const excerpt = sliceOf(content, s.start, s.end);
              return (
                <li key={`${s.start}-${s.end}`} className="excerpt">
                  {/* Same wire format as the supersede form: "sourceId|revisionId|start|end|role". */}
                  <input type="hidden" name="keepEvidence" value={[sourceId, revisionId, s.start, s.end, s.role].join('|')} />
                  <span className="hint">
                    {spanSummary(content, s)}, {s.role === 'primary' ? 'main evidence' : 'supporting'}
                  </span>
                  <blockquote>{excerpt.length > 300 ? `${excerpt.slice(0, 300)}…` : excerpt}</blockquote>
                  <button type="button" className="secondary" onClick={() => setKept(list => list.filter(k => k !== s))}>
                    Drop this passage
                  </button>
                </li>
              );
            })}
          </ul>
        </fieldset>
      ) : null}
      <SpanFields
        idPrefix="cand"
        legend={kept.length ? 'Another quoted passage (optional)' : 'Quoted passage'}
        content={content}
        selection={selection}
      >
        <button type="button" className="secondary" onClick={keep} disabled={!picked} data-testid="keep-span">
          Keep this passage and select another
        </button>
      </SpanFields>
      {enhanced && kept.length === 0 ? (
        <p className="hint">A record can quote more than one passage of this source: keep one, then select the next.</p>
      ) : null}
      <Title value={{ title, setTitle }}>{children}</Title>
      <div className="row actions">
        <SubmitButton>Save for review</SubmitButton>
        {saveAndConfirm}
      </div>
    </DraftForm>
  );
}
