import type { ImportReviewView } from '@poii/contracts';
import { reviewedAction } from '@/app/imports/library/actions';
import { apiTry } from '@/lib/api';
import { ActionForm, SubmitButton } from './ActionForm';
import s from './ReviewBar.module.css';

// ADR-0015 §4, the review queue in the reading view (`?review=<batch id>`): where you are in the batch, and
// "Done with this one" moves on to the next imported conversation. Marks are made and confirmed in the page below.
export async function ReviewBar({ batchId, sourceId }: { batchId: string; sourceId: string }) {
  const review = await apiTry<ImportReviewView>(`/v1/import-batches/${batchId}/review`);
  if (!review.ok) return null;
  const { total, reviewed, next } = review.data;
  const current = next && next.sourceId === sourceId ? next : null;
  return (
    <div className={s.bar} role="region" aria-label="Review queue" data-testid="review-bar">
      <p className={s.where}>
        Reviewing what you imported: {reviewed} of {total} done.{' '}
        {current ? 'Read it, mark or confirm what was decided, then move on.' : 'This one is already reviewed.'}
      </p>
      <div className={s.actions}>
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
    </div>
  );
}
