import { forwardToApi, isId, notFound } from '@/lib/forward';

type Params = { params: Promise<{ id: string }> };

/** How a background job is doing (ADR-0017), for pages that wait on one. */
export async function GET(request: Request, { params }: Params) {
  const { id } = await params;
  return isId(id) ? forwardToApi(request, `/v1/jobs/${id}`, 'GET') : notFound();
}
