import { permanentRedirect } from 'next/navigation';
import { aiPageHref, foldedHref } from '@/app/ai/logic';
import type { SearchParams } from '@/lib/notices';

// "Draft records with AI" became "Check before it is sent" (ADR-0023 §5). Every old link (the source's details page with
// `?start=&end=`, the Reader, a bookmark, "Approve again" with its scope) leads there for good, with its whole query:
// the mode, the preview, the provider and model, the part of the source, the approval it renews. The part after `#`
// (`#ask-once`) never reaches the server; the browser carries it over to the new address itself.
export default async function FoldedAiPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  permanentRedirect(foldedHref(aiPageHref(id), await searchParams));
}
