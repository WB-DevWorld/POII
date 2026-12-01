import { ListSkeleton } from '@/components/Loading';

// While the sources load: the heading and "Add a source" stay exactly where the page puts them.
export default function SourcesLoading() {
  return <ListSkeleton title="Sources" what="sources" action={<a className="button" href="/sources/new">Add a source</a>} />;
}
