import type { ReactNode } from 'react';
import type { SuggestionView } from '@poii/contracts';
import { decideSuggestionsAction } from '@/app/suggestions/actions';
import { filesHref } from '@/lib/files';
import { midSentence } from '@/lib/format';
import { excerpt, passageHref, plural, wordsOf, type PassageWords } from '@/lib/labelling';
import { codeTitle, labelKindTerms, labelOf, mentionTypeTerms, suggestionKindTerms } from '@/lib/labels';
import {
  confirmWords, decidedWords, decisionRef, estimateWords, modelWords, newLabelWords, plainWhat, suggestedByWords, suggestionsHref,
  type NewLabelGroup, type RunName,
} from '@/lib/suggestions';
import { ActionForm, SubmitButton } from './ActionForm';
import s from './Suggestions.module.css';

// Organising suggestions on screen (ADR-0021 §10): labels, new labels and filings that an AI or an agent suggested.
// Each is dashed and says in words what it is, never by the dash or a colour alone: "Suggested by AI", the model, the
// AI's own estimate, and "Why:" with the quote it rests on, which opens the reading view at that passage. Who
// suggested it, who asked for it and who decided it are separate facts on separate lines.
//
// A person with authority decides in one form per list, so it works without JavaScript: each suggestion has its own
// Confirm (or "Create tag and confirm", "File it here") and Reject; with two or more, "Confirm all N" and "Reject all
// N" decide every one shown, and where `select` is set, ticked ones too. The form carries the ids it shows, so a
// decision never covers a suggestion that arrived after the page was drawn. A server component; no script of its own.

export type SuggestionGroup = {
  key: string;
  /** A heading inside the list, for a group of several kinds ("Where it is filed"). */
  heading?: string;
  /** What comes before the group's suggestions under its heading (where the source is filed now). */
  before?: ReactNode;
  items: SuggestionView[];
};

type Props = {
  groups: SuggestionGroup[];
  /** Display names of people, tokens and AI assistants by actor id (GET /v1/actors). */
  names: ReadonlyMap<string, string>;
  canConfirm: boolean;
  /** The page to return to after a decision (lib/suggestions.ts suggestionsReturn) and its #part. */
  back: string;
  hash: string;
  /** The form's name for assistive technology ("Suggestions for this source"). */
  label: string;
  /** One source's own lists: "On this source", and its passages quoted when their words came with them (`passageWords`). */
  source?: { id: string; words?: PassageWords };
  /** Titles of records an agent's label suggestion is on. */
  recordTitles?: ReadonlyMap<string, string>;
  /**
   * The organising runs the page knows, by preview id (lib/suggestions.ts runsByPreview): a suggestion names its run,
   * linking to every suggestion of that run.
   */
  runs?: ReadonlyMap<string, RunName>;
  /** Checkboxes and "Confirm selected", "Reject selected" (with two or more waiting). */
  select?: boolean;
  /** The words of the buttons that decide every one shown, for N of them. */
  allWords?: (n: number) => { confirm: string; reject: string };
  /** A narrow column (the reading view's topic pane). */
  compact?: boolean;
  /** "Confirm all N" and "Reject all N" (with two or more waiting); off where the page has its own (the review bar). */
  bulk?: boolean;
  /** "Confirm all N" is the page's one main action, the accent button (All suggestions, ADR-0023 §6); quiet elsewhere. */
  confirmAllIsMain?: boolean;
  testId?: string;
  itemTestId?: string;
};

const defaultAllWords = (n: number) => ({ confirm: `Confirm all ${n}`, reject: `Reject all ${n}` });

