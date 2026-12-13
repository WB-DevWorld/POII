import { redirect } from 'next/navigation';
import { decisionsRedirect } from '@/lib/decided-now';
import { type SearchParams } from '@/lib/notices';

// Current decisions folded into Records (ADR-0023 §5): they are the records list with the filter "Decided now" and the
// kind Decision, whose rows keep everything this page showed (who confirmed each and with what authority, whether it
// was seen in practice lately, the chain it replaced, the passage it rests on). Old links keep working: this answers
// with a redirect that keeps the rest of the query, and the browser keeps the part after `#` (lib/decided-now.ts).
export default async function DecisionsPage({ searchParams }: { searchParams: SearchParams }) {
  redirect(decisionsRedirect(await searchParams));
}
