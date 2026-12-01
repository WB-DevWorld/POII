import type { AssignmentView, LabelView, MeResponse, SourceDetail } from '@poii/contracts';
import { addSourceLabelAction, decideAssignmentAction, removeAssignmentAction } from '@/app/labels/actions';
import { apiTry, query } from '@/lib/api';
import { LABEL_LIMIT, choiceValue, excerpt, passageHref } from '@/lib/labelling';
import { assignmentMadeByTerms, codeTitle, labelKindTerms, labelOf } from '@/lib/labels';
import { ActionForm, SubmitButton } from './ActionForm';
import { CodeTag } from './Badges';
import { ProblemNotice } from './ProblemNotice';
import s from './SourceLabels.module.css';

// The labels panel on a source's page (ADR-0015 §6): the topics, tags and mentions on this source and on its
// passages, the suggestions waiting for a decision, and a way to add one: choose an existing label from a <datalist>
// (by name or synonym) or make a new tag in place. A person with authority takes a label off and confirms or rejects
// a suggestion. A server component: it fetches its own data, and every control is a form, so it works without
// JavaScript. A label never changes the source.

/** Confirm or reject one suggestion. Only a person with authority decides; the page shows this only to them. */
export function SuggestionActions({ assignment, back, what }: { assignment: AssignmentView; back: string; what: string }) {
  return (
    <ActionForm action={decideAssignmentAction} className={s.decide} aria-label={`Decide on the suggestion ${what}`} testId="decide-suggestion">
      <input type="hidden" name="assignmentId" value={assignment.id} />
      <input type="hidden" name="back" value={back} />
      <SubmitButton className="secondary" name="state" value="confirmed">
        Confirm
      </SubmitButton>
      <SubmitButton className="secondary" name="state" value="rejected">
        Reject
      </SubmitButton>
    </ActionForm>
  );
}

function TakeOff({ assignment, back }: { assignment: AssignmentView; back: string }) {
  return (
    <ActionForm action={removeAssignmentAction} className={s.takeOff} aria-label={`Take ${assignment.label.name} off`}>
      <input type="hidden" name="assignmentId" value={assignment.id} />
      <input type="hidden" name="back" value={back} />
      <SubmitButton className="secondary">
        Take off<span className="visually-hidden"> “{assignment.label.name}”</span>
      </SubmitButton>
    </ActionForm>
  );
}

function Chip({ assignment, back, canConfirm }: { assignment: AssignmentView; back: string; canConfirm: boolean }) {
  const { label } = assignment;
  return (
    <li className={s.chip} data-testid="source-label" data-label={label.id} data-made-by={assignment.madeBy}>
      <span className={s.chipText}>
        <a className={s.chipName} href={`/labels/${label.id}`}>
          {label.name}
        </a>
        <span className={s.chipKind} data-code={label.kind} title={codeTitle(labelKindTerms, label.kind)}>
          {labelOf(labelKindTerms, label.kind)}
        </span>
        {assignment.madeBy === 'rule' ? <CodeTag terms={assignmentMadeByTerms} code="rule" testId="by-rule" /> : null}
      </span>
      {canConfirm ? <TakeOff assignment={assignment} back={back} /> : null}
    </li>
  );
}

