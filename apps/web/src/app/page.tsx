import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import type { PersonSettings } from '@poii/contracts';
import { apiTry } from '@/lib/api';
import { openingRedirect } from '@/lib/navigation';
import { type SearchParams } from '@/lib/notices';
import { HomeScreen, homeCall } from './home/HomeScreen';

// The opening screen (ADR-0015 §1 and §5, ADR-0023 §4): where "/" leads is each person's own setting, chosen on the
// Account page. Home (the default, code `start`) is shown here directly; Files and folders is a redirect to /files, and
// Ask POII to /ask (ADR-0020 §9). When the setting cannot be read, POII opens on Home: never a dead end.
// Home itself always stays at /home, which is where the menu's "Home" leads.

// Shown here, Home is titled as at /home (WCAG 2.4.2), not with the bare name of the app. In full: the layout's
// '%s · POII' applies to the pages below it, not to this one, which sits beside it.
export const metadata: Metadata = { title: { absolute: 'Home · POII' } };

export default async function OpeningPage({ searchParams }: { searchParams: SearchParams }) {
  // Home's own call starts beside the setting (owner's page budget: two rounds). Home is the default and most people
  // open on it; for someone who chose another screen that one read is not used, and the redirect does not wait for it.
  homeCall().catch(() => undefined);
  const settings = await apiTry<PersonSettings>('/v1/me/settings');
  const target = openingRedirect(settings.ok ? settings.data.openingScreen : undefined);
  if (target) redirect(target);
  return <HomeScreen searchParams={searchParams} />;
}
