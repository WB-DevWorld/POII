import type { Metadata } from 'next';
import { type SearchParams } from '@/lib/notices';
import { StartScreen } from './StartScreen';

// Start, always (ADR-0015 §3). The menu's "Start" leads here, so Start stays one step away when POII opens on Files
// and folders.
export const metadata: Metadata = { title: 'Start' };

export default function StartPage({ searchParams }: { searchParams: SearchParams }) {
  return <StartScreen searchParams={searchParams} />;
}
