// ADR-0015 target "Big import": 500 conversations (about 300 MB) without exceeding 1 GB of API memory; resumes after
// a dropped connection. Sends a chat archive through POII's real path and measures the API process while it works:
//
//   upload    POST /v1/uploads, PUT every part (8 MiB by default), POST …/complete      (ADR-0017)
//   assemble  the upload.assemble job: size, SHA-256, the file stored once               (ADR-0017)
//   read      POST /v1/import-batches; the import.read job lists every conversation    (ADR-0015 §4)
//   decide    POST …/decisions: every conversation "bring in"
//   import    POST …/import; the import.items job makes a source of each one
//
// The API is a child process (ops/big-import-api.ts: the same app as main.ts, on 127.0.0.1 only) that reports its
// memory over an IPC channel every --sample-ms: resident size (RSS), heap used, external and array buffers, plus the
// operating system's peak RSS, so a peak between two samples is not missed. This process only sends the file and
// waits; its own memory is not counted. With --resume, a quarter of the parts are held back on the first pass (as a
// dropped connection would lose them) and sent again after asking the API which arrived, and the API is killed
// part-way through the import job and started again: the job must finish from where it stopped, with nothing
// imported twice. Never runs in CI at size; docs/runbooks/big-import.md.
//
//   DATABASE_URL=… pnpm --filter @poii/api import:big [--file <archive.zip> | --conversations 500 --mb 300 --seed poii
//     --kind chatgpt|claude [--store]] [--port 4984] [--sample-ms 250] [--resume] [--heap-mb N] [--out report.json]
//   node dist/ops/big-import.js … (in the API image)
//
// DATABASE_URL must be a fresh, migrated database made for this: the measurement refuses one that has a workspace,
// so it never imports into a real one. Without --file it writes the archive (ops/synthetic-archive.ts) to a temporary
// folder and removes it at the end, with the API's storage folder. Never prints the database address.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { cpus, platform, tmpdir, totalmem } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ImportBatchView, JobView, UploadView } from '@poii/contracts';
import { createDb, type Db } from '../db/client.js';
import type { ProbeCommand, ProbeMessage } from './big-import-api.js';
import { checkArchiveOptions, writeSyntheticArchive, type ArchiveKind, type ArchiveResult } from './synthetic-archive.js';

/** The ADR-0015 target: at most 1 GB (10^9 bytes) of API memory. Staging's API container is limited to 1 GiB. */
export const TARGET_MAX_RSS_BYTES = 1_000_000_000;
export const TARGET_CONVERSATIONS = 500;
export const TARGET_MB = 300;

export type Stage = 'start' | 'upload' | 'assemble' | 'read' | 'decide' | 'import' | 'restart' | 'idle';
const STAGES: Stage[] = ['start', 'upload', 'assemble', 'read', 'decide', 'import', 'restart', 'idle'];

export interface BigImportOptions {
  /** An archive to send; without it one is generated from `archive`. */
  file?: string;
  archive?: { conversations: number; mb: number; seed: string; kind: ArchiveKind; store?: boolean };
  /** The API's port on 127.0.0.1; 0 picks a free one. */
  port: number;
  sampleMs: number;
  /** Hold parts back and send them again; with true, also kill the API part-way through the import. */
  resume: boolean | 'upload';
  /** --max-old-space-size for the API process; unset leaves Node's own choice. */
  heapMb?: number;
  /** Upload part size; unset leaves the API's default (8 MiB). */
  chunkBytes?: number;
  log?: (line: string) => void;
}

interface Sample {
  at: number; stage: Stage; process: number; rss: number; heapTotal: number; heapUsed: number; external: number; arrayBuffers: number; maxRss: number;
  cpu: number; gc: boolean;
}

export interface Spread { max: number; median: number }
export interface MemoryStats {
  samples: number; rss: Spread; heapUsed: Spread; external: Spread; arrayBuffers: Spread;
  /** CPU seconds the API process used between the first and the last sample of the stage (one process only). */
  cpuSeconds: number;
}

