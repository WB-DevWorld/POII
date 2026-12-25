import type { ReactNode } from 'react';
import type { ChangeView } from '@poii/contracts';
import { actorName, formatDayTime } from '@/lib/format';
import { changeKindTerms, codeTitle, labelOf } from '@/lib/labels';
import type { Replacement } from '@/lib/picture';
import { changeWords, personNote, type RowProject } from '@/lib/rows';
import { ReplacedBy } from './ReplacedBy';
import s from './ChangeRow.module.css';

// One change in a list of what changed, by the rules of ADR-0023 §6: what changed, in words, first (“Title” was
// confirmed; or the sketch's “X” was replaced by “Y”); then the note left with it; then who and when, and the project
// when the list knows it; the kind of change last, as a tag with its code in `data-code` (ADR-0014 §1). Never a version
// number in the row.
//
// `GET /v1/changes` gives each change's record as a `RecordSummary`, which names no project and quotes nothing, so a
// list built from it passes no `project`. Start and the reading view have their own copies of this row today; this is
// the one for them to adopt.

export type ChangeRowProps = {
  change: ChangeView;
  /** Set when the change confirmed a decision that replaced others (lib/picture.ts `replacementIn`). */
  replacement?: Replacement | null;
  /** Where the changed record belongs (lib/rows.ts `rowProject`); leave out when the list's API does not say. */
  project?: RowProject | null;
  /** `li` in a list (the default), `div` elsewhere. */
  as?: 'li' | 'div';
  testId?: string;
  children?: ReactNode;
};

export function ChangeRow({ change: c, replacement, project, as: Row = 'li', testId = 'change-row', children }: ChangeRowProps) {
  // Only a note a person wrote: POII's own notes (an AI extraction's preview id and model) stay in the history.
  const note = personNote(c.note);
  return (
    <Row className={s.row} data-testid={testId} data-record-id={c.record.id}>
      <span className={s.what} data-testid="change-row-what">
        {replacement ? (
          <ReplacedBy replacement={replacement} />
        ) : (
          <>
            <a href={`/records/${c.record.id}`}>{c.record.title}</a> {changeWords(c.changeKind)}
          </>
        )}
      </span>
      {note ? (
        <span className={s.note} data-testid="change-row-note">
          “{note}”
        </span>
      ) : null}
      <span className={s.where} data-testid="change-row-where">
        <span>
          By {actorName(c.changedByDisplayName)}
          {project ? (
            <>
              {' · '}
              <a href={project.href}>{project.name}</a>
            </>
          ) : null}
          {' · '}
          <time dateTime={c.changedAt}>{formatDayTime(c.changedAt)}</time>
        </span>
        <span className="tag" data-code={c.changeKind} data-testid="change-kind" title={codeTitle(changeKindTerms, c.changeKind)}>
          {labelOf(changeKindTerms, c.changeKind)}
        </span>
      </span>
      {children}
    </Row>
  );
}