export async function SourceLabels({ source }: { source: SourceDetail }) {
  const [assignmentsResult, labelsResult, meResult] = await Promise.all([
    apiTry<AssignmentView[]>(`/v1/assignments${query({ sourceId: source.id, limit: 500 })}`),
    apiTry<LabelView[]>(`/v1/labels${query({ limit: LABEL_LIMIT })}`),
    apiTry<MeResponse>('/v1/me'),
  ]);
  const assignments = assignmentsResult.ok ? assignmentsResult.data : [];
  const labels = labelsResult.ok ? labelsResult.data : [];
  const canConfirm = meResult.ok ? meResult.data.capabilities.canConfirm : true;
  const back = `/sources/${source.id}`;

  const onSource = assignments.filter(a => a.target === 'source' && a.state === 'confirmed');
  const onPassages = assignments.filter(a => a.target === 'passage' && a.state === 'confirmed');
  const waiting = assignments.filter(a => a.state === 'suggested');
  const rejected = assignments.filter(a => a.state === 'rejected');

  // The passages, each once, in the order they appear (the current version first).
  const passages = new Map<string, AssignmentView[]>();
  for (const a of [...onPassages].sort((x, y) => (x.revisionId === y.revisionId ? (x.startChar ?? 0) - (y.startChar ?? 0) : x.revisionId === source.currentRevision.id ? -1 : 1))) {
    const key = `${a.revisionId}:${a.startChar}:${a.endChar}`;
    passages.set(key, [...(passages.get(key) ?? []), a]);
  }
  const versionOf = (revisionId: string | null) => source.revisions.find(r => r.id === revisionId)?.revisionNo;
  const passageText = (a: AssignmentView) =>
    a.revisionId === source.currentRevision.id && a.startChar !== null && a.endChar !== null
      ? `“${excerpt(source.currentRevision.contentText, a.startChar, a.endChar)}”`
      : `A passage in version ${versionOf(a.revisionId) ?? '?'}`;
  const where = (a: AssignmentView) => (a.target === 'passage' ? `on the passage ${passageText(a)}` : a.target === 'record' ? 'on a record' : 'on this source');

  return (
    <section id="labels" className={s.panel} aria-labelledby="source-labels-title" data-testid="source-labels">
      <h2 id="source-labels-title" className={s.title}>
        Labels
      </h2>
      <p className={s.hint}>Topics, tags and mentions on this source and on its passages. A label never changes the source.</p>
      {!assignmentsResult.ok ? <ProblemNotice problem={assignmentsResult.problem} title="The labels on this source could not be loaded." /> : null}

      <h3 className={s.subTitle}>On this source</h3>
      {onSource.length ? (
        <ul className={s.chips} data-testid="labels-on-source">
          {onSource.map(a => (
            <Chip key={a.id} assignment={a} back={back} canConfirm={canConfirm} />
          ))}
        </ul>
      ) : (
        <p className={s.empty}>No label on this source yet.</p>
      )}

      {passages.size ? (
        <>
          <h3 className={s.subTitle}>On its passages</h3>
          <ul className={s.passages} data-testid="labels-on-passages">
            {[...passages.values()].map(group => {
              const a = group[0]!;
              return (
                <li key={`${a.revisionId}:${a.startChar}:${a.endChar}`} className={s.passage}>
                  {a.sourceId && a.revisionId && a.startChar !== null && a.endChar !== null ? (
                    <a className={s.quote} href={passageHref(a.sourceId, a.revisionId, a.startChar, a.endChar)} data-testid="passage-link">
                      {passageText(a)}
                    </a>
                  ) : null}
                  <ul className={s.chips}>
                    {group.map(g => (
                      <Chip key={g.id} assignment={g} back={back} canConfirm={canConfirm} />
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}

      {waiting.length ? (
        <>
          <h3 className={s.subTitle}>Suggested · {waiting.length}</h3>
          {!canConfirm ? <p className={s.hint}>Only a person with authority confirms or rejects a suggestion.</p> : null}
          <ul className={s.suggestions} data-testid="label-suggestions">
            {waiting.map(a => (
              <li key={a.id} className={s.suggestion} data-testid="label-suggestion" data-label={a.label.id}>
                <span className={s.chipText}>
                  <a className={s.chipName} href={`/labels/${a.label.id}`}>
                    {a.label.name}
                  </a>
                  <span className={s.chipKind} data-code={a.label.kind}>
                    {labelOf(labelKindTerms, a.label.kind)}
                  </span>
                  <CodeTag terms={assignmentMadeByTerms} code={a.madeBy} tone="warn" />
                  <span className={s.where}>{where(a)}</span>
                </span>
                {canConfirm ? <SuggestionActions assignment={a} back={back} what={a.label.name} /> : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {rejected.length ? (
        <p className={s.hint} data-testid="labels-rejected">
          Rejected here, and not suggested again: {rejected.map(a => a.label.name).join(', ')}.
        </p>
      ) : null}

      <ActionForm action={addSourceLabelAction} className={s.add} aria-label="Add a label" testId="add-label">
        <input type="hidden" name="sourceId" value={source.id} />
        <label htmlFor="add-label-input">Add a label</label>
        <div className={s.addRow}>
          <input
            id="add-label-input"
            name="label"
            list="add-label-choices"
            maxLength={200}
            autoComplete="off"
            required
            aria-describedby="add-label-hint"
            placeholder="A topic, tag or mention"
          />
          <SubmitButton name="mode" value="existing">
            Add label
          </SubmitButton>
          <SubmitButton className="secondary" name="mode" value="tag">
            Create as a new tag
          </SubmitButton>
        </div>
        <datalist id="add-label-choices">
          {labels.map(l => (
            <option
              key={l.id}
              value={choiceValue(l, labels)}
              label={`${labelOf(labelKindTerms, l.kind)}${l.synonyms.length ? ` · also ${l.synonyms.join(', ')}` : ''}`}
            />
          ))}
        </datalist>
        <p id="add-label-hint" className={s.hint}>
          Choose a label from the list, by its name or a synonym, or make a new tag with the name you typed. All labels are in{' '}
          <a href="/labels">Topics and tags</a>.
        </p>
      </ActionForm>
    </section>
  );
}