export interface BigImportReport {
  /** `met` needs the target's size and no failure. */
  target: { conversations: number; mb: number; maxRssBytes: number; atSize: boolean; met: boolean };
  /** What went wrong: memory above the target, a conversation not imported, a refusal, a resume that did not hold. */
  failures: string[];
  file: { name: string; bytes: number; sha256: string; generated: ArchiveResult | null };
  stages: Array<{ stage: Stage; ms: number; memory: MemoryStats | null }>;
  /** Times the jobs report themselves, from claimed to finished (a resumed job includes the wait for its lease). */
  jobs: Record<string, { ms: number | null; attempts: number }>;
  totalMs: number;
  memory: {
    /** The operating system's peak resident size of the API process (the higher one, if it was restarted). */
    peakRss: number;
    /** The highest sampled values, over the whole run. */
    sampled: { rss: number; heapUsed: number; heapTotal: number; external: number; arrayBuffers: number };
    /** RSS of the API before the upload, and after the import once garbage was collected. */
    idleRss: number;
    afterImportGcRss: number | null;
    afterImportGcHeapUsed: number | null;
    /** V8's heap limit in the API process. */
    heapLimit: number;
  };
  results: {
    conversations: number; documents: number; unreadable: number; notRead: Array<{ kind: string; count: number }>; problems: number;
    imported: number; failed: number; unchanged: number; sources: number; revisions: number; passages: number; arrivals: number;
    storedTextBytes: number; databaseBytes: number;
  };
  /** Anything the API refused or failed that the run did not ask for. */
  refused: string[];
  resume: null | {
    upload: { parts: number; heldBack: number; refusedWhileMissing: boolean; sentAgain: number };
    import: { killedAfterItems: number; of: number; resumedAfterMs: number | null; jobAttempts: number; sourcesWithSameOrigin: number };
  };
  context: Record<string, string | number>;
}

const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)]!;
};
const spread = (values: number[]): Spread => ({ max: values.length ? Math.max(...values) : 0, median: median(values) });

function memoryStats(samples: Sample[]): MemoryStats | null {
  if (!samples.length) return null;
  return {
    samples: samples.length, rss: spread(samples.map(s => s.rss)), heapUsed: spread(samples.map(s => s.heapUsed)),
    external: spread(samples.map(s => s.external)), arrayBuffers: spread(samples.map(s => s.arrayBuffers)),
    cpuSeconds: Math.round([...new Set(samples.map(s => s.process))].reduce((sum, process) => {
      const own = samples.filter(s => s.process === process);
      return sum + (own[own.length - 1]!.cpu - own[0]!.cpu);
    }, 0) / 1e4) / 100,
  };
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Environment of the API process: only what it needs, so nothing of this shell's other settings reaches it. */
function apiEnvironment(databaseUrl: string, port: number, storageDir: string, sampleMs: number, chunkBytes?: number): NodeJS.ProcessEnv {
  const keep = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'NODE_ENV', 'TZ', 'LANG'];
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    // libpq's variables (PGPASSWORD above all, as staging passes it) pass through; the address never carries it here.
    if (value !== undefined && (keep.includes(key) || /^PG[A-Z]+$/.test(key))) env[key] = value;
  }
  return {
    ...env, DATABASE_URL: databaseUrl, PORT: String(port), POII_STORAGE_LOCAL_DIR: storageDir, GIT_SHA: 'big-import',
    WEB_BASE_URL: 'http://localhost:3000', POII_IDENTITY_ADAPTER: 'local-owner', POII_AI_ENABLED: 'false',
    POII_BIG_IMPORT_SAMPLE_MS: String(sampleMs), ...(chunkBytes ? { POII_UPLOAD_CHUNK_BYTES: String(chunkBytes) } : {}),
  };
}

interface ApiProcess { child: ChildProcess; base: string; heapLimit: number; node: string; exited: Promise<number | null>; output: string[] }

