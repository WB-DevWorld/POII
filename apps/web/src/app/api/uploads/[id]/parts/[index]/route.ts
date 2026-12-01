import { forwardToApi, isId, notFound } from '@/lib/forward';

type Params = { params: Promise<{ id: string; index: string }> };

/** One part of an upload, streamed through to the API. */
export async function PUT(request: Request, { params }: Params) {
  const { id, index } = await params;
  return isId(id) && /^\d{1,7}$/.test(index) ? forwardToApi(request, `/v1/uploads/${id}/parts/${index}`, 'PUT') : notFound();
}
