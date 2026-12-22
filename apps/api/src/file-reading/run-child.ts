// ADR-0025 §8: the API side of reading one file nobody can vouch for. It starts one short-lived child process for the
// file, gives it the bytes, watches it and kills it, reads its answer within limits and checks it before anything is
// stored. Reading is a job (ADR-0017), never part of a request; the job runner runs one job at a time, so one child at
// a time.
//
// The child starts:
// - with an empty environment (no database address, no keys, no settings);
// - under Node's permission model: it may read its own code (this directory, or another a test names) and the packages
//   its extractor names, and nothing else; it may write nothing and start no process, worker or native add-on. It reads
//   the file from its standard input, so it needs no access to storage at all;
// - with code generation from strings switched off and a heap limit (`heapMb`);
// - on Linux, under a kernel limit on the private memory it may commit (`dataMb`, RLIMIT_DATA): /bin/sh runs
//   limit-data.sh, which sets it and then becomes Node through `env -i` (a shell exports variables of its own, such as
//   PWD and SHLVL), so that one large allocation fails inside the child instead of filling the container. On Linux the
//   limit is never left out: without that script, /bin/sh or /usr/bin/env, reading is POII's own failure;
// - at the lowest CPU priority, and, on Linux, first in line for the kernel's out-of-memory killer (oom_score_adj 1000,
//   which a process may always raise for its own user's processes).
// While it runs, the API looks at its resident memory every `watchMs` (Linux, /proc) and kills it past `rssMb`, and
// kills it at `timeMs`. Its output is cut off past `maxMapBytes` of header or three bytes per allowed character of text.
// The file's bytes go to the child only once it has said it is ready (child-host.ts, READY): locked down, its
// extractor loaded. Its answer is checked (answer.ts). Then the child is gone: this returns only after it has exited.
//
// What comes back is always a state for the file, never an error's text: a passed limit makes it `too_large` or
// `stopped`, a crash `stopped`, a malformed answer `damaged`. Only POII's own failure throws FileReadingUnavailable,
// which a job may retry: the child could not be started, or it ended before it was ready (its extractor did not load,
// or Node could not start under its limits), so it never saw the file.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { setPriority } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AnswerReader, BadAnswer } from './answer.js';
import { EXIT_OWN_FAILURE, READY, type ChildArguments } from './child-host.js';
import { notRead, tooLarge, type Extraction, type ExtractorInfo } from './extractor.js';
import { extractLimits, type ReadingLimits } from './limits.js';

const MB = 1024 * 1024;
const READY_BYTES = Buffer.from(READY, 'utf8');

/** Why the API stopped the child, or how it ended without an answer. Codes only; for logs and tests. */
export type ChildFailure = 'input_limit' | 'time_limit' | 'memory_limit' | 'output_limit' | 'crashed' | 'bad_answer';

export interface ChildStats {
  /** The child's process id, gone by the time this is returned. */
  pid: number | null;
  elapsedMs: number;
  /** The highest resident memory the watcher saw, in bytes; null where it cannot look (not Linux). */
  peakRssBytes: number | null;
  exitCode: number | null;
  signal: string | null;
  /** True when the watcher could read the child's resident memory. */
  memoryWatched: boolean;
  /** True when the kernel limit on the child's private memory was set. */
  dataLimited: boolean;
  /** True when the child runs at the lowest CPU priority. */
  lowPriority: boolean;
  /** True when the child is first in line for the out-of-memory killer. */
  oomFirst: boolean;
}

export interface ChildReading {
  extractor: ExtractorInfo;
  extraction: Extraction;
  /** Null when the child answered and its answer passed every check. */
  failure: ChildFailure | null;
  /** With `bad_answer`: the check that refused it (answer.ts codes). */
  answerProblem: string | null;
  /** Null when no child was started (the file was too large to give it). */
  stats: ChildStats | null;
}

/** POII could not read the file for a reason of its own; the file is not at fault and a retry may work. */
export class FileReadingUnavailable extends Error {
  readonly code = 'file_reading_unavailable';

