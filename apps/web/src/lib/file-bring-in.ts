// ADR-0025 §9 and ADR-0017: bringing in a file that is not text, from the server, for a form sent without JavaScript
// (up to the form's limit, 64 MB). The bytes go to the API as a resumable upload in its parts, the server waits while
// the API puts them together, and the bring-in job starts; the page then waits on the job (/sources/new/file/[job]).
// With JavaScript the browser sends the parts itself (lib/uploader.ts) and only the last step runs here.
import { createHash } from 'node:crypto';
import type { FileJobAccepted, JobView, UploadView } from '@poii/contracts';
import { ApiError, apiJson, apiUrl, currentSession } from './api';
import { sessionHeaders } from './session';
import { API_LONG_TIMEOUT_MS, API_TRANSFER_TIMEOUT_MS } from './timeouts';

/** How long the server waits for the API to put an upload together before it says to try again. */
const ASSEMBLE_WAIT_MS = 60_000;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** One part of an upload, as the bytes the form sent. */
async function putPart(uploadId: string, index: number, part: Uint8Array<ArrayBuffer>): Promise<void> {
  const url = apiUrl(`/v1/uploads/${uploadId}/parts/${index}`);
  if (!url) throw new Error('The upload path is not one POII calls');
  const response = await fetch(url, {
    method: 'PUT',
    headers: {
      accept: 'application/json',
      'content-type': 'application/octet-stream',
      'x-request-id': crypto.randomUUID(),
      ...sessionHeaders(await currentSession()),
    },
    body: part,
    cache: 'no-store',
    signal: AbortSignal.timeout(API_TRANSFER_TIMEOUT_MS),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string; message?: string; requestId?: string } | null;
    throw new ApiError(response.status, body ?? { error: 'upload_failed', message: `Part ${index + 1} was refused` });
  }
}

/**
 * Sends the bytes to the API as an upload and waits until it is whole. Returns the upload id. The SHA-256 is sent with
 * it, so the API checks the file it puts together is exactly these bytes.
 */
export async function uploadBytes(bytes: Uint8Array<ArrayBuffer>, fileName: string, mediaType: string): Promise<string> {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let upload = await apiJson<UploadView>('/v1/uploads', {
    method: 'POST',
    body: { fileName: fileName.slice(0, 500) || 'file', mediaType: mediaType.slice(0, 200) || 'application/octet-stream', byteLength: bytes.byteLength, sha256 },
  });
  for (let index = 0; index < upload.chunkCount; index++) {
    const start = index * upload.chunkSize;
    await putPart(upload.id, index, bytes.subarray(start, Math.min(bytes.byteLength, start + upload.chunkSize)));
  }
  upload = await apiJson<UploadView>(`/v1/uploads/${upload.id}/complete`, { method: 'POST', body: {}, timeoutMs: API_LONG_TIMEOUT_MS });
  const deadline = Date.now() + ASSEMBLE_WAIT_MS;
  while (upload.status !== 'complete') {
    if (upload.status === 'failed' || upload.status === 'cancelled') {
      throw new ApiError(422, { error: 'upload_failed', message: upload.error ?? 'POII could not put the file together. Choose it again.' });
    }
    if (upload.jobId) {
      const job = await apiJson<JobView>(`/v1/jobs/${upload.jobId}`);
      if (job.status === 'failed' || job.status === 'cancelled') {
        throw new ApiError(422, { error: job.error?.code ?? 'upload_failed', message: job.error?.message ?? 'POII could not put the file together. Choose it again.' });
      }
    }
    if (Date.now() > deadline) {
      throw new ApiError(503, { error: 'upload_slow', message: 'POII is still putting the file together. Wait a minute, then send the form again.' });
    }
    await sleep(400);
    upload = await apiJson<UploadView>(`/v1/uploads/${upload.id}`);
  }
  return upload.id;
}

/**
 * Starts the job that brings in a completed upload as a new source. Returns the job to wait on. `projectId`: added from
 * a project's page; the job files the source there once it has brought it in.
 */
export async function bringInUpload(uploadId: string, input: { title?: string; aiAllowed: boolean; projectId?: string }): Promise<string> {
  const accepted = await apiJson<FileJobAccepted>('/v1/sources/files', {
    method: 'POST',
    body: { uploadId, aiAllowed: input.aiAllowed, ...(input.title ? { title: input.title } : {}), ...(input.projectId ? { projectId: input.projectId } : {}) },
  });
  return accepted.jobId;
}

/** Starts the job that adds a completed upload as a new version of a source that is a file. */
export async function addFileRevision(sourceId: string, uploadId: string, note?: string): Promise<string> {
  const accepted = await apiJson<FileJobAccepted>(`/v1/sources/${encodeURIComponent(sourceId)}/files`, {
    method: 'POST',
    body: { uploadId, ...(note ? { note } : {}) },
  });
  return accepted.jobId;
}

/** Where the person waits while the file is read: the job's own page. `source` when it is a new version of one. */
export function readingHref(jobId: string, sourceId?: string): string {
  return `/sources/new/file/${encodeURIComponent(jobId)}${sourceId ? `?source=${encodeURIComponent(sourceId)}` : ''}`;
}
