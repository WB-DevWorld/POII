import type { ActorView, AssignmentView, LabelView, SourceDetail, SourceFiling, SuggestionsResponse } from '@poii/contracts';
import { addSourceLabelAction, removeAssignmentAction } from '@/app/labels/actions';
import { meTry } from '@/lib/me';
import { apiTry, query, type Result } from '@/lib/api';
import { filesHref, pathText } from '@/lib/files';
import { LABEL_CHOICES, choiceValue, excerpt, labelChoicesPath, passageHref, wordsOf, type PassageWords } from '@/lib/labelling';
import { assignmentMadeByTerms, codeTitle, labelKindTerms, labelOf } from '@/lib/labels';
import { SOURCE_SUGGESTIONS, actorNames, suggestionsApiPath, suggestionsHref } from '@/lib/suggestions';
import { ActionForm, SubmitButton } from './ActionForm';
import { CodeTag } from './Badges';
import { ProblemNotice } from './ProblemNotice';
import { SuggestionList, type SuggestionGroup } from './Suggestions';
import s from './SourceLabels.module.css';

// The labels panel on a source's page (ADR-0015 §6): the topics, tags and mentions on this source and on its
// passages, the suggestions waiting for a decision, and a way to add one: choose an existing label from a <datalist>
// (by name or synonym) or make a new tag in place. A person with authority takes a label off and confirms or rejects
// a suggestion. A server component: it fetches its own data, and every control is a form, so it works without
// JavaScript. A label never changes the source.
//
// The suggestions (ADR-0021 §10) are an AI's and an agent's together: labels, new tags and mentions, and places to
// file the source, which sit under "Where it is filed" beside where it is filed now. Each is dashed and said in words,
// with Confirm and Reject; with two or more, "Confirm all N" and "Reject all N" decide every one shown.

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

/** Where the source is filed now, in a line, above the places suggested for it. */
function FiledNow({ filing }: { filing: SourceFiling | null }) {
  if (!filing) return null;
  const places = [
    ...filing.projects.filter(p => !filing.folders.some(f => f.projectId === p.id)).map(p => ({ key: p.id, text: p.name, href: filesHref({ project: p.id }) })),
    ...filing.folders.map(f => ({ key: f.id, text: pathText(f.path), href: filesHref({ project: f.projectId, folder: f.id }) })),
  ];
  return (
    <p className={s.hint} data-testid="filed-now">
      {places.length ? (
        <>
          Filed now in{' '}
          {places.map((p, i) => (
            <span key={p.key}>
              {i ? ', ' : ''}
              <a href={p.href}>{p.text}</a>
            </span>
          ))}
          .
        </>
      ) : (
        'Not in a folder yet.'
      )}
    </p>
  );
}

/** `folded`: inside a fold of the Reader's details, whose summary names it; the heading is then for assistive tech only. */
/**
 * `loaded`: what the page has already read in its own combined call (the Reader's context, owner's page budget), so
 * nothing here is fetched again; without it each part is read here.
 */
export type SourceLabelsLoaded = {
  assignments: Result<AssignmentView[]>;
  labels: Result<LabelView[]>;
  suggestions: Result<SuggestionsResponse>;
  filing: SourceFiling | null;
  /** The words of its passages. */
  words: PassageWords;
};