  /**
   * spawn_failed, child_own_failure (the child's own exit code), child_start_failed (any other end before READY) or
   * no_data_limit (on Linux, what sets the kernel limit is missing, so no child was started).
   */
  readonly detail: string;

  constructor(detail: string) {
    super(`The reading child could not do its work (${detail})`);
    this.name = 'FileReadingUnavailable';
    this.detail = detail;
  }
}

/** The program a child runs: its entry, and the directories it may read. Tests name their own. */
export interface ChildProgram {
  entry: URL;
  readable: URL[];
}

export interface ReadInChildOptions {
  /** The registered extractor to run (registry.ts); the child is given its name. */
  extractor: ExtractorInfo;
  /** The original's bytes, whole or as they are read from storage. */
  input: Uint8Array | AsyncIterable<Uint8Array>;
  /** The original's size as recorded. A larger file is too large before any child starts. */
  inputBytes: number;
  limits: ReadingLimits;
  /** Aborting kills the child; the promise then rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Tests only: another program than this directory's child-main. */
  program?: ChildProgram;
  /** Tests only: another script than LIMIT_DATA_SCRIPT (a missing one proves that reading then fails on Linux). */
  dataLimitScript?: URL;
}

/** True when this module runs from its TypeScript source (development, tests) rather than from dist/. */
const FROM_SOURCE = import.meta.url.endsWith('.ts');
const HERE = new URL('./', import.meta.url);
/** The directory of the child's own code: any program a test names must let its child read it. */
export const CHILD_CODE_DIR: URL = HERE;
const SOURCE_HOOKS = new URL('./source-hooks.mjs', import.meta.url);
/**
 * On Linux the child starts through this script, which sets its kernel limit on private memory and then becomes Node
 * with an empty environment (the script says how). /bin/sh runs it as a file, never through `sh -c`, so no value given
 * to it can become shell code. It sits next to this module in the source and in dist/ (the build copies it there).
 */
export const LIMIT_DATA_SCRIPT: URL = new URL('./limit-data.sh', import.meta.url);

/** How a child is started: the program, its arguments, and whether the kernel limit on its private memory is set. */
export interface ChildCommand {
  command: string;
  args: string[];
  dataLimited: boolean;
}

/**
 * On Linux `/bin/sh limit-data.sh <kilobytes> <node> <node arguments>`; elsewhere Node itself, with no kernel limit.
 * On Linux the limit is never left out: without the script, /bin/sh or /usr/bin/env this throws FileReadingUnavailable
 * (`no_data_limit`) before any child starts, so a broken image shows at its first file instead of reading files
 * without the limit.
 */
export function childCommand(nodeArguments: readonly string[], dataMb: number, platform: NodeJS.Platform = process.platform, script: URL = LIMIT_DATA_SCRIPT): ChildCommand {
  if (platform !== 'linux') return { command: process.execPath, args: [...nodeArguments], dataLimited: false };
  const scriptPath = fileURLToPath(script);
  if (![scriptPath, '/bin/sh', '/usr/bin/env'].every(path => existsSync(path))) throw new FileReadingUnavailable('no_data_limit');
  return { command: '/bin/sh', args: [scriptPath, String(dataMb * 1024), process.execPath, ...nodeArguments], dataLimited: true };
}

/** Where Node finds a package from `fromDir` (`link`, often a link), and where it really lives (`real`). */
function packageDir(name: string, fromDir: string): { link: string; real: string } | null {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', ...name.split('/'));
    if (existsSync(join(candidate, 'package.json'))) return { link: candidate, real: realpathSync(candidate) };
    if (dirname(dir) === dir) return null;
  }
}

/**
 * The directories of the named packages and of every package they depend on: where Node finds each (it reads the
 * package's manifest there) and where it really lives (it reads the code there), as the permission model needs both.
 */