/** What it suggests: "Tag: Billing", "New tag: Kubernetes (not created yet; confirming creates it)", "Filing: Platform › Infra". */
function What({ v }: { v: SuggestionView }) {
  if (v.kind === 'filing') {
    const f = v.filing;
    return (
      <p className={s.what}>
        <span className={s.kindWord} data-code="filing" title={codeTitle(suggestionKindTerms, 'filing')}>
          {labelOf(suggestionKindTerms, 'filing')}:
        </span>{' '}
        {f ? (
          <a className={s.name} href={filesHref(f.folderId ? { project: f.projectId, folder: f.folderId } : { project: f.projectId })}>
            {f.path.join(' › ')}
          </a>
        ) : (
          <span className={s.name}>a project or folder that is gone</span>
        )}
      </p>
    );
  }
  if (v.kind === 'new_label') {
    const n = v.newLabel;
    return (
      <p className={s.what}>
        <span className={s.kindWord} data-code="new_label" title={codeTitle(suggestionKindTerms, 'new_label')}>
          {n ? newLabelWords(n) : labelOf(suggestionKindTerms, 'new_label')}:
        </span>{' '}
        <strong className={s.name}>{n?.name}</strong>{' '}
        {v.state === 'suggested' ? (
          <span className={s.note} data-testid="suggestion-not-created">(not created yet; confirming creates it)</span>
        ) : v.label ? (
          <span className={s.note}>
            (created: <a href={`/labels/${v.label.id}`}>{v.label.name}</a>)
          </span>
        ) : null}
      </p>
    );
  }
  return (
    <p className={s.what}>
      {v.label ? (
        <>
          <span className={s.kindWord} data-code={v.label.kind} title={codeTitle(labelKindTerms, v.label.kind)}>
            {labelOf(labelKindTerms, v.label.kind)}:
          </span>{' '}
          <a className={s.name} href={`/labels/${v.label.id}`}>
            {v.label.name}
          </a>
        </>
      ) : (
        <span className={s.name}>A label that is gone</span>
      )}
    </p>
  );
}

/** What it is on: this source, a passage (with "Go to passage"), another source, or a record. */
function Where({ v, source, recordTitles }: { v: SuggestionView; source?: Props['source']; recordTitles?: Props['recordTitles'] }) {
  if (v.target === 'record') {
    return (
      <p className={s.where}>
        On a record:{' '}
        <a href={`/records/${v.recordId}`}>{(v.recordId && recordTitles?.get(v.recordId)) || 'the record'}</a>
      </p>
    );
  }
  const here = !!source && v.source?.id === source.id;
  if (v.kind === 'filing' && here) return null; // the whole source, which the page is about
  const title = v.source ? <a href={`/sources/${v.source.id}/read`}>{v.source.title || 'A source'}</a> : 'a source that is gone';
  const passage = v.target === 'passage' && v.source && v.revisionId && v.startChar !== null && v.endChar !== null;
  if (!passage) return <p className={s.where}>{here ? 'On this source' : <>{v.kind === 'filing' ? 'For' : 'On'} {title}</>}</p>;
  const words = here && source.words ? wordsOf(source.words, v.revisionId!, v.startChar!, v.endChar!) : '';
  return (
    <p className={s.where}>
      {here ? `On the passage${words ? ` “${words}”` : ''}` : <>On a passage of {title}</>}{' '}
      <a className={s.go} href={passageHref(v.source!.id, v.revisionId!, v.startChar!, v.endChar!)} data-testid="suggestion-go">
        Go to passage
      </a>
    </p>
  );
}

