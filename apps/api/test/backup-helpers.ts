// Helpers shared by the poii.backup v2 tests: send a file through the resumable upload API, run jobs, read the lines of
// a v2 file, and read a workspace's rows table by table through the backup registry.
import assert from 'node:assert/strict';
import { createReadStream, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { JobView, UploadView } from '@poii/contracts';
import { asc } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { JobRunner } from '../src/jobs/job-runner.js';
import { BACKUP_TABLES, storedColumns } from '../src/modules/backup/registry.js';
import type { Client, TestApi } from './helpers.js';

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

/**
 * Sends bytes (or a file on disk, read part by part) through /v1/uploads and waits until the API has it whole. The bytes
 * are backed by an ArrayBuffer (not a SharedArrayBuffer), as a fetch body must be.
 */
export async function uploadFile(api: TestApi, c: Client, file: Uint8Array<ArrayBuffer> | string, fileName = 'backup.ndjson.gz'): Promise<UploadView> {
  const byteLength = typeof file === 'string' ? statSync(file).size : file.byteLength;
  const made = await c.post('/v1/uploads', { fileName, mediaType: 'application/gzip', byteLength });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const upload = UploadView.parse(made.body);
  for (let i = 0; i < upload.chunkCount; i++) {
    const start = i * upload.chunkSize;
    const end = Math.min(byteLength, start + upload.chunkSize);
    const part = typeof file === 'string' ? await readRange(file, start, end) : file.subarray(start, end);
    const r = await fetch(`${api.base}/v1/uploads/${upload.id}/parts/${i}`, {
      method: 'PUT', headers: { 'content-type': 'application/octet-stream', accept: 'application/json' }, body: part,
    });
    assert.equal(r.status, 200, await r.text());
  }
  const done = await c.post(`/v1/uploads/${upload.id}/complete`, {});
  assert.equal(done.status, 202, JSON.stringify(done.body));
  await api.app.get(JobRunner).drain();
  const complete = UploadView.parse((await c.get(`/v1/uploads/${upload.id}`)).body);
  assert.equal(complete.status, 'complete', JSON.stringify(complete));
  return complete;
}

async function readRange(path: string, start: number, end: number): Promise<Buffer<ArrayBuffer>> {
  const pieces: Buffer[] = [];
  for await (const piece of createReadStream(path, { start, end: end - 1 })) pieces.push(piece as Buffer);
  return Buffer.concat(pieces);
}

/** Runs every due job, then returns the job's view. */
export async function runJob(api: TestApi, c: Client, jobId: string): Promise<JobView> {
  await api.app.get(JobRunner).drain();
  const r = await c.get(`/v1/jobs/${jobId}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return JobView.parse(r.body);
}

/** Starts a v2 backup job and runs it; returns the job (succeeded) and the backup id. */
export async function makeBackup(api: TestApi, c: Client): Promise<{ job: JobView; backupId: string }> {
  const started = await c.post('/v1/backups', {});
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const job = await runJob(api, c, JobView.parse(started.body).id);
  assert.equal(job.status, 'succeeded', JSON.stringify(job));
  return { job, backupId: String(job.result?.backupId) };
}

export async function download(api: TestApi, backupId: string): Promise<{ bytes: Buffer<ArrayBuffer>; response: Response }> {
  const response = await fetch(`${api.base}/v1/backups/${backupId}/download`);
  assert.equal(response.status, 200, response.status === 200 ? '' : await response.clone().text());
  return { bytes: Buffer.from(await response.arrayBuffer()), response };
}

/** The lines of a (small) v2 file, parsed. */
export function lines(file: Uint8Array): Array<Record<string, any>> {
  return gunzipSync(file).toString('utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, any>);
}

/** Every backed-up table's rows of a workspace, in id order, keyed by table name. */
export async function workspaceRows(api: TestApi, workspaceId: string): Promise<Record<string, Array<Record<string, unknown>>>> {
  const out: Record<string, Array<Record<string, unknown>>> = {};
  const orm = api.db.orm;
  for (const entry of BACKUP_TABLES) {
    const columns = storedColumns(entry.table);
    out[entry.name] = (await orm.select(columns as Record<string, PgColumn>).from(entry.table as PgTable)
      .where(entry.scope(orm, workspaceId)).orderBy(...(entry.keyColumns ?? ['id']).map(k => asc(columns[k]!)))) as Array<Record<string, unknown>>;
  }
  return out;
}
