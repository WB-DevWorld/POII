import type { ReactNode } from 'react';
import type { RecordSummary } from '@poii/contracts';
import { actorName, formatDay } from '@/lib/format';
import { statedRoleTerms, statementModeTerms } from '@/lib/labels';
import { endTag } from '@/lib/record-end';
import { READ_WHERE_SAID, type RowProject, type RowQuote } from '@/lib/rows';
import { AiBadge, CodeTag, KindBadge, ReviewBadge, StatusBadge } from './Badges';
import s from './RecordRow.module.css';

// One record in a list, by the rules of ADR-0023 §6: its sentence first; then the quote it came from and the way back
// to where it was said; then who said it, the project and the date; then its kind and state as plain-word tags, each
// with its code in `data-code` (ADR-0014 §1). Never an id, a version number or a code in the row: those are on the
// record's page under "Technical details".
//
// `quote` and `project` are shown when the list's API gives them and left out when it does not. A list built from
// `RecordSummary` alone (/v1/questions/open, /v1/sources/:id/records, a change's `record`) carries neither, so its
// rows show the sentence, who said it and the date; a list built from `RecordListItem` (GET /v1/records, with
// `primaryEvidence` and `filedIn`), `CurrentDecision` or `RecordDetail` passes `rowQuote(...)` and `rowProject(...)`
// (lib/rows.ts).

/**
 * The tags a row can show after its words, in this order. A list shows its kind, review state and stage (the New
 * look's three); who said it is in the line "Said by …", and the role and the mode are on the record's page.
 */
export type RecordRowTag = 'kind' | 'review' | 'stage' | 'role' | 'mode';
const LIST_TAGS: readonly RecordRowTag[] = ['kind', 'review', 'stage'];

export type RecordRowProps = {
  record: RecordSummary;
  /** The passage it came from (lib/rows.ts `rowQuote`); leave out when the list's API does not carry it. */
  quote?: RowQuote | null;
  /** Where the source it quotes is filed (lib/rows.ts `rowProject`); leave out when the list's API does not say. */
  project?: RowProject | null;
  /** The date the row gives, with the words before it: "Confirmed by Mara on". Default: "Saved on" and the day it was saved. */
  when?: { words: string; at: string | null };
  /** Which tags follow the words. Default: kind, review and stage. A list of one kind leaves "kind" out, and so on. */
  tags?: readonly RecordRowTag[];
  /** More tags after those, for example what a list knows about replacements. */
  moreTags?: ReactNode;
  /** `li` in a list (the default), `div` where the row sits inside another item. */
  as?: 'li' | 'div';
  /**
   * `row` (the default): a line in a list, as on the current picture and a label's page. `card`: the Records page's
   * look (ADR-0023 §6, the New look's record card), each record a card with its sentence as a serif heading. Put
   * cards in a `RecordList` with `variant="cards"`.
   */
  variant?: 'row' | 'card';
  testId?: string;
  /** Notes and actions under the row: what it replaced, Confirm and Reject. */
  children?: ReactNode;
};

export function RecordRow({ record, quote, project, when, tags = LIST_TAGS, moreTags, as: Row = 'li', variant = 'row', testId = 'record-row', children }: RecordRowProps) {
  const date = when ?? { words: 'Saved on', at: record.recordedAt };
  // "Not recorded" is said as such, never left empty (ADR-0014 §2); the role, when the list shows it, is a tag after.
  const saidBy = record.statedByDisplayName ? `Said by ${actorName(record.statedByDisplayName)}` : 'Who said it was not recorded';
  const show = (tag: RecordRowTag) => tags.includes(tag);
  const ends = endTag(record);
  const title = (
    <a href={`/records/${record.id}`} className={s.title} data-testid="record-row-title">
      {record.title}
    </a>
  );
  return (
    <Row className={variant === 'card' ? `${s.row} ${s.card}` : s.row} data-testid={testId} data-record-id={record.id}>
      {variant === 'card' ? <h2 className={s.sentence}>{title}</h2> : title}
      {quote ? (
        <div className={s.said}>
          {/* The words it came from, under the yellow marker: the marker is only for quoted words (ADR-0023 §3). */}
          {quote.text ? (
            <p className={s.words}>
              <span className={s.lead}>From the words: </span>
              <mark data-testid="record-row-quote">{quote.text}</mark>
            </p>
          ) : null}
          <p className={s.from}>
            {quote.sourceTitle ? `In “${quote.sourceTitle}” · ` : ''}
            {quote.href ? (
              <a href={quote.href} data-testid="record-row-read" aria-label={`${READ_WHERE_SAID}: ${record.title}`}>
                {READ_WHERE_SAID}
              </a>
            ) : (
              'Where it was said is no longer available.'
            )}
          </p>
        </div>
      ) : null}
      <p className={s.where} data-testid="record-row-where">
        <span data-testid="stated-by">{saidBy}</span>
        {project ? (
          <>
            {' · '}
            <a href={project.href} data-testid="record-row-project">
              {project.name}
            </a>
          </>
        ) : null}
        {' · '}
        {date.words}{' '}
        {date.at ? <time dateTime={date.at}>{formatDay(date.at)}</time> : 'a day that is not known'}
      </p>
      <p className={`row tags ${s.tags}`} data-testid="record-row-tags">
        {show('kind') ? <KindBadge kind={record.kind} /> : null}
        {show('review') ? <ReviewBadge state={record.reviewState} /> : null}
        {show('stage') ? <StatusBadge status={record.lifecycleStatus} /> : null}
        {ends ? <span className="tag warn" data-code="ends" data-testid="record-row-ends">{ends}</span> : null}
        {moreTags}
        {!record.aiAllowed ? <AiBadge allowed={false} /> : null}
        {show('role') ? (
          <CodeTag terms={statedRoleTerms} code={record.statedRole} tone={record.statedRole === 'assistant' ? 'warn' : undefined} testId="stated-role" />
        ) : null}
        {show('mode') ? <CodeTag terms={statementModeTerms} code={record.statementMode} testId="statement-mode" /> : null}
      </p>
      {children}
    </Row>
  );
}

/** What a list knows about replacements from a summary alone, as tags with their codes. */
export function ReplacementTags({ record }: { record: Pick<RecordSummary, 'supersededByReviewState' | 'supersedesRecordId'> }) {
  return (
    <>
      {record.supersededByReviewState === 'confirmed' ? (
        <span className="tag open" data-code="superseded" title="A confirmed record replaced this one (supersededByRecordId)">
          replaced
        </span>
      ) : null}
      {record.supersededByReviewState === 'candidate' ? (
        <span className="tag" data-code="replacement_pending" title="A replacement is awaiting review; this record stays current until it is confirmed">
          replacement awaiting review
        </span>
      ) : null}
      {record.supersedesRecordId ? (
        <span className="tag" data-code="supersedes" title="This record replaces an earlier one (supersedesRecordId)">
          replaces an earlier record
        </span>
      ) : null}
    </>
  );
}

/** A list of record rows, with a line between them; or, with `variant="cards"`, of record cards with room between them. */
export function RecordList({ children, testId, label, variant = 'rows' }: { children: ReactNode; testId?: string; label?: string; variant?: 'rows' | 'cards' }) {
  return (
    <ul className={variant === 'cards' ? s.cards : s.list} data-testid={testId} aria-label={label}>
      {children}
    </ul>
  );
}
