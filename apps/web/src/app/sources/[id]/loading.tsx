import { ItemSkeleton } from '@/components/Loading';

export default function SourceLoading() {
  return <ItemSkeleton back={{ href: '/sources', label: 'Sources' }} what="the source" />;
}
