// ADR-0028: all-MiniLM-L6-v2 on POII's own server, in a child process (meaning/child-main.ts). Text never leaves the server.
// The child is started like the file-reading child (ADR-0025 §8): an empty environment, Node's permission model with only
// its code, the runtime's and the model's files readable, the lowest CPU priority, and on Linux first in line for the
// out-of-memory killer, so that a full container ends the model and not the API.
import { spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setPriority } from 'node:os';
import { fileURLToPath } from 'node:url';
import { packageDirs } from '../file-reading/run-child.js';
import type { ChildMessage, EmbedRequest } from '../meaning/child-main.js';
import { ensureModelFiles, MINILM, type ModelRelease } from '../meaning/model-files.js';
import { EmbeddingUnavailable, type EmbeddingPort } from '../ports/embedding.js';

const FROM_SOURCE = import.meta.url.endsWith('.ts');
const CODE_DIR = fileURLToPath(new URL('../meaning/', import.meta.url));
const SOURCE_HOOKS = new URL('../file-reading/source-hooks.mjs', import.meta.url);
const START_TIMEOUT_MS = 60_000;
/** One batch of stored text that takes longer than this has hung: the child is ended and started again. */
const EMBED_TIMEOUT_MS = 5 * 60_000;

interface Waiting {
  resolve: (vectors: Float32Array[][]) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class LocalMiniLmEmbedding implements EmbeddingPort {
  readonly model = 'all-MiniLM-L6-v2/1';
  private child: ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  private readonly waiting = new Map<number, Waiting>();
  private readonly closing = new AbortController();
  private lastId = 0;

  constructor(
    private readonly storageDir: string,
    private readonly log: (event: Record<string, unknown>) => void = event => console.info(JSON.stringify(event)),
    private readonly release: ModelRelease = MINILM,
  ) {}

  start(): Promise<void> {
    if (this.closing.signal.aborted) return Promise.reject(new EmbeddingUnavailable('closed'));
    if (this.child) return Promise.resolve();
    this.starting ??= this.launch().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async launch(): Promise<void> {
    const dir = await ensureModelFiles(this.storageDir, this.release, this.log, this.closing.signal);
    this.closing.signal.throwIfAborted();
    const readable = [CODE_DIR, dir, ...packageDirs(['onnxruntime-web']), ...(FROM_SOURCE ? [fileURLToPath(SOURCE_HOOKS)] : [])];
    const child = spawn(process.execPath, [
      '--permission', ...readable.map(path => `--allow-fs-read=${path}`), '--max-old-space-size=256',
      ...(FROM_SOURCE ? ['--import', SOURCE_HOOKS.href] : []),
      fileURLToPath(new URL(FROM_SOURCE ? '../meaning/child-main.ts' : '../meaning/child-main.js', import.meta.url)), dir,
    ], { env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced', windowsHide: true });
    if (child.pid !== undefined) {
      try {
        setPriority(child.pid, 19);
        if (process.platform === 'linux') writeFileSync(`/proc/${child.pid}/oom_score_adj`, '1000');
      } catch {
        // Only a preference: the child works without it.
      }
    }
    await new Promise<void>((resolve, reject) => {
      const fail = () => {
        clearTimeout(timer);
        child.kill('SIGKILL');
        reject(new EmbeddingUnavailable('start_failed'));
      };
      const timer = setTimeout(fail, START_TIMEOUT_MS);
      this.closing.signal.addEventListener('abort', fail, { once: true });
      child.once('error', fail);
      child.once('exit', fail);
      child.once('message', () => {
        clearTimeout(timer);
        this.closing.signal.removeEventListener('abort', fail);
        child.off('error', fail).off('exit', fail);
        resolve();
      });
    });
    child.on('message', (message: ChildMessage) => this.answered(message));
    child.on('error', () => this.gone(child));
    child.on('exit', () => this.gone(child));
    // The child never keeps the API from ending.
    child.unref();
    child.channel?.unref();
    this.child = child;
    this.log({ event: 'meaning.model.started', model: this.model });
  }

  private answered(message: ChildMessage): void {
    if (!('id' in message)) return;
    const waiting = this.waiting.get(message.id);
    if (!waiting) return;
    this.waiting.delete(message.id);
    clearTimeout(waiting.timer);
    if ('failed' in message) waiting.reject(new Error('The meaning model could not read a text'));
    else waiting.resolve(message.vectors);
  }

  private gone(child: ChildProcess): void {
    if (this.child !== child) return;
    this.child = null;
    for (const waiting of this.waiting.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(new EmbeddingUnavailable('stopped'));
    }
    this.waiting.clear();
    if (!this.closing.signal.aborted) this.log({ event: 'meaning.model.stopped', exitCode: child.exitCode, signal: child.signalCode });
  }

  private ask(texts: string[], query: boolean, timeoutMs: number, onTimeout?: () => void): Promise<Float32Array[][]> {
    const { child } = this;
    if (!child) return Promise.reject(new EmbeddingUnavailable('not_started'));
    const request: EmbedRequest = { id: ++this.lastId, texts, query };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(request.id);
        reject(new EmbeddingUnavailable('timeout'));
        onTimeout?.();
      }, timeoutMs);
      this.waiting.set(request.id, { resolve, reject, timer });
      child.send(request, error => {
        if (error) this.gone(child);
      });
    });
  }

  async embed(texts: readonly string[]): Promise<Float32Array[][]> {
    if (!texts.length) return [];
    await this.start();
    const { child } = this;
    return this.ask([...texts], false, EMBED_TIMEOUT_MS, () => child?.kill('SIGKILL'));
  }

  async embedQuery(text: string, timeoutMs: number): Promise<Float32Array> {
    return (await this.ask([text], true, timeoutMs))[0]![0]!;
  }

  async close(): Promise<void> {
    this.closing.abort(new EmbeddingUnavailable('closed'));
    this.child?.kill('SIGKILL');
    await this.starting?.catch(() => undefined);
  }
}
