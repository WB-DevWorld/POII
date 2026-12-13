// ADR-0025 PR 4: bringing a file in through the real HTTP API, for the files tests. An upload in chunks, the bring-in
// route, the job run to its end, and the original read back.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { FileBroughtIn, JobView, UploadView } from '@poii/contracts';
import { z } from 'zod';
import { JobRunner } from '../src/jobs/job-runner.js';
import type { Client, TestApi } from './helpers.js';

export const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

export interface Install { api: TestApi; c: Client }

/** Uploads `bytes` under `fileName` (in the install's chunk size) and waits for the upload to be complete. */
export async function uploadFile({ api, c }: Install, fileName: string, bytes: Buffer): Promise<{ id: string; sha256: string }> {
  const made = await c.post('/v1/uploads', { fileName, byteLength: bytes.length, sha256: sha(bytes) });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const view = UploadView.parse(made.body);
  for (let i = 0; i < view.chunkCount; i++) {
    const r = await fetch(`${api.base}/v1/uploads/${view.id}/parts/${i}`, {
      method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes.subarray(i * view.chunkSize, (i + 1) * view.chunkSize)),
    });
    assert.equal(r.status, 200);
  }
  await c.post(`/v1/uploads/${view.id}/complete`, {});
  await api.app.get(JobRunner).drain();
  assert.equal(UploadView.parse((await c.get(`/v1/uploads/${view.id}`)).body).status, 'complete');
  return { id: view.id, sha256: sha(bytes) };
}

/** The job's result: what FileBroughtIn says, and whether the name disagreed with the content. */
export const BringInResult = FileBroughtIn.extend({ nameDisagrees: z.boolean() });

/** Uploads a file and brings it in (or adds it to `path`'s source); returns the finished job and its result (null when it failed). */
export async function bringIn(one: Install, fileName: string, bytes: Buffer, body: Record<string, unknown> = {}, path = '/v1/sources/files') {
  const upload = await uploadFile(one, fileName, bytes);
  const started = await one.c.post(path, { uploadId: upload.id, ...body });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await one.api.app.get(JobRunner).drain();
  const reply = await one.c.get(`/v1/jobs/${started.body.jobId}`);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const job = JobView.parse(reply.body);
  return { upload, job, result: job.status === 'succeeded' ? BringInResult.parse(job.result) : null };
}

/** GET /v1/sources/:id/original: the body as bytes, and its error code when it is not 200. */
export async function original(api: TestApi, sourceId: string, query = '', headers: Record<string, string> = {}) {
  const response = await fetch(`${api.base}/v1/sources/${sourceId}/original${query}`, { headers });
  const bytes = Buffer.from(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, bytes, error: response.status === 200 ? null : (JSON.parse(bytes.toString('utf8')) as { error: string }).error };
}
