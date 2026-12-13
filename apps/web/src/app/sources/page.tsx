import { redirect } from 'next/navigation';
import { sourcesFold } from '@/lib/folds';
import { type SearchParams } from '@/lib/notices';

// The flat list of sources folded into All files and folders (ADR-0023 §5). Every function it had stays there: active,
// archived or all sources, "Add a source", and choosing a source for a record (`?addTo=`). An old link lands on it
// with its query.
export default async function SourcesPage({ searchParams }: { searchParams: SearchParams }) {
  redirect(sourcesFold(await searchParams));
}
