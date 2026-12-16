import { redirect } from 'next/navigation';
import { decisionsFold } from '@/lib/folds';
import { type SearchParams } from '@/lib/notices';

// Current decisions folded into a filter of Records (ADR-0023 §5): "Decided now" with the kind Decision. Every part
// of the old page stays on each row there (components/CurrentFacts.tsx). An old link lands on it with its query.
export default async function DecisionsPage({ searchParams }: { searchParams: SearchParams }) {
  redirect(decisionsFold(await searchParams));
}
