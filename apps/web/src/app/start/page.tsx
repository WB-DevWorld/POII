import { redirect } from 'next/navigation';
import { foldedHref, HOME_PATH } from '@/lib/home';
import { type SearchParams } from '@/lib/notices';

// Start became Home (ADR-0023 §4 and §5). Every old link to /start leads to /home, with its query (`?notice=joined` from
// an invitation, for one); the part after `#` never reaches the server, and the browser carries it over to the new
// address itself. The redirect is temporary (307): every New look redirect stays reversible until the owner's
// look-through, so no browser remembers it.
export default async function StartPage({ searchParams }: { searchParams: SearchParams }) {
  redirect(foldedHref(HOME_PATH, await searchParams));
}