export async function measureBigImport(databaseUrl: string, options: BigImportOptions): Promise<BigImportReport> {
  const { port, sampleMs, resume, heapMb, chunkBytes, log = () => undefined } = options;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('--port takes a port number');
  if (!Number.isInteger(sampleMs) || sampleMs < 10 || sampleMs > 10_000) throw new Error('--sample-ms takes a whole number from 10 to 10000');
  if (heapMb !== undefined && (!Number.isInteger(heapMb) || heapMb < 64 || heapMb > 65_536)) throw new Error('--heap-mb takes a whole number from 64 to 65536');
  if (!options.file && !options.archive) throw new Error('Give --file, or the archive to generate');
  if (options.archive) checkArchiveOptions(options.archive);

  const db = createDb(databaseUrl, 2);
  const work = mkdtempSync(join(tmpdir(), 'poii-big-import-'));
  const storageDir = join(work, 'storage');
  const children: ApiProcess[] = [];
  const samples: Sample[] = [];
  const refused: string[] = [];
  let stage: Stage = 'start';
  const stageMs = new Map<Stage, number>();
  try {
    let workspaces: number;
    try {
      workspaces = Number((await db.pool.query<{ n: string }>('SELECT count(*) AS n FROM workspace')).rows[0]!.n);
    } catch {
      throw new Error('This database is not migrated: make a fresh database, migrate it, then measure');
    }
    if (workspaces > 0) throw new Error('This database already has a workspace: measure only a fresh, migrated database made for this');

    let file = options.file ?? '';
    let generated: ArchiveResult | null = null;
    if (!file) {
      const a = options.archive!;
      file = join(work, `synthetic-${a.kind}-archive.zip`);
      log(`writing a ${a.kind} archive: ${a.conversations} conversations, about ${a.mb} MB of conversations.json`);
      generated = await writeSyntheticArchive(file, a);
      log(`archive written: ${(generated.bytes / 1e6).toFixed(1)} MB (conversations.json ${(generated.jsonBytes / 1e6).toFixed(1)} MB) in ${(generated.ms / 1000).toFixed(1)} s`);
    }
    const bytes = statSync(file).size;
    const sha256 = await sha256File(file);

    // ----- the API process ---------------------------------------------------------------------------------------
    const here = fileURLToPath(import.meta.url);
    const fromSource = here.endsWith('.ts');
    const entry = join(dirname(here), `big-import-api.${fromSource ? 'ts' : 'js'}`);
    const apiDir = join(dirname(here), '..', '..');
    let currentPort = port;
    const startApi = async (): Promise<ApiProcess> => {
      const args = [...(fromSource ? ['--import', 'tsx'] : []), '--expose-gc', ...(heapMb ? [`--max-old-space-size=${heapMb}`] : []), entry];
      const child = spawn(process.execPath, args, {
        cwd: apiDir, env: apiEnvironment(databaseUrl, currentPort, storageDir, sampleMs, chunkBytes), stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      const index = children.length;
      const output: string[] = [];
      const keep = (data: Buffer) => {
        for (const line of data.toString('utf8').split('\n')) if (line.trim()) output.push(line.slice(0, 500));
        if (output.length > 200) output.splice(0, output.length - 200);
      };
      child.stdout!.on('data', keep);
      child.stderr!.on('data', keep);
      const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
      const ready = new Promise<{ port: number; heapLimit: number; node: string }>((resolve, reject) => {
        child.on('message', (message: ProbeMessage) => {
          if (message.type === 'ready') resolve(message);
          if (message.type === 'memory') {
            samples.push({ at: message.at, stage: message.gc ? 'idle' : stage, process: index, rss: message.rss, heapTotal: message.heapTotal,
              heapUsed: message.heapUsed, external: message.external, arrayBuffers: message.arrayBuffers, maxRss: message.maxRss, cpu: message.cpu, gc: !!message.gc });
          }
        });
        void exited.then(code => reject(new Error(`The API process exited (code ${code}) before it was ready:\n${output.slice(-30).join('\n')}`)));
      });
      let timer: NodeJS.Timeout | undefined;
      const started = await Promise.race([ready, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('The API process did not start within 2 minutes')), 120_000);
      })]).finally(() => clearTimeout(timer));
      currentPort = started.port;
      const api: ApiProcess = { child, base: `http://127.0.0.1:${started.port}`, heapLimit: started.heapLimit, node: started.node, exited, output };
      children.push(api);
      return api;
    };
    let api = await startApi();
    await sleep(Math.max(1_000, sampleMs * 4)); // a few idle samples

    const call = async <T>(method: string, path: string, body?: unknown, expect: number[] = [200, 201, 202]): Promise<{ status: number; body: T }> => {
      const send = () => fetch(`${api.base}${path}`, {
        method, headers: { accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      // A kept-alive connection to an API process that was killed fails once: send the request again on a new one.
      const response = await send().catch(() => sleep(250).then(send)).catch((error: unknown) => {
        const gone = api.child.exitCode !== null || api.child.signalCode !== null;
        const tail = gone ? `; the API process exited:\n${api.output.slice(-30).join('\n')}` : '';
        throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, ':id')} failed: ${error instanceof Error ? error.message : String(error)}${tail}`);
      });
      const text = await response.text();
      const parsed = (text ? JSON.parse(text) : null) as T;
      if (!expect.includes(response.status)) {
        throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, ':id')} answered ${response.status}: ${text.slice(0, 300)}`);
      }
      return { status: response.status, body: parsed };
    };
    /** Waits for a job to end; `onProgress` may restart the API meanwhile. */
    const waitForJob = async (id: string, onProgress?: (job: JobView) => Promise<void>): Promise<JobView> => {
      for (;;) {
        const job = JobView.parse((await call<unknown>('GET', `/v1/jobs/${id}`)).body);
        if (job.status === 'succeeded' || job.status === 'failed' || job.status === 'cancelled') return job;
        if (onProgress) await onProgress(job);
        await sleep(500);
      }
    };
    const timed = async <T>(name: Stage, work: () => Promise<T>): Promise<T> => {
      stage = name;
      const started = performance.now();
      try {
        return await work();
      } finally {
        stageMs.set(name, (stageMs.get(name) ?? 0) + (performance.now() - started));
      }
    };
    const jobs: BigImportReport['jobs'] = {};
    const noteJob = (job: JobView) => {
      jobs[job.kind] = {
        ms: job.startedAt && job.finishedAt ? Date.parse(job.finishedAt) - Date.parse(job.startedAt) : null, attempts: job.attempts,
      };
      if (job.status !== 'succeeded') refused.push(`job ${job.kind} ${job.status}: ${job.error?.code ?? ''} ${job.error?.message ?? ''}`.trim());
    };
    const runStarted = performance.now();

    // ----- upload ------------------------------------------------------------------------------------------------
    const resumeReport: NonNullable<BigImportReport['resume']> = {
      upload: { parts: 0, heldBack: 0, refusedWhileMissing: false, sentAgain: 0 },
      import: { killedAfterItems: 0, of: 0, resumedAfterMs: null, jobAttempts: 0, sourcesWithSameOrigin: 0 },
    };
    const uploaded = await timed('upload', async () => {
      const made = UploadView.parse((await call<unknown>('POST', '/v1/uploads', { fileName: basename(file), byteLength: bytes, sha256 })).body);
      log(`upload: ${made.chunkCount} parts of ${(made.chunkSize / 1024 / 1024).toFixed(1)} MiB`);
      resumeReport.upload.parts = made.chunkCount;
      const handle = await open(file, 'r');
      try {
        const sendPart = async (i: number) => {
          const length = i < made.chunkCount - 1 ? made.chunkSize : bytes - made.chunkSize * (made.chunkCount - 1);
          const buffer = Buffer.alloc(length);
          await handle.read(buffer, 0, length, i * made.chunkSize);
          const response = await fetch(`${api.base}/v1/uploads/${made.id}/parts/${i}`, {
            method: 'PUT', headers: { 'content-type': 'application/octet-stream', accept: 'application/json' }, body: buffer,
          });
          await response.text();
          if (response.status !== 200) throw new Error(`Part ${i} was refused: ${response.status}`);
        };
        // With --resume, every fourth part is "lost" on the first pass, as a dropped connection would lose it.
        const held = (i: number) => resume && made.chunkCount > 1 && i % 4 === 1;
        for (let i = 0; i < made.chunkCount; i++) if (!held(i)) await sendPart(i);
        if (resume) {
          const early = await call<{ error?: string }>('POST', `/v1/uploads/${made.id}/complete`, {}, [202, 409]);
          resumeReport.upload.refusedWhileMissing = early.status === 409 && early.body.error === 'upload_incomplete';
          const seen = UploadView.parse((await call<unknown>('GET', `/v1/uploads/${made.id}`)).body);
          const missing = Array.from({ length: made.chunkCount }, (_, i) => i).filter(i => !seen.received.includes(i));
          resumeReport.upload.heldBack = missing.length;
          for (const i of missing) await sendPart(i);
          resumeReport.upload.sentAgain = missing.length;
        }
      } finally {
        await handle.close();
      }
      return UploadView.parse((await call<unknown>('POST', `/v1/uploads/${made.id}/complete`, {})).body);
    });
    await timed('assemble', async () => {
      const job = await waitForJob(uploaded.jobId!);
      noteJob(job);
      const done = UploadView.parse((await call<unknown>('GET', `/v1/uploads/${uploaded.id}`)).body);
      if (done.status !== 'complete') throw new Error(`The upload ended ${done.status}: ${done.error ?? ''}`);
    });
    log(`upload complete after ${((performance.now() - runStarted) / 1000).toFixed(1)} s`);

    // ----- read --------------------------------------------------------------------------------------------------
    const batch = await timed('read', async () => {
      const started = ImportBatchView.parse((await call<unknown>('POST', '/v1/import-batches', { uploadIds: [uploaded.id] })).body);
      let said = '';
      const job = await waitForJob(started.readJobId!, async j => {
        if (j.progress.message && j.progress.message !== said) log(`read: ${(said = j.progress.message)}`);
      });
      noteJob(job);
      return ImportBatchView.parse((await call<unknown>('GET', `/v1/import-batches/${started.id}`)).body);
    });
    if (batch.status !== 'ready') throw new Error(`The batch was not read: ${batch.error ?? batch.status}`);
    log(`read: ${batch.counts.conversations} conversations, ${batch.counts.unreadable} unreadable`);
    if (batch.counts.unreadable) refused.push(`${batch.counts.unreadable} conversations could not be read: ${batch.problems.slice(0, 3).map(p => p.reason).join('; ')}`);
    if (generated && batch.counts.conversations !== generated.conversations) {
      refused.push(`${generated.conversations} conversations were written, ${batch.counts.conversations} were listed`);
    }

    // ----- decide and import -------------------------------------------------------------------------------------
    await timed('decide', () => call('POST', `/v1/import-batches/${batch.id}/decisions`, { decision: 'bring_in', filter: { kind: 'conversation' } }));
    const queued = await timed('import', async () =>
      (await call<{ jobId: string; queued: number }>('POST', `/v1/import-batches/${batch.id}/import`, {})).body);
    resumeReport.import.of = queued.queued;
    let killed = false;
    let restartedAt = 0;
    let attemptsBefore = 0;
    let lastLogged = 0;
    const imported = await timed('import', () => waitForJob(queued.jobId, async job => {
      const done = job.progress.done ?? 0;
      if (Math.abs(done - lastLogged) >= Math.max(1, Math.floor(queued.queued / 10))) {
        lastLogged = done;
        log(`import: ${done} of ${job.progress.total ?? queued.queued}${job.attempts > 1 ? ` (attempt ${job.attempts})` : ''}`);
      }
      if (resume === true && !killed && done >= Math.ceil(queued.queued * 0.4)) {
        // The API dies part-way: no shutdown, no hand-back. Its job keeps its lease until the lease runs out.
        killed = true;
        attemptsBefore = job.attempts;
        resumeReport.import.killedAfterItems = done;
        log(`resume: killing the API after ${done} of ${queued.queued} items`);
        api.child.kill('SIGKILL');
        await api.exited;
        await timed('restart', async () => {
          api = await startApi();
        });
        restartedAt = performance.now();
        stage = 'import';
      }
      // The restarted API claims the job again once its lease has run out: one more attempt, on the items still queued.
      if (killed && restartedAt && resumeReport.import.resumedAfterMs === null && job.attempts > attemptsBefore && job.status === 'running') {
        resumeReport.import.resumedAfterMs = Math.round(performance.now() - restartedAt);
        log(`resume: the job moved on ${(resumeReport.import.resumedAfterMs / 1000).toFixed(1)} s after the restart`);
      }
    }));
    noteJob(imported);
    resumeReport.import.jobAttempts = imported.attempts;
    const totalMs = performance.now() - runStarted;

    // ----- after ------------------------------------------------------------------------------------------------
    stage = 'idle';
    await sleep(Math.max(1_000, sampleMs * 4));
    const gcSample = new Promise<Sample | null>(resolve => {
      const before = samples.length;
      const check = setInterval(() => {
        const found = samples.slice(before).find(s => s.gc);
        if (found) { clearInterval(check); resolve(found); }
      }, 50);
      setTimeout(() => { clearInterval(check); resolve(null); }, 10_000);
    });
    api.child.send({ type: 'gc' } satisfies ProbeCommand);
    const afterGc = await gcSample;

    const finalBatch = ImportBatchView.parse((await call<unknown>('GET', `/v1/import-batches/${batch.id}`)).body);
    const count = async (query: string) => Number((await db.pool.query<{ n: string }>(query)).rows[0]!.n);
    const failedItems = await db.pool.query<{ reason: string }>(
      `SELECT coalesce(import_error, '') AS reason FROM import_item WHERE batch_id = $1 AND import_status = 'failed' LIMIT 5`, [batch.id]);
    for (const row of failedItems.rows) refused.push(`an item failed to import: ${row.reason.slice(0, 300)}`);
    const unchanged = imported.result && typeof imported.result.unchanged === 'number' ? imported.result.unchanged : 0;
    resumeReport.import.sourcesWithSameOrigin = await count(
      'SELECT count(*) AS n FROM (SELECT origin_key FROM source WHERE origin_key IS NOT NULL GROUP BY origin_key HAVING count(*) > 1) d');

    const results: BigImportReport['results'] = {
      conversations: finalBatch.counts.conversations, documents: finalBatch.counts.documents, unreadable: finalBatch.counts.unreadable,
      notRead: finalBatch.notRead.map(n => ({ kind: n.kind, count: n.count })), problems: finalBatch.problems.length,
      imported: finalBatch.progress.imported, failed: finalBatch.progress.failed, unchanged,
      sources: await count('SELECT count(*) AS n FROM source'), revisions: await count('SELECT count(*) AS n FROM source_revision'),
      passages: await count('SELECT count(*) AS n FROM source_passage'), arrivals: await count('SELECT count(*) AS n FROM source_arrival'),
      storedTextBytes: await count('SELECT coalesce(sum(byte_length), 0) AS n FROM source_revision'),
      databaseBytes: await count('SELECT pg_database_size(current_database()) AS n'),
    };

    const live = samples.filter(s => !s.gc);
    const peakRss = Math.max(0, ...samples.map(s => Math.max(s.maxRss, s.rss)));
    const failures: string[] = [];
    if (peakRss > TARGET_MAX_RSS_BYTES) failures.push(`peak RSS ${(peakRss / 1e6).toFixed(0)} MB is above ${TARGET_MAX_RSS_BYTES / 1e6} MB`);
    if (results.imported !== results.conversations || results.failed) failures.push(`${results.imported} of ${results.conversations} conversations imported, ${results.failed} failed`);
    if (results.sources !== results.conversations) failures.push(`${results.sources} sources for ${results.conversations} conversations`);
    if (refused.length) failures.push('something was refused (see Refused)');
    if (resume) {
      if (resumeReport.upload.parts > 1 && !resumeReport.upload.refusedWhileMissing) failures.push('the upload was completed while parts were missing');
      if (resume === true && !killed) failures.push('the import finished before the API could be stopped part-way');
      if (killed && resumeReport.import.resumedAfterMs === null) failures.push('the import did not move on after the API was restarted');
      if (resumeReport.import.sourcesWithSameOrigin) failures.push(`${resumeReport.import.sourcesWithSameOrigin} conversations were imported twice`);
    }
    const scale = generated ? { conversations: generated.conversations, mb: generated.jsonBytes / 1e6 } : { conversations: results.conversations, mb: bytes / 1e6 };
    const atSize = scale.conversations >= TARGET_CONVERSATIONS && scale.mb >= TARGET_MB * 0.9;

    const first = samples.filter(s => s.stage === 'start');
    const ctx = async (query: string) => String(Object.values((await db.pool.query(query)).rows[0] ?? {})[0] ?? '');
    return {
      target: { conversations: TARGET_CONVERSATIONS, mb: TARGET_MB, maxRssBytes: TARGET_MAX_RSS_BYTES, atSize, met: atSize && !failures.length },
      failures,
      file: { name: basename(file), bytes, sha256, generated },
      stages: STAGES.filter(s => stageMs.has(s) || live.some(x => x.stage === s)).map(s => ({
        stage: s, ms: Math.round(stageMs.get(s) ?? 0), memory: memoryStats(live.filter(x => x.stage === s)),
      })),
      jobs,
      totalMs: Math.round(totalMs),
      memory: {
        peakRss,
        sampled: {
          rss: Math.max(0, ...live.map(s => s.rss)), heapUsed: Math.max(0, ...live.map(s => s.heapUsed)), heapTotal: Math.max(0, ...live.map(s => s.heapTotal)),
          external: Math.max(0, ...live.map(s => s.external)), arrayBuffers: Math.max(0, ...live.map(s => s.arrayBuffers)),
        },
        idleRss: median(first.map(s => s.rss)),
        afterImportGcRss: afterGc?.rss ?? null,
        afterImportGcHeapUsed: afterGc?.heapUsed ?? null,
        heapLimit: api.heapLimit,
      },
      results,
      refused,
      resume: resume ? resumeReport : null,
      context: {
        node: api.node, platform: platform(), logicalCpus: cpus().length, memoryGb: Math.round(totalmem() / 1e9), sampleMs,
        heapLimitMb: Math.round(api.heapLimit / 1e6), maxOldSpaceMb: heapMb ?? 'default', apiProcesses: children.length,
        postgres: await ctx('SHOW server_version'), sharedBuffers: await ctx('SHOW shared_buffers'), workMem: await ctx('SHOW work_mem'),
      },
    };
  } finally {
    for (const api of children) {
      if (api.child.exitCode === null && api.child.signalCode === null) {
        if (api.child.connected) api.child.send({ type: 'stop' } satisfies ProbeCommand);
        await Promise.race([api.exited, sleep(15_000)]);
        if (api.child.exitCode === null && api.child.signalCode === null) api.child.kill('SIGKILL');
      }
    }
    await db.close();
    rmSync(work, { recursive: true, force: true });
  }
}

