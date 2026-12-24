import { forwardToApi, isId, notFound } from '@/lib/forward';

// ADR-0029: a recording is finished; its decision sentences become candidates awaiting review.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return isId(id) ? forwardToApi(request, `/v1/meetings/${id}/proposals`, 'POST') : notFound();
}
