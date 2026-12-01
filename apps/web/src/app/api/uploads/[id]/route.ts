import { forwardToApi, isId, notFound } from '@/lib/forward';

type Params = { params: Promise<{ id: string }> };

/** Which parts of an upload arrived, so the uploader can resume. */
export async function GET(request: Request, { params }: Params) {
  const { id } = await params;
  return isId(id) ? forwardToApi(request, `/v1/uploads/${id}`, 'GET') : notFound();
}
