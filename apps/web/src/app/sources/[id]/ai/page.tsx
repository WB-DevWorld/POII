import { redirect } from 'next/navigation';
import { aiPageHref, foldedHref } from '@/app/ai/logic';
import type { SearchParams } from '@/lib/notices';

// "Draft records with AI" became "Check before it is sent" (ADR-0023 §5). Every old link (the source's details page with
// `?start=&end=`, the Reader, a bookmark, "Approve again" with its scope) leads there, with its whole query:
// the mode, the preview, the provider and model, the part of the source, the approval it renews. The part after `#`
// (`#ask-once`) never reaches the server; the browser carries it over to the new address itself.
// The redirect is temporary (307), not permanent (308), until the owner has looked at the New look on staging: browsers
// keep a permanent redirect for good, so a fold that is taken back would keep sending people to the new address.
export default async function FoldedAiPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  redirect(foldedHref(aiPageHref(id), await searchParams));
}
