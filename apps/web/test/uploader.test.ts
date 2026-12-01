import assert from 'node:assert/strict';
import { test } from 'node:test';
import { missingParts, partRange, resumeKey, retryDelayMs, sendFile, UploadProblem, type FileLike, type UploaderDeps } from '../src/lib/uploader';

const CHUNK = 4;

function fileOf(text: string): FileLike {
  const blob = new Blob([text]);
  return Object.assign(blob, { name: 'export.zip', lastModified: 1_700_000_000_000 });
}

/** A fake POII behind /api: uploads, parts, complete, jobs. `failPut` decides per part attempt whether to fail. */
function fakeApi(options: { failPut?: (index: number, attempt: number) => 'network' | number | null; jobStatus?: 'succeeded' | 'failed'; refuseCreate?: boolean } = {}) {
  const calls: string[] = [];
  const received = new Map<number, string>();
  const attempts = new Map<number, number>();
  let byteLength = 0;
  let status = 'receiving';
  const view = () => ({
    id: '11111111-1111-4111-8111-111111111111', fileName: 'export.zip', mediaType: 'application/zip', byteLength, chunkSize: CHUNK,
    chunkCount: Math.ceil(byteLength / CHUNK), received: [...received.keys()].sort((a, b) => a - b), status, sha256: null,
    jobId: status === 'assembling' ? '22222222-2222-4222-8222-222222222222' : null, error: null, createdAt: '', completedAt: null, expiresAt: '',
  });
  const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } });
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);
    if (url === '/api/uploads' && method === 'POST') {
      if (options.refuseCreate) return json({ error: 'upload_too_large', message: 'This file is too large for POII.' }, 400);
      byteLength = JSON.parse(String(init!.body)).byteLength;
      return json(view(), 201);
    }
    const part = /\/parts\/(\d+)$/.exec(url);
    if (part && method === 'PUT') {
      const index = Number(part[1]);
      const attempt = attempts.get(index) ?? 0;
      attempts.set(index, attempt + 1);
      const fail = options.failPut?.(index, attempt) ?? null;
      if (fail === 'network') throw new TypeError('network down');
      if (typeof fail === 'number') return json({ error: 'x', message: 'refused' }, fail);
      received.set(index, await (init!.body as Blob).text());
      return json(view());
    }
    if (url.endsWith('/complete')) {
      status = 'assembling';
      return json(view(), 202);
    }
    if (url.startsWith('/api/jobs/')) {
      return json({ status: options.jobStatus ?? 'succeeded', error: options.jobStatus === 'failed' ? { code: 'sha256_mismatch', message: 'The file that arrived is not the file that was announced' } : null, progress: {} });
    }
    if (url.startsWith('/api/uploads/') && method === 'GET') return json(view());
    return json({}, 404);
  }) as typeof fetch;
  return { fetchFn, calls, received, attempts, setReceived: (parts: Record<number, string>, size: number) => {
    byteLength = size;
    for (const [k, v] of Object.entries(parts)) received.set(Number(k), v);
  } };
}

function deps(fetchFn: typeof fetch, store: Map<string, string> = new Map()): UploaderDeps & { store: Map<string, string> } {
  return {
    fetch: fetchFn,
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: k => void store.delete(k) },
    sleep: async () => undefined,
    online: async () => undefined,
    store,
  };
}

test('helpers: the resume key, part ranges, missing parts and the wait between tries', () => {
  assert.equal(resumeKey({ name: 'a.zip', size: 10, lastModified: 5 }), 'poii-upload:a.zip:10:5');
  assert.deepEqual(partRange(2, 4, 10), [8, 10]);
  assert.deepEqual(missingParts(5, [0, 3]), [1, 2, 4]);
  assert.deepEqual([0, 1, 2, 5, 10].map(retryDelayMs), [1000, 2000, 4000, 30000, 30000]);
});

test('a file is sent in parts, completed, checked, and the resume key is cleared', async () => {
  const api = fakeApi();
  const d = deps(api.fetchFn);
  const phases: string[] = [];
  const id = await sendFile(fileOf('abcdefghij'), d, p => phases.push(p.phase));
  assert.equal(id, '11111111-1111-4111-8111-111111111111');
  assert.deepEqual([...api.received.entries()].sort(), [[0, 'abcd'], [1, 'efgh'], [2, 'ij']]);
  assert.ok(phases.includes('checking') && phases.at(-1) === 'done');
  assert.equal(d.store.size, 0, 'nothing left to resume');
});

test('a dropped connection and a server hiccup are retried; a refusal is said plainly', async () => {
  const api = fakeApi({ failPut: (index, attempt) => (index === 1 && attempt === 0 ? 'network' : index === 1 && attempt === 1 ? 503 : null) });
  await sendFile(fileOf('abcdefghij'), deps(api.fetchFn), () => undefined);
  assert.equal(api.attempts.get(1), 3);
  assert.equal(api.received.get(1), 'efgh');

  const refused = fakeApi({ failPut: index => (index === 2 ? 400 : null) });
  await assert.rejects(sendFile(fileOf('abcdefghij'), deps(refused.fetchFn), () => undefined), (e: unknown) => e instanceof UploadProblem && /refused/.test(e.message));
  const tooLarge = fakeApi({ refuseCreate: true });
  await assert.rejects(sendFile(fileOf('abcdefghij'), deps(tooLarge.fetchFn), () => undefined), /too large/);
});

test('an interrupted upload resumes: only the missing parts are sent', async () => {
  const api = fakeApi();
  const file = fileOf('abcdefghij');
  api.setReceived({ 0: 'abcd', 2: 'ij' }, 10);
  const d = deps(api.fetchFn, new Map([[resumeKey(file), '11111111-1111-4111-8111-111111111111']]));
  await sendFile(file, d, () => undefined);
  const puts = api.calls.filter(c => c.startsWith('PUT'));
  assert.deepEqual(puts, ['PUT /api/uploads/11111111-1111-4111-8111-111111111111/parts/1']);
  assert.ok(!api.calls.includes('POST /api/uploads'), 'no new upload was started');
});

test('a file whose check fails says so, and is not resumed', async () => {
  const api = fakeApi({ jobStatus: 'failed' });
  const d = deps(api.fetchFn);
  await assert.rejects(sendFile(fileOf('abcdefghij'), d, () => undefined), /not the file that was announced/);
  assert.equal(d.store.size, 0);
});

test('while offline, the uploader waits for the connection before sending', async () => {
  const api = fakeApi();
  let release!: () => void;
  const online = new Promise<void>(resolve => (release = resolve));
  let waited = 0;
  const d = { ...deps(api.fetchFn), online: () => {
    waited++;
    return online;
  } };
  const sending = sendFile(fileOf('abcd'), d, () => undefined);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(api.received.size, 0, 'nothing sent while offline');
  release();
  await sending;
  assert.ok(waited >= 1);
  assert.equal(api.received.get(0), 'abcd');
});
