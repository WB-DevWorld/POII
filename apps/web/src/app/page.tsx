import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import type { PersonSettings } from '@poii/contracts';
import { apiTry } from '@/lib/api';
import { openingRedirect } from '@/lib/navigation';
import { type SearchParams } from '@/lib/notices';
import { StartScreen } from './start/StartScreen';

// The opening screen (ADR-0015 §1 and §5): where "/" leads is each person's own setting, chosen on the Account page.
// Start (the default) is shown here directly; Files and folders is a redirect to /files. Ask POII is not built yet,
// so it opens on Start until it is. When the setting cannot be read, POII opens on Start: never a dead end.
// Start itself always stays at /start, which is where the menu's "Start" leads.

// Shown here, Start is titled as at /start (WCAG 2.4.2), not with the bare name of the app. In full: the layout's
// '%s · POII' applies to the pages below it, not to this one, which sits beside it.
export const metadata: Metadata = { title: { absolute: 'Start · POII' } };

export default async function OpeningPage({ searchParams }: { searchParams: SearchParams }) {
  const settings = await apiTry<PersonSettings>('/v1/me/settings');
  const target = openingRedirect(settings.ok ? settings.data.openingScreen : undefined);
  if (target) redirect(target);
  return <StartScreen searchParams={searchParams} />;
}
