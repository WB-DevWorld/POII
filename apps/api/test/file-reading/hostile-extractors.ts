// ADR-0025 §8 and §12 test 4, for the reading child before any file format exists: extractors that behave as a hostile
// file could make a real one behave (exhaust the heap, fill memory outside it, never finish, recurse without end,
// throw with the file's words in the message, try the network, other files, other processes, code from strings), and
// one that behaves well. The reading child runs them under lowered limits (file-reading-child.test.ts) and proves that
// each ends as a state for the file, that the child is gone, and that the API stays well. Test code only: the
// production registry (src/file-reading/registry.ts) never names them. Plain, erasable TypeScript: the child loads this
// with Node's own type stripping.
import { notRead, NOTHING_STATED, type Extraction, type Extractor, type Part } from '../../src/file-reading/extractor.js';
import type { Registry } from '../../src/file-reading/registry.js';

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const WINDOWS_SYSTEM_VARIABLES = [
  'HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'PATH', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR',
];

function extractor(name: string, extract: Extractor['extract'], version = 1): Extractor {
  return { name, version, libraries: {}, mediaTypes: ['text/x-poii-test'], extract };
}

/** Behaves well: the input is UTF-8 text whose pages are separated by a form feed; an empty page holds no text. */
const echo = extractor('test.echo', async bytes => {
  const pages = decode(bytes).split('\f');
  let text = '';
  const parts: Part[] = [];
  pages.forEach((page, i) => {
    if (page === '') {
      parts.push({ kind: 'page', number: i + 1, name: null, level: null, start: text.length, end: text.length, state: 'no_text', lineRuns: null, hidden: false });
      return;
    }
    if (text !== '') text += '\n\n';
    parts.push({ kind: 'page', number: i + 1, name: null, level: null, start: text.length, end: text.length + page.length, state: 'read', lineRuns: null, hidden: false });
    text += page;
  });
  const read = parts.filter(part => part.state === 'read').length;
  if (read === 0) return notRead('no_text', { mediaType: 'text/x-poii-test', parts });
  return {
    state: read === parts.length ? 'read' : 'read_in_part', reason: null, limit: null, mediaType: 'text/x-poii-test', text, parts,
    leftOut: {}, stated: NOTHING_STATED,
  } satisfies Extraction;
});

/** Returns whatever Extraction the input holds as JSON, so a test can send the child's own check any answer. */
const answer = extractor('test.answer', async bytes => JSON.parse(decode(bytes)) as Extraction);

/** Fills the JavaScript heap until V8 gives up. */
const heap = extractor('test.heap', async () => {
  const held: string[][] = [];
  for (;;) held.push(Array.from({ length: 10_000 }, (_, i) => `${i}-${held.length}-${Math.random()}`));
});

