import { redirect } from 'next/navigation';
import { sourceFold } from '@/lib/folds';
import type { SearchParams } from '@/lib/notices';

// The details page of a source folded into the one Reader (ADR-0023 §5): every function it had is in the Reader's panel
// (components/ReaderDetails.tsx; test/reader-fold.spec.ts lists each one and where it went). Every old link leads there
// with its query: a passage (`?start=&end=#span`), a version, a record to add a passage to (`?addTo=`), a notice. The part
// after `#` (`#labels`, `#links`) never reaches the server; the browser carries it over to the new address itself.
// The redirect is temporary (307), as the other folds' are, until the owner has looked at the New look on staging.
export default async function FoldedSourcePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  redirect(sourceFold(id, await searchParams));
}
