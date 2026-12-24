// Bringing a file in through the API, for browser specs that need a file that is not text (ADR-0025): a resumable
// upload in its parts, then the job that reads it, waited on until it ends. The pages themselves are tested through
// their forms in files-not-text.spec.ts; this is for specs that only need such a file to be there.
import type { APIRequestContext } from '@playwright/test';
import type { JobView, UploadView } from '@poii/contracts';
import { makePdf } from '../../../packages/contracts/test/files/pdf-fixtures';
import { expect } from './security-guard';

/** Bringing a file in is a job: the upload, putting it together, reading it in the reading child. */
export const READ_WAIT = { timeout: 90_000 };

/**
 * Ten invented pages, of which 3 and 7 are pictures with no text (ADR-0025 §12 test 3). `runId` is in every page's
 * words, so each run brings in a file of its own (the API finds the same bytes again as the same source).
 */
export const tenPagePdf = (runId: string) =>
  makePdf({
    pages: Array.from({ length: 10 }, (_, i) =>
      i === 2 || i === 6 ? { picture: true } : { lines: [`Invented page ${i + 1} of the depot plan ${runId}.`, `The depot opens at 0${i}:00 on page ${i + 1}.`] },
    ),
  });

/**
 * Uploads the bytes and starts the job that brings them in as a new source; waits until the job ends, however it
 * ends (a refused kind of file fails it). Returns the job as it ended.
 */
export async function bringInFile(
  request: APIRequestContext,
  apiUrl: string,
  file: { bytes: Buffer; fileName: string; mediaType?: string; title: string; aiAllowed?: boolean },
): Promise<JobView> {
  const created = await request.post(`${apiUrl}/v1/uploads`, {
    data: { fileName: file.fileName, mediaType: file.mediaType ?? 'application/pdf', byteLength: file.bytes.length },
  });
  expect(created.status(), `creating an upload: ${await created.text()}`).toBe(201);
  let upload = (await created.json()) as UploadView;
  for (let i = 0; i < upload.chunkCount; i++) {
    const part = file.bytes.subarray(i * upload.chunkSize, Math.min(file.bytes.length, (i + 1) * upload.chunkSize));
    const put = await request.put(`${apiUrl}/v1/uploads/${upload.id}/parts/${i}`, { data: part, headers: { 'content-type': 'application/octet-stream' } });
    expect(put.ok(), `part ${i}: ${await put.text()}`).toBe(true);
  }
  const complete = await request.post(`${apiUrl}/v1/uploads/${upload.id}/complete`, { data: {} });
  expect(complete.status(), `completing the upload: ${await complete.text()}`).toBe(202);
  await expect
    .poll(async () => {
      upload = (await (await request.get(`${apiUrl}/v1/uploads/${upload.id}`)).json()) as UploadView;
      return upload.status;
    }, READ_WAIT)
    .toBe('complete');
  const started = await request.post(`${apiUrl}/v1/sources/files`, { data: { uploadId: upload.id, title: file.title, aiAllowed: file.aiAllowed ?? true } });
  expect(started.status(), `starting the job: ${await started.text()}`).toBe(202);
  const { jobId } = (await started.json()) as { jobId: string };
  let job: JobView | null = null;
  await expect
    .poll(async () => {
      job = (await (await request.get(`${apiUrl}/v1/jobs/${jobId}`)).json()) as JobView;
      return ['succeeded', 'failed', 'cancelled'].includes(job.status);
    }, READ_WAIT)
    .toBe(true);
  return job as unknown as JobView;
}
