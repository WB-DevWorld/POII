import { forwardToApi } from '@/lib/forward';

// ADR-0015 §4: read completed uploads into a new import library batch.
export async function POST(request: Request) {
  return forwardToApi(request, '/v1/import-batches', 'POST');
}
