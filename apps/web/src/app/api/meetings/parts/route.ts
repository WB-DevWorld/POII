import { forwardToApi } from '@/lib/forward';

// ADR-0029: one part of a recording, made into a WAV file by the browser, to be turned into text.
export async function POST(request: Request) {
  return forwardToApi(request, '/v1/meetings/recordings/parts', 'POST');
}
