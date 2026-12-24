import type { ImportReviewView, OrganisePending, SuggestionView } from '@poii/contracts';
import { reviewedAction } from '@/app/imports/library/actions';
import { decideSuggestionsAction } from '@/app/suggestions/actions';
import { apiTry } from '@/lib/api';
import { plural } from '@/lib/labelling';
import { readerFoldHref } from '@/lib/folds';
import { pendingApiPath } from '@/lib/organise-pending';
import { decisionRef } from '@/lib/suggestions';
import { ActionForm, SubmitButton } from './ActionForm';
import { OrganiseLink } from './OrganiseLink';
import { SuggestionList } from './Suggestions';
import s from './ReviewBar.module.css';

/** How many suggestions the bar lists; the rest are on the source's page (the button still names every one loaded). */
const LISTED = 10;

/** The organising suggestions waiting on this conversation, as the reading view loaded them. */
type Waiting = {
  items: SuggestionView[];
  total: number;
  names: ReadonlyMap<string, string>;
  canConfirm: boolean;
  /** The reading view's own address, to come back to after a decision. */
  back: string;
  source: { id: string; revisionId: string; text: string };
};

// ADR-0015 §4, the review queue in the reading view (`?review=<batch id>`): where you are in the batch, and
// "Done with this one" moves on to the next imported conversation. Marks are made and confirmed in the page below.
// ADR-0021 §10: the conversation's organising suggestions, dashed, in a disclosure that opens without JavaScript,
// and "Confirm all N for this conversation" beside "Done with this one": it confirms the ones loaded when the page was
// drawn (their ids are in the form), nothing that arrived later. The bar lists the first few, so the page stays light.
// With `organise` (someone who may propose, AI on, the source not never-send), "Suggest labels and folders" for this item
// (ADR-0021 §10): a link to the organising page asking every time, which sends nothing until a person presses Send there.
// Before it, the review queue's count (ADR-0021 §2): how many sources this batch brought in have passages not organised
// yet (GET /v1/ai/organise/pending, the batch as a run reads it). The API counts a list, not one source, so the count is
// the batch's; none when it cannot be read.
export async function ReviewBar({ batchId, sourceId, suggestions, organise = false }: {
  batchId: string;
  sourceId: string;
  suggestions?: Waiting;
  organise?: boolean;
}) {
  const [review, pending] = await Promise.all([
    apiTry<ImportReviewView>(`/v1/import-batches/${batchId}/review`),
    organise ? apiTry<OrganisePending>(pendingApiPath({ kind: 'import_batch', id: batchId })) : null,
  ]);
  if (!review.ok) return null;
  const { total, reviewed, next } = review.data;
  const current = next && next.sourceId === sourceId ? next : null;
  const waiting = suggestions?.items ?? [];
  return (
    <div id="review-bar" className={s.bar} role="region" aria-label="Review queue" data-testid="review-bar">
      <p className={s.where}>
        Reviewing what you imported: {reviewed} of {total} done.{' '}
        {current ? 'Read it, mark or confirm what was decided, then move on.' : 'This one is already reviewed.'}
      </p>
      <div className={s.actions}>
        {waiting.length && suggestions?.canConfirm ? (
          <ActionForm action={decideSuggestionsAction} aria-label="Confirm the suggestions for this conversation" testId="review-confirm-all">
            <input type="hidden" name="back" value={suggestions.back} />
            <input type="hidden" name="hash" value="review-bar" />
            {waiting.map(v => (
              <input key={`${v.kind}:${v.id}`} type="hidden" name="shown" value={decisionRef(v)} />
            ))}
            <SubmitButton className="secondary" name="do" value="confirmed|shown">
              {suggestions.total > waiting.length
                ? `Confirm the newest ${waiting.length} for this conversation`
                : waiting.length === 1
                  ? 'Confirm the 1 suggestion for this conversation'
                  : `Confirm all ${waiting.length} for this conversation`}
            </SubmitButton>
          </ActionForm>
        ) : null}
        {current ? (
          <ActionForm action={reviewedAction} aria-label="Done with this one">
            <input type="hidden" name="batchId" value={batchId} />
            <input type="hidden" name="itemId" value={current.id} />
            <SubmitButton>{reviewed + 1 < total ? 'Done with this one, next conversation' : 'Done reviewing'}</SubmitButton>
          </ActionForm>
        ) : (
          <a className="button" href={`/imports/library/${batchId}/review`}>
            Next in the queue
          </a>
        )}
        <a href={`/imports/library/${batchId}`}>Back to the batch</a>
      </div>
      {organise ? (
        <OrganiseLink
          to={{ source: sourceId, askEveryTime: true }}
          across
          pending={pending?.ok ? { counts: pending.data, place: { kind: 'import_batch' } } : null}
          testId="review-organise"
        >
          Suggest labels and folders
        </OrganiseLink>
      ) : null}
      {suggestions && waiting.length ? (
        <details className={s.suggested} data-testid="review-suggestions">
          <summary>
            {plural(suggestions.total, 'suggestion', 'suggestions')} for labels and folders on this conversation
          </summary>
          <SuggestionList
            groups={[{ key: 'review', items: waiting.slice(0, LISTED) }]}
            names={suggestions.names}
            canConfirm={suggestions.canConfirm}
            back={suggestions.back}
            hash="review-bar"
            label="Suggestions for this conversation"
            source={suggestions.source}
            bulk={false}
            compact
          />
          {suggestions.total > LISTED ? (
            <p className={s.more}>
              <a href={readerFoldHref(sourceId, 'labels', {}, 'suggested')}>All {suggestions.total} on the source’s page</a>
            </p>
          ) : null}
        </details>
      ) : null}
    </div>
  );
}
