import type { Metadata } from 'next';
import { type SearchParams } from '@/lib/notices';
import { HomeScreen } from './HomeScreen';

// Home, always (ADR-0023 §4). The menu's "Home" leads here, so Home stays one step away when POII opens on Files and
// folders or on Ask POII. The page never redirects away.
export const metadata: Metadata = { title: 'Home' };

export default function HomePage({ searchParams }: { searchParams: SearchParams }) {
  return <HomeScreen searchParams={searchParams} />;
}