function Row({ v, props, picking }: { v: SuggestionView; props: Props; picking: boolean }) {
  const { names, canConfirm, source, recordTitles, runs, itemTestId = 'suggestion' } = props;
  const waiting = v.state === 'suggested';
  const ref = decisionRef(v);
  const what = plainWhat(v);
  const model = modelWords(v);
  const asked = v.requestedByActorId ? names.get(v.requestedByActorId) : undefined;
  const decided = decidedWords(v, v.decidedByActorId ? names.get(v.decidedByActorId) : undefined);
  const evidence = v.evidence && v.source ? v.evidence : null;
  const run = v.ai?.previewId ? runs?.get(v.ai.previewId) : undefined;
  return (
    <li className={s.item} data-testid={itemTestId} data-kind={v.kind} data-state={v.state} data-made-by={v.madeBy} data-ref={ref}>
      {picking && waiting ? (
        <label className={s.pick}>
          <input type="checkbox" name="pick" value={ref} />
          <span className="visually-hidden">Select: {what}</span>
        </label>
      ) : null}
      <div className={s.body}>
        <What v={v} />
        <Where v={v} source={source} recordTitles={recordTitles} />
        <p className={s.who} data-testid="suggestion-by">
          <span className={s.by} data-code={v.madeBy}>
            {suggestedByWords(v)}
          </span>
          {model ? <span data-testid="suggestion-model"> · {model}</span> : null}
          {!v.ai && v.madeBy === 'agent' ? <span> · {names.get(v.madeByActorId) ?? 'a token'}</span> : null}
          {v.confidence !== null ? <span data-testid="suggestion-estimate"> · {estimateWords(v.confidence)}</span> : null}
          {asked ? <span data-testid="suggestion-asked"> · asked for by {asked}</span> : null}
        </p>
        {run ? (
          <p className={s.run} data-testid="suggestion-run" data-run={run.id}>
            From the <a href={suggestionsHref({ run: run.id })}>{midSentence(run.label)}</a>
          </p>
        ) : null}
        {evidence ? (
          <p className={s.why} data-testid="suggestion-why">
            <span className={s.whyWord}>Why:</span>{' '}
            <a className={s.quote} href={passageHref(v.source!.id, evidence.revisionId, evidence.startChar, evidence.endChar)}>
              {evidence.quote ? <mark>“{excerpt(evidence.quote, 0, evidence.quote.length, 200)}”</mark> : 'the passage it read'}
            </a>
          </p>
        ) : null}
        {decided ? (
          <p className={s.decided} data-state={v.state} data-testid="suggestion-decided">
            {decided}
          </p>
        ) : null}
        {waiting && v.kind === 'filing' && v.filing?.neverSend ? (
          <p className={s.warn} data-testid="suggestion-never-send">
            Filing here marks this source never send to AI.
          </p>
        ) : null}
        {waiting && canConfirm ? (
          <div className={s.decide}>
            <SubmitButton className="secondary" name="do" value={`confirmed|${ref}`}>
              {confirmWords(v)}
              <span className="visually-hidden">: {what}</span>
            </SubmitButton>
            <SubmitButton className="secondary" name="do" value={`rejected|${ref}`}>
              Reject<span className="visually-hidden">: {what}</span>
            </SubmitButton>
          </div>
        ) : null}
      </div>
    </li>
  );
}

/**
 * The suggestions of one list, in groups, inside one form when the person may decide. Decided ones (on /suggestions
 * when asked for) show who decided them and when, and have no buttons.
 */