export function packageDirs(names: readonly string[], fromDir = fileURLToPath(HERE)): string[] {
  const found = new Set<string>();
  const visited = new Set<string>();
  const visit = (name: string, from: string) => {
    const dir = packageDir(name, from);
    if (!dir) return;
    found.add(dir.link);
    if (visited.has(dir.real)) return;
    visited.add(dir.real);
    found.add(dir.real);
    const manifest = JSON.parse(readFileSync(join(dir.real, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    for (const dependency of Object.keys(manifest.dependencies ?? {})) visit(dependency, dir.real);
  };
  for (const name of names) visit(name, fromDir);
  return [...found].sort();
}

/** The program for a registered extractor: this directory's child entry, and the packages the extractor names. */
export function defaultProgram(extractor: ExtractorInfo): ChildProgram {
  return {
    entry: new URL(FROM_SOURCE ? './child-main.ts' : './child-main.js', import.meta.url),
    readable: [HERE, ...packageDirs(Object.keys(extractor.libraries)).map(dir => pathToFileURL(`${dir}/`))],
  };
}

/** Resident memory of a process in bytes, from /proc (Linux); null where it cannot be read. */
function residentBytes(pid: number): number | null {
  try {
    const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return match ? Number(match[1]) * 1024 : null;
  } catch {
    return null;
  }
}

/** What a failure means for the file (ADR-0025 §1). */
function failedExtraction(failure: ChildFailure, limits: ReadingLimits, passed: 'maxMapBytes' | 'maxTextChars' | null, inputBytes: number): Extraction {
  switch (failure) {
    case 'input_limit':
      return tooLarge({ name: 'maxInputBytes', allowed: limits.maxInputBytes, found: inputBytes });
    case 'output_limit':
      return passed === 'maxMapBytes'
        ? tooLarge({ name: 'maxMapBytes', allowed: limits.maxMapBytes, found: null })
        : tooLarge({ name: 'maxTextChars', allowed: limits.maxTextChars, found: null });
    case 'bad_answer':
      return notRead('damaged');
    default:
      return notRead('stopped');
  }
}

/** Reads one file in a child process. See the top of this file. */
export async function readInChild(options: ReadInChildOptions): Promise<ChildReading> {
  const { extractor, limits, signal } = options;
  const info: ExtractorInfo = { name: extractor.name, version: extractor.version, libraries: { ...extractor.libraries } };
  signal?.throwIfAborted();
  if (options.inputBytes > limits.maxInputBytes) {
    return { extractor: info, extraction: failedExtraction('input_limit', limits, null, options.inputBytes), failure: 'input_limit', answerProblem: null, stats: null };
  }

  const program = options.program ?? defaultProgram(info);
  const childArguments: ChildArguments = { ...extractLimits(limits), maxInputBytes: limits.maxInputBytes };
  const fromSource = program.entry.pathname.endsWith('.ts');
  const readable = [...program.readable, ...(fromSource ? [SOURCE_HOOKS] : [])];
  const nodeArguments = [
    '--permission',
    ...readable.map(url => `--allow-fs-read=${fileURLToPath(url)}`),
    '--disallow-code-generation-from-strings',
    `--max-old-space-size=${limits.heapMb}`,
    ...(fromSource ? ['--import', SOURCE_HOOKS.href] : []),
    fileURLToPath(program.entry),
    info.name,
    JSON.stringify(childArguments),
  ];
  const { command, args, dataLimited } = childCommand(nodeArguments, limits.dataMb, process.platform, options.dataLimitScript);
  const child = spawn(command, args, { env: {}, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });

  const started = performance.now();
  let failure: ChildFailure | null = null;
  let answerProblem: string | null = null;
  let spawnError: Error | null = null;
  let peakRssBytes: number | null = null;
  let memoryWatched = false;
  let lowPriority = false;
  let oomFirst = false;
  const reader = new AnswerReader({ maxMapBytes: limits.maxMapBytes, maxTextChars: limits.maxTextChars });

  const stop = (why: ChildFailure) => {
    if (failure === null) failure = why;
    child.kill('SIGKILL');
  };

  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
    child.once('close', (code, exitSignal) => resolve({ code, signal: exitSignal }));
    // A child that never started has nothing to close.
    child.once('error', error => {
      spawnError = error;
      if (child.pid === undefined) resolve({ code: null, signal: null });
    });
  });

  const pid = child.pid;
  let timer: NodeJS.Timeout | undefined;
  let watcher: NodeJS.Timeout | undefined;
  const onAbort = () => child.kill('SIGKILL');
  if (pid !== undefined) {
    try {
      setPriority(pid, 19);
      lowPriority = true;
    } catch {
      lowPriority = false;
    }
    if (process.platform === 'linux') {
      try {
        writeFileSync(`/proc/${pid}/oom_score_adj`, '1000');
        oomFirst = readFileSync(`/proc/${pid}/oom_score_adj`, 'utf8').trim() === '1000';
      } catch {
        oomFirst = false;
      }
      const watch = () => {
        const rss = residentBytes(pid);
        if (rss === null) return;
        memoryWatched = true;
        peakRssBytes = Math.max(peakRssBytes ?? 0, rss);
        if (rss > limits.rssMb * MB) stop('memory_limit');
      };
      watch();
      watcher = setInterval(watch, limits.watchMs);
    }
    timer = setTimeout(() => stop('time_limit'), limits.timeMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  }
  child.once('exit', () => {
    clearTimeout(timer);
    clearInterval(watcher);
  });

  // Until the child has said READY, nothing of the file is sent and anything else it writes means it is not well.
  let ready = false;
  let notReady = false;
  let greeting = Buffer.alloc(0);
  child.stdout.on('data', (data: Buffer) => {
    if (failure !== null || notReady) return;
    let chunk = data;
    if (!ready) {
      const wanted = READY_BYTES.length - greeting.length;
      greeting = Buffer.concat([greeting, chunk.subarray(0, wanted)]);
      chunk = chunk.subarray(wanted);
      if (!READY_BYTES.subarray(0, greeting.length).equals(greeting)) {
        notReady = true;
        child.kill('SIGKILL');
        return;
      }
      if (greeting.length < READY_BYTES.length) return;
      ready = true;
      feed();
      if (chunk.length === 0) return;
    }
    try {
      if (reader.push(chunk) === 'over') stop('output_limit');
    } catch (error) {
      answerProblem = error instanceof BadAnswer ? error.code : 'unreadable';
      stop('bad_answer');
    }
  });

  // The bytes go in as fast as the child reads them; past the limit the child is stopped. A child that ends before
  // reading them all is not an error here: how it ended says what happened.
  child.stdin.on('error', () => undefined);
  const source = options.input instanceof Uint8Array ? [options.input] : options.input;
  let sent = 0;
  const counted = async function* () {
    for await (const chunk of source) {
      sent += chunk.length;
      if (sent > limits.maxInputBytes) {
        stop('input_limit');
        return;
      }
      yield chunk;
    }
  };
  let feeding: Promise<void> = Promise.resolve();
  const feed = () => {
    feeding = pipeline(Readable.from(counted()), child.stdin as Writable).catch(() => undefined);
  };

  const ended = await closed;
  await feeding;
  clearTimeout(timer);
  clearInterval(watcher);
  signal?.removeEventListener('abort', onAbort);
  if (signal?.aborted) throw signal.reason;
  if (spawnError !== null || pid === undefined) throw new FileReadingUnavailable('spawn_failed');
  if (!ready) throw new FileReadingUnavailable(failure === null && ended.code === EXIT_OWN_FAILURE ? 'child_own_failure' : 'child_start_failed');

  if (failure === null && (ended.code !== 0 || ended.signal !== null)) failure = 'crashed';
  let extraction: Extraction | null = null;
  if (failure === null) {
    try {
      extraction = reader.finish();
    } catch (error) {
      answerProblem = error instanceof BadAnswer ? error.code : 'unreadable';
      failure = 'bad_answer';
    }
  }
  const stats: ChildStats = {
    pid: pid ?? null,
    elapsedMs: Math.round(performance.now() - started), peakRssBytes, exitCode: ended.code, signal: ended.signal, memoryWatched,
    dataLimited, lowPriority, oomFirst,
  };
  return {
    extractor: info,
    extraction: extraction ?? failedExtraction(failure!, limits, reader.passed, Math.max(sent, options.inputBytes)),
    failure,
    answerProblem,
    stats,
  };
}