const mb = (n: number | null) => (n === null ? 'n/a' : `${(n / 1e6).toFixed(0)} MB`);

/** A plain-text summary of a report. */
export function formatReport(r: BigImportReport): string {
  const g = r.file.generated;
  const lines = [
    `File: ${r.file.name}, ${(r.file.bytes / 1e6).toFixed(1)} MB${g ? ` (${g.kind}, ${g.conversations} conversations, ${g.messages} messages, conversations.json ${(g.jsonBytes / 1e6).toFixed(1)} MB, largest conversation ${(g.largestJsonBytes / 1e6).toFixed(1)} MB, seed ${g.seed})` : ''}`,
    `Context: ${Object.entries(r.context).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    `Result: ${r.results.conversations} conversations listed, ${r.results.imported} imported (${r.results.unchanged} unchanged), ${r.results.failed} failed, `
      + `${r.results.unreadable} unreadable; ${r.results.sources} sources, ${r.results.revisions} revisions, ${r.results.passages} passages, `
      + `${(r.results.storedTextBytes / 1e6).toFixed(1)} MB of text, database ${(r.results.databaseBytes / 1e6).toFixed(0)} MB`,
    `Not read: ${r.results.notRead.map(n => `${n.count} ${n.kind}`).join('; ') || 'nothing'}`,
    `Time: ${(r.totalMs / 1000).toFixed(1)} s from the first part sent to the import finished`,
    ...r.stages.map(s => `  ${s.stage.padEnd(9)} ${(s.ms / 1000).toFixed(1).padStart(8)} s   `
      + (s.memory ? `RSS max ${mb(s.memory.rss.max)} median ${mb(s.memory.rss.median)}, heap used max ${mb(s.memory.heapUsed.max)} median ${mb(s.memory.heapUsed.median)}, `
        + `external max ${mb(s.memory.external.max)}, array buffers max ${mb(s.memory.arrayBuffers.max)}; API CPU ${s.memory.cpuSeconds} s (${s.memory.samples} samples)` : 'no samples')),
    `Jobs: ${Object.entries(r.jobs).map(([k, j]) => `${k} ${j.ms === null ? 'n/a' : `${(j.ms / 1000).toFixed(1)} s`} (${j.attempts} attempt${j.attempts === 1 ? '' : 's'})`).join(', ')}`,
    `Memory: peak RSS ${mb(r.memory.peakRss)} (operating system), sampled max RSS ${mb(r.memory.sampled.rss)}, heap used ${mb(r.memory.sampled.heapUsed)}, `
      + `heap total ${mb(r.memory.sampled.heapTotal)}, external ${mb(r.memory.sampled.external)}, array buffers ${mb(r.memory.sampled.arrayBuffers)}; `
      + `idle before ${mb(r.memory.idleRss)}, after the import and a garbage collection ${mb(r.memory.afterImportGcRss)} RSS, ${mb(r.memory.afterImportGcHeapUsed)} heap used`,
    ...(r.resume ? [
      `Resume: upload ${r.resume.upload.heldBack} of ${r.resume.upload.parts} parts held back, completing refused while missing: ${r.resume.upload.refusedWhileMissing}, sent again ${r.resume.upload.sentAgain}; `
        + `import: API killed after ${r.resume.import.killedAfterItems} of ${r.resume.import.of} items, moved on ${r.resume.import.resumedAfterMs === null ? 'never' : `${(r.resume.import.resumedAfterMs / 1000).toFixed(1)} s`} after the restart, `
        + `job attempts ${r.resume.import.jobAttempts}, conversations imported twice ${r.resume.import.sourcesWithSameOrigin}`,
    ] : []),
    ...(r.refused.length ? ['Refused:', ...r.refused.map(x => `  ${x}`)] : []),
    ...(r.failures.length ? ['Failures:', ...r.failures.map(x => `  ${x}`)] : []),
    `Target: ${r.target.conversations} conversations, about ${r.target.mb} MB, peak RSS ≤ ${r.target.maxRssBytes / 1e6} MB: ${r.target.met ? 'MET' : r.target.atSize ? 'MISSED' : `not at the target's size${r.failures.length ? ', with failures' : ', no failure'}`}`,
  ];
  return lines.join('\n');
}

export function bigImportOptionsFrom(args: string[]): Omit<BigImportOptions, 'log'> & { out: string | null } {
  const value = (name: string, fallback: string) => {
    const at = args.indexOf(name);
    if (at === -1) return fallback;
    const v = args[at + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${name} needs a value`);
    return v;
  };
  const known = ['--file', '--conversations', '--mb', '--seed', '--kind', '--store', '--port', '--sample-ms', '--resume', '--heap-mb', '--chunk-bytes', '--out'];
  for (const arg of args) if (arg.startsWith('--') && !known.includes(arg)) throw new Error(`Unknown option ${arg}`);
  const file = value('--file', '');
  const heap = value('--heap-mb', '');
  const chunk = value('--chunk-bytes', '');
  return {
    ...(file ? { file } : {
      archive: {
        conversations: Number(value('--conversations', String(TARGET_CONVERSATIONS))), mb: Number(value('--mb', String(TARGET_MB))),
        seed: value('--seed', 'poii'), kind: value('--kind', 'chatgpt') as ArchiveKind, store: args.includes('--store'),
      },
    }),
    port: Number(value('--port', '4984')), sampleMs: Number(value('--sample-ms', '250')), resume: args.includes('--resume'),
    ...(heap ? { heapMb: Number(heap) } : {}), ...(chunk ? { chunkBytes: Number(chunk) } : {}), out: value('--out', '') || null,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error('Missing DATABASE_URL');
    const { out, ...options } = bigImportOptionsFrom(process.argv.slice(2));
    const began = Date.now();
    const report = await measureBigImport(databaseUrl, { ...options, log: line => console.info(`[${((Date.now() - began) / 1000).toFixed(0).padStart(5)} s] ${line}`) });
    if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    console.info(formatReport(report));
    process.exitCode = report.failures.length ? 1 : 0;
  } catch (error) {
    console.error(JSON.stringify({ event: 'big.import.error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
