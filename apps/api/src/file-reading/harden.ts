// ADR-0025 §8: the reading child locks itself down before it loads an extractor. One layer among several, a seat belt
// and not a wall: the child also starts with an empty environment, Node's permission model (it may read only its own
// code; no writing, no processes, no worker threads, no native add-ons), code generation from strings switched off,
// a heap limit, the lowest CPU priority and, on Linux, a kernel limit on its memory (run-child.ts). This file takes
// away, from the code that runs after it, what the permission model of Node 24 leaves open:
// - the network: no module that opens a connection or looks up a name can be imported, `fetch`, `WebSocket` and
//   `EventSource` are gone (Node 24's permission model does not restrict the network; Node 25's does);
// - other processes: `process.kill` and `process._debugProcess` are gone, because a signal needs no permission and
//   SIGUSR1 opens the inspector of any Node process of the same user, the API's included;
// - code from strings by other doors: `vm`, `v8` (whose flags could undo the switch), `node:module` (whose hooks could
//   undo these) and module URLs that are not files (`data:`) are refused;
// - native code: `process.dlopen` and `process.binding` are gone.
// None of this is needed by an extractor: it is given bytes and returns an Extraction.
import { registerHooks } from 'node:module';

/** The built-in modules no extractor may import. */
export const REFUSED_MODULES: readonly string[] = Object.freeze([
  'child_process', 'cluster', 'dgram', 'dns', 'dns/promises', 'http', 'http2', 'https', 'inspector',
  'inspector/promises', 'module', 'net', 'os', 'repl', 'sqlite', 'tls', 'trace_events', 'v8', 'vm', 'wasi',
  'worker_threads',
]);

/** What the child takes away from `process` and from the global object. */
export const REMOVED_FROM_PROCESS: readonly string[] = Object.freeze([
  'kill', '_kill', '_debugProcess', '_debugEnd', 'dlopen', 'binding', '_linkedBinding', 'execve', '_startProfilerIdleNotifier',
  '_stopProfilerIdleNotifier', 'setuid', 'setgid', 'seteuid', 'setegid', 'setgroups', 'initgroups',
]);
export const REMOVED_GLOBALS: readonly string[] = Object.freeze(['fetch', 'WebSocket', 'EventSource']);

/** The error a refused module, URL or function throws: a code, nothing from the file. */
export class Refused extends Error {
  readonly code = 'ERR_POII_REFUSED';

  constructor(what: string) {
    super(`refused in the reading child: ${what}`);
    this.name = 'Refused';
  }
}

function refusedBuiltin(id: string): boolean {
  return REFUSED_MODULES.includes(id.startsWith('node:') ? id.slice('node:'.length) : id);
}

function takeAway(target: object, name: string): void {
  if (!(name in target)) return;
  const thrower = () => {
    throw new Refused(name);
  };
  // Deleting is enough for own properties; anything left is replaced by a function that refuses, and fixed.
  if (!Reflect.deleteProperty(target, name) || name in target) {
    Object.defineProperty(target, name, { value: thrower, writable: false, configurable: false, enumerable: false });
  }
}

let hardened = false;

/** Locks the child down. Call it first, before any extractor is imported. Safe to call twice. */
export function harden(): void {
  if (hardened) return;
  hardened = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (refusedBuiltin(specifier)) throw new Refused(`module ${specifier}`);
      const resolved = nextResolve(specifier, context);
      const url = resolved.url;
      if (url.startsWith('node:') ? refusedBuiltin(url) : !url.startsWith('file:')) throw new Refused(`module ${specifier}`);
      return resolved;
    },
  });
  const getBuiltinModule = process.getBuiltinModule.bind(process);
  Object.defineProperty(process, 'getBuiltinModule', {
    value: (id: string) => {
      if (refusedBuiltin(id)) throw new Refused(`module ${id}`);
      return getBuiltinModule(id);
    },
    writable: false, configurable: false, enumerable: true,
  });
  for (const name of REMOVED_FROM_PROCESS) takeAway(process, name);
  for (const name of REMOVED_GLOBALS) takeAway(globalThis, name);
}