export async function SourceLabels({
  source, actors, folded = false, loaded,
}: { source: SourceDetail; actors?: ActorView[]; folded?: boolean; loaded?: SourceLabelsLoaded }) {
  const [assignmentsResult, labelsResult, meResult, suggestionsResult, actorsResult] = await Promise.all([
    loaded?.assignments ?? apiTry<AssignmentView[]>(`/v1/assignments${query({ sourceId: source.id, limit: 500 })}`),
    loaded?.labels ?? apiTry<LabelView[]>(labelChoicesPath()),
    meTry(),
    loaded?.suggestions ?? apiTry<SuggestionsResponse>(suggestionsApiPath({ source: source.id, limit: SOURCE_SUGGESTIONS })),
    actors ? null : apiTry<ActorView[]>('/v1/actors'),
  ]);
  const assignments = assignmentsResult.ok ? assignmentsResult.data : [];
  const labels = labelsResult.ok ? labelsResult.data : [];
  const canConfirm = meResult.ok ? meResult.data.capabilities.canConfirm : true;
  const back = `/sources/${source.id}`;

  const onSource = assignments.filter(a => a.target === 'source' && a.state === 'confirmed');
  const onPassages = assignments.filter(a => a.target === 'passage' && a.state === 'confirmed');
  const rejected = assignments.filter(a => a.state === 'rejected');
  const suggestions = suggestionsResult.ok ? suggestionsResult.data : null;
  const waiting = suggestions?.items ?? [];
  const labelSuggestions = waiting.filter(v => v.kind !== 'filing');
  const filingSuggestions = waiting.filter(v => v.kind === 'filing');
  const filing: Result<SourceFiling> | null = !filingSuggestions.length
    ? null
    : loaded?.filing
      ? { ok: true, data: loaded.filing }
      : await apiTry<SourceFiling>(`/v1/sources/${encodeURIComponent(source.id)}/filing`);
  const names = actorNames(actors ?? (actorsResult?.ok ? actorsResult.data : []));
  const groups: SuggestionGroup[] = [
    { key: 'labels', heading: filingSuggestions.length && labelSuggestions.length ? 'Labels' : undefined, items: labelSuggestions },
    ...(filingSuggestions.length
      ? [{ key: 'filing', heading: 'Where it is filed', before: <FiledNow filing={filing?.ok ? filing.data : null} />, items: filingSuggestions }]
      : []),
  ];

  // The passages, each once, in the order they appear (the current version first).
  const passages = new Map<string, AssignmentView[]>();
  for (const a of [...onPassages].sort((x, y) => (x.revisionId === y.revisionId ? (x.startChar ?? 0) - (y.startChar ?? 0) : x.revisionId === source.currentRevision.id ? -1 : 1))) {
    const key = `${a.revisionId}:${a.startChar}:${a.endChar}`;
    passages.set(key, [...(passages.get(key) ?? []), a]);
  }
  const versionOf = (revisionId: string | null) => source.revisions.find(r => r.id === revisionId)?.revisionNo;
  const newest = source.currentRevision;
  // The passages' words: as the page's own call gave them, else from the source's text read here.
  const words: PassageWords = loaded?.words
    ?? [...onPassages, ...waiting].flatMap(p =>
      p.revisionId === newest.id && p.startChar !== null && p.endChar !== null
        ? [{ revisionId: newest.id, startChar: p.startChar, endChar: p.endChar, text: excerpt(newest.contentText, p.startChar, p.endChar) }]
        : []);
  const passageText = (a: AssignmentView) => {
    const quoted = a.revisionId === newest.id && a.startChar !== null && a.endChar !== null ? wordsOf(words, a.revisionId, a.startChar, a.endChar, 160) : '';
    return quoted ? `“${quoted}”` : `A passage in version ${versionOf(a.revisionId) ?? '?'}`;
  };

  return (
    <section id="labels" className={s.panel} aria-labelledby="source-labels-title" data-testid="source-labels">
      <h2 id="source-labels-title" className={folded ? 'visually-hidden' : s.title}>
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

      {!suggestionsResult.ok ? <ProblemNotice problem={suggestionsResult.problem} title="The suggestions for this source could not be loaded." /> : null}
      {suggestions && suggestions.total ? (
        <div id="suggested" className={s.suggested} data-testid="source-suggestions">
          <h3 className={s.subTitle}>Suggested · {suggestions.total}</h3>
          <p className={s.hint}>
            {canConfirm
              ? 'Suggested by AI or by an agent. Nothing counts until you confirm it; a rejected suggestion does not come back.'
              : 'Suggested by AI or by an agent. Only a person with authority confirms or rejects a suggestion.'}
          </p>
          {suggestions.total > waiting.length ? (
            <p className={s.hint}>
              The newest {waiting.length} of {suggestions.total} are shown here.{' '}
              <a href={suggestionsHref({ source: source.id })}>All suggestions for this source</a>
            </p>
          ) : null}
          <SuggestionList
            groups={groups}
            names={names}
            canConfirm={canConfirm}
            back={back}
            hash="labels"
            label="Suggestions for this source"
            source={{ id: source.id, words }}
            testId="label-suggestions"
            itemTestId="label-suggestion"
          />
        </div>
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
            placeholder="A label's name"
          />
          <SubmitButton name="mode" value="existing">
            Add label
          </SubmitButton>
          <SubmitButton className="secondary" name="mode" value="tag">
            Create as a new tag
          </SubmitButton>
        </div>
        <datalist id="add-label-choices">
          {labels.filter(l => !l.archivedAt).map(l => (
            <option
              key={l.id}
              value={choiceValue(l, labels)}
              label={`${labelOf(labelKindTerms, l.kind)}${l.synonyms.length ? ` · also ${l.synonyms.join(', ')}` : ''}`}
            />
          ))}
        </datalist>
        <p id="add-label-hint" className={s.hint}>
          Choose a label from the list, by its name or a synonym, or make a new tag with the name you typed.
          {labels.length >= LABEL_CHOICES ? ` The list offers the ${LABEL_CHOICES} most used; type any other label's name to add it.` : ''} All labels are in{' '}
          <a href="/labels">Topics and tags</a>.
        </p>
      </ActionForm>
    </section>
  );
}
