import { ListSkeleton } from '@/components/Loading';

export default function DecisionsLoading() {
  return <ListSkeleton title="Current decisions" what="current decisions" rows={4} />;
}
