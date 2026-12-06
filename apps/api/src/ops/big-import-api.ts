// ADR-0015 target "Big import": the API process ops/big-import.ts measures. It starts the API exactly as main.ts does
// (the same modules, body parsers, job runner and error reporting), except that it listens on 127.0.0.1 only and, when
// started by big-import with an IPC channel, sends its own memory (process.memoryUsage() and the operating system's
// peak resident size) every POII_BIG_IMPORT_SAMPLE_MS milliseconds. The background indexers main.ts also starts have
// nothing to do on the fresh database a measurement uses, so they are left out. Never started by the API image itself.
import 'reflect-metadata';
import { getHeapStatistics } from 'node:v8';
import { NestFactory } from '@nestjs/core';
import { configureHttpApp, createApp, signInAdapter } from '../app.module.js';
import { config } from '../config.js';
import { ErrorReporter, reportProcessErrors } from '../error-tracking/reporter.js';
import { JobRunner } from '../jobs/job-runner.js';

/** What the measured process sends to big-import. */
export type ProbeMessage =
  | { type: 'ready'; port: number; pid: number; heapLimit: number; node: string }
  | {
    type: 'memory'; at: number; rss: number; heapTotal: number; heapUsed: number; external: number; arrayBuffers: number; maxRss: number;
    /** CPU time this process has used so far (user and system), in microseconds. */
    cpu: number; gc?: boolean;
  };

/** What big-import sends to it. */
export type ProbeCommand = { type: 'stop' } | { type: 'gc' };

const send = (message: ProbeMessage) => process.send?.(message);

function sample(gc = false): ProbeMessage {
  const m = process.memoryUsage();
  const cpu = process.cpuUsage();
  return {
    type: 'memory', at: Date.now(), rss: m.rss, heapTotal: m.heapTotal, heapUsed: m.heapUsed, external: m.external, arrayBuffers: m.arrayBuffers,
    // The operating system's peak for the whole life of the process, in KiB: catches a peak between two samples.
    maxRss: process.resourceUsage().maxRSS * 1024, cpu: cpu.user + cpu.system, ...(gc ? { gc } : {}),
  };
}

const settings = config();
const { module: AppModule, ports, shutdown } = createApp(settings);
const app = await NestFactory.create(AppModule, { logger: ['error', 'warn', 'log'], bodyParser: false });
reportProcessErrors(app.get(ErrorReporter));
configureHttpApp(app, ports);
await signInAdapter(ports)?.ensureReady();
app.enableShutdownHooks();
await app.listen(settings.port, '127.0.0.1');
app.get(JobRunner).start();

const every = Math.max(10, Number(process.env.POII_BIG_IMPORT_SAMPLE_MS ?? 250) || 250);
const timer = setInterval(() => send(sample()), every);
const port = Number(new URL((await app.getUrl()).replace('[::1]', '127.0.0.1')).port);
send({ type: 'ready', port, pid: process.pid, heapLimit: getHeapStatistics().heap_size_limit, node: process.version });
send(sample());

let stopping = false;
async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  await app.close().catch(() => undefined);
  await shutdown().catch(() => undefined);
  process.exit(code);
}

process.on('message', (command: ProbeCommand) => {
  if (command.type === 'stop') void stop(0);
  if (command.type === 'gc') {
    // Started with --expose-gc by big-import: what the process still holds once the import is over.
    (globalThis as { gc?: () => void }).gc?.();
    send(sample(true));
  }
});
// The measurement went away: so does this process, never left running on its own.
process.on('disconnect', () => void stop(1));
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void stop(0));
