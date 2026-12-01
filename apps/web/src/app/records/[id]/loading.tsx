import { ItemSkeleton } from '@/components/Loading';

export default function RecordLoading() {
  return <ItemSkeleton back={{ href: '/records', label: 'Records' }} what="the record" />;
}
