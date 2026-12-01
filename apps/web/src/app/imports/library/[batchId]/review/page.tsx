import { redirect } from 'next/navigation';
import type { ImportReviewView } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry } from '@/lib/api';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Params = Promise<{ batchId: string }>;

// ADR-0015 §4, the review queue: opens the next imported item in the reading view, where its marks can be made and
// confirmed; the review bar there moves on to the one after.
export default async function ReviewPage({ params }: { params: Params }) {
  const { batchId } = await params;
  if (!ID.test(batchId)) return <p className="notice warn">This batch does not exist.</p>;
  const review = await apiTry<ImportReviewView>(`/v1/import-batches/${batchId}/review`);
  if (!review.ok) return <ProblemNotice problem={review.problem} title="The review queue could not be loaded." />;
  if (review.data.next?.sourceId) redirect(`/sources/${review.data.next.sourceId}/read?review=${batchId}`);
  redirect(`/imports/library/${batchId}?reviewed=all`);
}