export function SuggestionList(props: Props) {
  const { groups, canConfirm, back, hash, label, select = false, allWords = defaultAllWords, compact = false, bulk = true, confirmAllIsMain = false, testId } = props;
  const all = groups.flatMap(g => g.items);
  const waiting = all.filter(v => v.state === 'suggested');
  const several = bulk && waiting.length >= 2;
  const picking = select && several && canConfirm;
  const list = (
    <>
      {groups.map(g => (
        <div key={g.key} className={s.group} data-group={g.key}>
          {g.heading ? <h4 className={s.groupTitle}>{g.heading}</h4> : null}
          {g.before}
          {g.items.length ? (
            <ul className={s.list}>
              {g.items.map(v => (
                <Row key={`${v.kind}:${v.id}`} v={v} props={props} picking={picking} />
              ))}
            </ul>
          ) : null}
        </div>
      ))}
    </>
  );
  if (!canConfirm || !waiting.length) {
    return (
      <div className={s.suggestions} data-compact={compact ? '' : undefined} data-testid={testId}>
        {list}
      </div>
    );
  }
  const words = allWords(waiting.length);
  return (
    <div className={s.suggestions} data-compact={compact ? '' : undefined} data-testid={testId}>
      <ActionForm action={decideSuggestionsAction} aria-label={label} testId="suggestions-form">
        {/*
          The first submit button is the one pressing Enter in a field would use. This one is disabled, so pressing
          Enter on a checkbox decides nothing; every decision is a button pressed on purpose.
        */}
        <button type="submit" className={s.noEnter} disabled hidden aria-hidden="true" tabIndex={-1} />
        <input type="hidden" name="back" value={back} />
        <input type="hidden" name="hash" value={hash} />
        {waiting.map(v => (
          <input key={`${v.kind}:${v.id}`} type="hidden" name="shown" value={decisionRef(v)} />
        ))}
        {several ? (
          <div className={s.bulk} data-testid="suggestions-bulk">
            {picking ? (
              <>
                <SubmitButton className="secondary" name="do" value="confirmed|selected">
                  Confirm selected
                </SubmitButton>
                <SubmitButton className="secondary" name="do" value="rejected|selected">
                  Reject selected
                </SubmitButton>
              </>
            ) : null}
            <SubmitButton className={confirmAllIsMain ? undefined : 'secondary'} name="do" value="confirmed|shown">
              {words.confirm}
            </SubmitButton>
            <SubmitButton className="secondary" name="do" value="rejected|shown">
              {words.reject}
            </SubmitButton>
          </div>
        ) : null}
        {list}
      </ActionForm>
    </div>
  );
}

/** "Kubernetes (tag)", "Ada Lovelace (mention: person)". */
function groupName(g: NewLabelGroup): string {
  const kind = labelOf(labelKindTerms, g.kind).toLowerCase();
  return g.mentionType ? `${g.name} (${kind}: ${labelOf(mentionTypeTerms, g.mentionType).toLowerCase()})` : `${g.name} (${kind})`;
}

/**
 * New labels the AI suggested, grouped by name as confirming would make them (`/labels`, ADR-0021 §10): "Kubernetes
 * (tag), suggested on 5 sources", with "Create and confirm all 5" and "Reject all 5". Each group is its own form that
 * names the suggestions it shows; confirming the first creates the label, the rest use it.
 */
export function NewLabelGroups({ groups, canConfirm, back, hash }: { groups: NewLabelGroup[]; canConfirm: boolean; back: string; hash: string }) {
  return (
    <ul className={s.list} data-testid="new-label-groups">
      {groups.map(g => {
        const name = groupName(g);
        const n = g.items.length;
        return (
          <li key={g.key} className={s.item} data-testid="new-label-group" data-kind="new_label" data-state="suggested" data-made-by="ai">
            <div className={s.body}>
              <p className={s.what}>
                <strong className={s.name}>{name}</strong>{' '}
                <span className={s.note}>(not created yet; confirming creates it)</span>
              </p>
              <p className={s.who}>
                <span className={s.by} data-code="ai">
                  Suggested by AI
                </span>{' '}
                on {plural(g.sources, 'source', 'sources')}
                {n !== g.sources ? `, ${plural(n, 'time', 'times')} in all` : ''}
              </p>
              {canConfirm ? (
                <ActionForm action={decideSuggestionsAction} aria-label={`Suggestions of ${name}`} className={s.decide} testId="new-label-decide">
                  <input type="hidden" name="back" value={back} />
                  <input type="hidden" name="hash" value={hash} />
                  {g.items.map(v => (
                    <input key={v.id} type="hidden" name="shown" value={decisionRef(v)} />
                  ))}
                  <SubmitButton className="secondary" name="do" value="confirmed|shown">
                    {n === 1 ? 'Create and confirm' : `Create and confirm all ${n}`}
                    <span className="visually-hidden">: {name}</span>
                  </SubmitButton>
                  <SubmitButton className="secondary" name="do" value="rejected|shown">
                    {n === 1 ? 'Reject' : `Reject all ${n}`}
                    <span className="visually-hidden">: {name}</span>
                  </SubmitButton>
                </ActionForm>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