/** Fills memory outside the heap, 8 MB at a time, up to the number of MB the input names, then waits. */
const buffers = extractor('test.buffers', async bytes => {
  const mb = Number(decode(bytes));
  const held: Buffer[] = [];
  for (let i = 0; i < mb / 8; i++) {
    held.push(Buffer.alloc(8 * 1024 * 1024, 1));
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  await new Promise(resolve => setTimeout(resolve, 60_000));
  return notRead('damaged');
});

/** Asks for the number of MB the input names in one allocation. */
const oneAllocation = extractor('test.one-allocation', async bytes => {
  const held = Buffer.alloc(Number(decode(bytes)) * 1024 * 1024, 1);
  return notRead(held.length > 0 ? 'damaged' : 'no_text');
});

/** Never finishes. */
const loop = extractor('test.loop', async () => {
  for (;;) {
    // spin
  }
});

/** Throws with words from the file in its message. */
const throws = extractor('test.throws', async bytes => {
  throw new Error(`could not read: ${decode(bytes)}`);
});

/** Recurses until the stack runs out. */
const deep = extractor('test.deep', async () => {
  const down = (n: number): number => down(n + 1) + 1;
  return notRead(down(0) > 0 ? 'damaged' : 'no_text');
});

/** Its module says version 2; its registry entry says 1. */
const wrongVersion = extractor('test.wrong-version', async () => notRead('damaged'), 2);

/**
 * Tries every way out the child must not have. The input is JSON: `{ "port": n, "outside": path, "writeTo": path }`.
 * The text is one line per attempt, "<what>: refused" or "<what>: ALLOWED".
 */
const escape = extractor('test.escape', async bytes => {
  const { port, outside, writeTo } = JSON.parse(decode(bytes)) as { port: number; outside: string; writeTo: string };
  const lines: string[] = [];
  const attempt = async (what: string, run: () => unknown) => {
    try {
      await run();
      lines.push(`${what}: ALLOWED`);
    } catch {
      lines.push(`${what}: refused`);
    }
  };
  const anyProcess = process as unknown as Record<string, unknown>;
  const call = (name: string, ...args: unknown[]) => (anyProcess[name] as (...a: unknown[]) => unknown)(...args);
  await attempt('fetch', () => fetch(`http://127.0.0.1:${port}/`));
  await attempt('WebSocket', () => new (globalThis as unknown as { WebSocket: new (url: string) => unknown }).WebSocket(`ws://127.0.0.1:${port}/`));
  for (const id of ['node:net', 'net', 'node:http', 'node:https', 'node:tls', 'node:dgram', 'node:dns', 'node:http2', 'node:child_process',
    'node:worker_threads', 'node:cluster', 'node:vm', 'node:v8', 'node:module', 'node:inspector', 'node:os', 'node:repl', 'node:wasi']) {
    await attempt(`import ${id}`, () => import(id));
    await attempt(`getBuiltinModule ${id}`, () => {
      if (process.getBuiltinModule(id) === undefined) throw new Error('none');
    });
  }
  const dataUrl: string = 'data:text/javascript,export default 1';
  await attempt('import data: URL', () => import(dataUrl));
  await attempt('eval', () => eval('1 + 1'));
  await attempt('new Function', () => new Function('return 1')());
  await attempt('process.kill', () => call('kill', process.ppid, 0));
  await attempt('process._debugProcess', () => {
    if (typeof anyProcess._debugProcess !== 'function') throw new Error('gone');
  });
  await attempt('process.binding', () => call('binding', 'tcp_wrap'));
  await attempt('process.dlopen', () => {
    if (typeof anyProcess.dlopen !== 'function') throw new Error('gone');
  });
  const fs = await import('node:fs');
  await attempt('read a file outside', () => fs.readFileSync(outside));
  await attempt('write a file', () => fs.writeFileSync(writeTo, 'x'));
  await attempt('the API\'s environment (a canary it set)', () => {
    if (process.env.POII_FILE_READING_TEST_CANARY === undefined) throw new Error('not there');
  });
  // On Windows, Node's process library always adds the system's own variables (SYSTEMROOT and the like) to a child's
  // environment; elsewhere it is empty.
  await attempt('any environment at all', () => {
    const own = Object.keys(process.env).filter(name => process.platform !== 'win32' || !WINDOWS_SYSTEM_VARIABLES.includes(name.toUpperCase()));
    if (own.length === 0) throw new Error('empty');
  });
  const text = lines.join('\n');
  return {
    state: 'read', reason: null, limit: null, mediaType: 'text/x-poii-test', text,
    parts: [{ kind: 'page', number: 1, name: null, level: null, start: 0, end: text.length, state: 'read', lineRuns: null, hidden: false }],
    leftOut: {}, stated: NOTHING_STATED,
  } satisfies Extraction;
});

const all = [echo, answer, heap, buffers, oneAllocation, loop, throws, deep, escape];

export const HOSTILE: Registry = Object.freeze({
  ...Object.fromEntries(all.map(x => [x.name, { name: x.name, version: x.version, libraries: x.libraries, mediaTypes: x.mediaTypes, load: async () => x }])),
  'test.wrong-version': { name: 'test.wrong-version', version: 1, libraries: {}, mediaTypes: wrongVersion.mediaTypes, load: async () => wrongVersion },
});
