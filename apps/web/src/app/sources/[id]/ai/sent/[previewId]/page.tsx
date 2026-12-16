import { redirect } from 'next/navigation';
import { aiSentHref, foldedHref } from '@/app/ai/logic';
import type { SearchParams } from '@/lib/notices';

// "What was sent" has its own address, named by the request alone (ADR-0023 §5): the page takes the source from the
// request, so an old link under another source's address can no longer show it out of place. Every old link (a reply,
// a use of an approval on AI spending) leads there, with its query; the browser keeps the part after `#`.
// The redirect is temporary (307), not permanent (308), until the owner has looked at the New look on staging: browsers
// keep a permanent redirect for good, so a fold that is taken back would keep sending people to the new address.
export default async function FoldedSentPage({ params, searchParams }: { params: Promise<{ id: string; previewId: string }>; searchParams: SearchParams }) {
  const { previewId } = await params;
  redirect(foldedHref(aiSentHref(previewId), await searchParams));
}
