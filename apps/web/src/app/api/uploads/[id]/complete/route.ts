import { forwardToApi, isId, notFound } from '@/lib/forward';

type Params = { params: Promise<{ id: string }> };

/** Every part arrived: the API puts the file together in a job. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  return isId(id) ? forwardToApi(request, `/v1/uploads/${id}/complete`, 'POST') : notFound();
}
