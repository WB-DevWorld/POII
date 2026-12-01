import { forwardToApi } from '@/lib/forward';

// ADR-0017: announce a file to upload in parts (the import library's uploader).
export async function POST(request: Request) {
  return forwardToApi(request, '/v1/uploads', 'POST');
}
