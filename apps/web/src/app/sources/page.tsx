import { redirect } from 'next/navigation';
import { sourcesListHref } from '@/lib/files';
import { type SearchParams } from '@/lib/notices';

// The flat list of sources folded into Files and folders (ADR-0023 §5). Every function it had is there now: archived
// sources apart (Show: Active, Archived or All sources), "Add a source", and choosing a source for one more passage
// of a record (`?addTo=`), with the same pages of 50, newest first. Every old link to /sources leads to /files, with
// its query (`archived` in the words of /files, lib/files.ts sourcesListHref); the part after `#` never reaches the
// server, and the browser carries it over to the new address itself. The redirect is temporary (307) until the owner
// has seen the New look on staging: a browser keeps a permanent one (308) for good, so a fold taken back would stay
// redirected on people's devices.
export default async function SourcesPage({ searchParams }: { searchParams: SearchParams }) {
  redirect(sourcesListHref(await searchParams));
}
