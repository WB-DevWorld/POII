// The import library's uploader (ADR-0017): sends a file in parts through POII's own origin, resumes after a
// dropped connection or a closed tab (the upload id is kept on this device), retries a part with backoff, waits
// while the device is offline, then waits for the job that puts the file together. No React: the page drives it.
import type { JobView, UploadView } from '@poii/contracts';

export type FileLike = Blob & { name: string; lastModified: number };

export interface UploaderDeps {
  fetch: typeof fetch;
  /** Where the upload id is kept for resuming (localStorage in the browser); null when not available. */
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  sleep: (ms: number) => Promise<void>;
  /** Resolves once the device is online (immediately when it is). */
  online: () => Promise<void>;
}

export type UploadProgress = { phase: 'sending' | 'checking' | 'done'; sentBytes: number; totalBytes: number; message: string };

export class UploadProblem extends Error {}

/** One upload id per file on this device: name, size and modification time. */
export const resumeKey = (file: Pick<FileLike, 'name' | 'size' | 'lastModified'>) => `poii-upload:${file.name}:${file.size}:${file.lastModified}`;

export const partRange = (index: number, chunkSize: number, size: number): [number, number] => [index * chunkSize, Math.min(size, (index + 1) * chunkSize)];

export function missingParts(chunkCount: number, received: readonly number[]): number[] {
  const have = new Set(received);
  return Array.from({ length: chunkCount }, (_, i) => i).filter(i => !have.has(i));
}

/** Waits 1, 2, 4, 8 … seconds between tries of one part, at most 30. */
export const retryDelayMs = (attempt: number) => Math.min(30_000, 1000 * 2 ** attempt);

const PART_TRIES = 6;
const PARALLEL = 3;

async function json<T>(response: Response): Promise<T> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new UploadProblem(response.status === 401 || response.redirected ? 'Your sign-in ended. Sign in again; the upload will continue.' : `POII answered ${response.status}.`);
  }
}

function readable(body: unknown, fallback: string): string {
  const message = (body as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : fallback;
}

/** Sends one file and waits until POII has it whole. Returns the upload id. */
export async function sendFile(
  file: FileLike,
  deps: UploaderDeps,
  onProgress: (progress: UploadProgress) => void,
  signal?: AbortSignal,
): Promise<string> {
  const key = resumeKey(file);
  let upload: UploadView | null = null;
  const stored = deps.storage?.getItem(key);
  if (stored) {
    const r = await deps.fetch(`/api/uploads/${stored}`, { signal });
    if (r.ok) {
      const view = await json<UploadView>(r);
      if (view.byteLength === file.size && (view.status === 'receiving' || view.status === 'assembling' || view.status === 'complete')) upload = view;
    }
  }
  if (!upload) {
    const r = await deps.fetch('/api/uploads', {
      method: 'POST', signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: file.name, mediaType: file.type || 'application/octet-stream', byteLength: file.size }),
    });
    const body = await json<UploadView>(r);
    if (!r.ok) throw new UploadProblem(readable(body, 'POII refused the file.'));
    upload = body;
    deps.storage?.setItem(key, upload.id);
  }
  const current = upload;
  const sizeOf = (i: number) => partRange(i, current.chunkSize, file.size)[1] - partRange(i, current.chunkSize, file.size)[0];
  let sent = current.received.reduce((n, i) => n + sizeOf(i), 0);
  const report = (phase: UploadProgress['phase'], message: string) => onProgress({ phase, sentBytes: sent, totalBytes: file.size, message });

  if (current.status === 'receiving') {
    const queue = missingParts(current.chunkCount, current.received);
    report('sending', queue.length ? `Sending ${queue.length} of ${current.chunkCount} parts` : 'Every part has arrived');
    const sendPart = async (index: number) => {
      const [start, end] = partRange(index, current.chunkSize, file.size);
      for (let attempt = 0; ; attempt++) {
        if (signal?.aborted) throw new UploadProblem('Stopped. The parts already sent are kept; start again to continue.');
        await deps.online();
        let response: Response | null = null;
        try {
          response = await deps.fetch(`/api/uploads/${current.id}/parts/${index}`, {
            method: 'PUT', signal, headers: { 'content-type': 'application/octet-stream' }, body: file.slice(start, end),
          });
        } catch (error) {
          if (signal?.aborted) throw new UploadProblem('Stopped. The parts already sent are kept; start again to continue.');
          response = null;
          void error;
        }
        if (response?.ok) {
          sent += end - start;
          report('sending', `Sent ${Math.round((sent / file.size) * 100)}%`);
          return;
        }
        if (response && response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
          throw new UploadProblem(readable(await json(response).catch(() => null), `Part ${index + 1} was refused.`));
        }
        if (attempt + 1 >= PART_TRIES) throw new UploadProblem('The connection keeps dropping. The parts already sent are kept; start again to continue.');
        report('sending', `Connection lost; trying part ${index + 1} again`);
        await deps.sleep(retryDelayMs(attempt));
      }
    };
    const workers = Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) await sendPart(next);
    });
    await Promise.all(workers);
    const done = await deps.fetch(`/api/uploads/${current.id}/complete`, { method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: '{}' });
    const body = await json<UploadView>(done);
    if (!done.ok) throw new UploadProblem(readable(body, 'POII could not finish the upload.'));
    upload = body;
  }

  if (upload.status !== 'complete') {
    if (!upload.jobId) throw new UploadProblem('POII did not start putting the file together.');
    report('checking', 'Checking the file');
    for (;;) {
      if (signal?.aborted) throw new UploadProblem('Stopped while the file was being checked; start again to see the result.');
      const r = await deps.fetch(`/api/jobs/${upload.jobId}`, { signal });
      const job = await json<JobView>(r);
      if (job.status === 'succeeded') break;
      if (job.status === 'failed' || job.status === 'cancelled') {
        deps.storage?.removeItem(key);
        throw new UploadProblem(job.error?.message ?? 'The file could not be put together; upload it again.');
      }
      await deps.sleep(1000);
    }
  }
  deps.storage?.removeItem(key);
  sent = file.size;
  report('done', 'Received');
  return upload.id;
}
