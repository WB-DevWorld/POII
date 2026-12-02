// ADR-0015 §8: "error tracking that never captures request bodies or source text", for the web app's server side.
// Next hands every server-side error of a page, route handler, server action or the proxy to onRequestError in
// src/instrumentation.ts, which passes on only the method and the route template; this module builds a report from a
// fixed allowlist of fields and sends it as one Sentry envelope to the self-hosted GlitchTip named by
// POII_ERROR_TRACKING_DSN. Never the request path, query, headers, cookies or body, never the error's own message.
// Off (nothing is built or sent) while the DSN is unset. The API has its own reporter (apps/api/src/error-tracking);
// both follow docs/runbooks/error-tracking.md. Browser-side errors are not reported: the DSN never reaches the browser,
// and the page policy keeps connect-src 'self'.
// No node: imports: Next compiles instrumentation for each runtime. fetch, crypto.randomUUID and TextEncoder only.

/** How long one report may take to send before it is given up. */
export const REPORT_TIMEOUT_MS = 2_000;
/** Reports sent per process and minute; more are counted and dropped. */
export const MAX_REPORTS_PER_MINUTE = 30;
/** The same fingerprint (type, code, route, top frame) is sent at most once in this time. */
export const DEDUPE_MS = 60_000;
const WINDOW_MS = 60_000;
const MAX_FRAMES = 50;

// Settings ---------------------------------------------------------------------------------------------------------

export interface Dsn {
  /** Where envelopes go: `<scheme>://<host>[:port][<path prefix>]/api/<project id>/envelope/`, without the key. */
  envelopeUrl: string;
  publicKey: string;
  projectId: string;
}

export interface ErrorTrackingSettings {
  dsn: Dsn;
  environment: string | null;
  /** The build's commit (GIT_SHA), when it has the shape of one. */
  release: string | null;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const DSN_SHAPE = 'POII_ERROR_TRACKING_DSN must look like https://<public key>@<host>/<project id>';
const ENVIRONMENT = /^[A-Za-z0-9._-]{1,64}$/;
const RELEASE = /^[0-9A-Za-z._-]{1,64}$/;

/** The same rules as the API's: https only (plain http only to localhost), a public key, a numeric project id. Never repeats the value. */
export function parseDsn(value: string): Dsn {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${DSN_SHAPE} (it is not a URL)`);
  }
  const loopback = LOOPBACK.has(url.hostname.toLowerCase());
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error(`${DSN_SHAPE} (https only; plain http only to localhost)`);
  }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(url.username)) throw new Error(`${DSN_SHAPE} (the public key is missing or malformed)`);
  if (url.password) throw new Error(`${DSN_SHAPE} (without a secret key: use the public DSN)`);
  if (url.search || url.hash) throw new Error(`${DSN_SHAPE} (without a query or a fragment)`);
  const path = /^((?:\/[A-Za-z0-9._~-]+)*)\/(\d{1,20})\/?$/.exec(url.pathname);
  if (!path) throw new Error(`${DSN_SHAPE} (the path must end with the numeric project id)`);
  const prefix = path[1] ?? '';
  const projectId = path[2]!;
  return { envelopeUrl: `${url.protocol}//${url.host}${prefix}/api/${projectId}/envelope/`, publicKey: url.username, projectId };
}

/** Null (off) while POII_ERROR_TRACKING_DSN is unset or empty; throws on a bad value, without repeating it. */
export function settingsFromEnv(env: Record<string, string | undefined>): ErrorTrackingSettings | null {
  const environment = env.POII_ERROR_TRACKING_ENVIRONMENT?.trim() || null;
  if (environment !== null && !ENVIRONMENT.test(environment)) {
    throw new Error('POII_ERROR_TRACKING_ENVIRONMENT must be 1 to 64 letters, digits, ., _ or -');
  }
  const dsn = env.POII_ERROR_TRACKING_DSN?.trim() ?? '';
  if (dsn === '') return null;
  const release = env.GIT_SHA && RELEASE.test(env.GIT_SHA) ? env.GIT_SHA : null;
  return { dsn: parseDsn(dsn), environment, release };
}

// The event ---------------------------------------------------------------------------------------------------------

export interface StackFrame {
  function?: string;
  filename?: string;
  lineno?: number;
  colno?: number;
  in_app?: boolean;
}

export interface ErrorEvent {
  event_id: string;
  timestamp: string;
  platform: 'node';
  level: 'error';
  server_name: 'web';
  release?: string;
  environment?: string;
  tags: Record<string, string>;
  exception: { values: [{ type: string; value: string; stacktrace?: { frames: StackFrame[] } }] };
}

/** Every tag a web report may carry, and the only shape its value may have. */
const TAG_RULES = {
  /** Next's route template (`/sources/[id]`), never the path that was asked for. */
  route: /^\/[A-Za-z0-9/_.()@[\]-]{0,199}$/,
  route_type: /^(render|route|action|proxy)$/,
  method: /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|OTHER)$/,
  /** The digest Next shows on its error page: a hash of the error, so a report can be found from what a person saw. */
  digest: /^\d{1,20}$/,
  /** The API's error code and request id, when a call to the API failed (ApiError, ApiTimeoutError). */
  code: /^[a-z][a-z0-9_]{0,63}$/,
  request_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
} as const;
type TagName = keyof typeof TAG_RULES;
export type Tags = Partial<Record<TagName, string | undefined>>;

export function allowedTags(raw: Tags): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, rule] of Object.entries(TAG_RULES) as Array<[TagName, RegExp]>) {
    const value = raw[name];
    if (typeof value === 'string' && rule.test(value)) out[name] = value;
  }
  return out;
}

/** The only parts of Next's request and context that are read. */
export interface RequestFacts {
  method?: string;
  routePath?: string;
  routeType?: string;
}

/** A property read that cannot throw (a getter on a hostile object). */
function read(value: unknown, key: string): unknown {
  try {
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  } catch {
    return undefined;
  }
}

const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

export function requestTags(error: unknown, facts: RequestFacts): Tags {
  const method = facts.method?.toUpperCase();
  return {
    route: facts.routePath,
    route_type: facts.routeType,
    method: method && /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method) ? method : 'OTHER',
    digest: asString(read(error, 'digest')),
    code: asString(read(error, 'code')),
    request_id: asString(read(error, 'requestId')),
  };
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]{0,99}$/;

/** The error's name when the code gave it one (`ApiTimeoutError`, `TypeError`), else its class name; `NonError` otherwise. */
export function exceptionType(error: unknown): string {
  if (!(error instanceof Error)) return 'NonError';
  const name = read(error, 'name');
  if (typeof name === 'string' && name !== 'Error' && IDENTIFIER.test(name)) return name;
  const ctor = read(read(error, 'constructor'), 'name');
  if (typeof ctor === 'string' && IDENTIFIER.test(ctor)) return ctor;
  return 'Error';
}

const FRAME_LINE = /^\s*at (?:(.+?) \((.+)\)|(.+))$/;
const LOCATION = /^(.+):(\d{1,9}):(\d{1,9})$/;
const FUNCTION_NAME = /^(?:async |new )?[A-Za-z_$<#][A-Za-z0-9_$<>.#]{0,150}(?: \[as [A-Za-z0-9_$<>.#]{1,100}\])?$/;
const FILE_PATH = /^[A-Za-z0-9_./@+:()[\]~-]{1,300}$/;

/** The web app's directory (the standalone server changes into it; `next dev` runs there). */
export function appRoot(): string {
  try {
    return typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '/';
  } catch {
    return '/';
  }
}

/** A frame's file, relative to the web app (`.next/server/…`, `node_modules/next/…`, `node:internal/…`); undefined otherwise. */
export function framePath(location: string, root: string): string | undefined {
  let path = location;
  if (path.startsWith('node:')) return FILE_PATH.test(path) ? path : undefined;
  if (path.startsWith('file://')) {
    try {
      path = decodeURIComponent(path.slice('file://'.length));
    } catch {
      return undefined;
    }
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
  }
  path = path.replace(/\\/g, '/');
  const slashed = root.replace(/\\/g, '/');
  const base = slashed.endsWith('/') ? slashed : `${slashed}/`;
  const modules = path.lastIndexOf('/node_modules/');
  let relative: string;
  if (modules !== -1) relative = path.slice(modules + 1);
  else if (base !== '/' && path.toLowerCase().startsWith(base.toLowerCase())) relative = path.slice(base.length);
  else return undefined;
  return FILE_PATH.test(relative) && !relative.split('/').includes('..') ? relative : undefined;
}

/** Frames read only after the error's message, oldest first; function, relative path, line and column only. */
export function stackFrames(error: unknown, root: string): StackFrame[] {
  if (!(error instanceof Error)) return [];
  const stack = read(error, 'stack');
  if (typeof stack !== 'string') return [];
  const message = asString(read(error, 'message')) ?? '';
  let rest = stack;
  if (message !== '') {
    const at = stack.indexOf(message);
    if (at === -1) return [];
    rest = stack.slice(at + message.length);
  }
  const frames: StackFrame[] = [];
  for (const line of rest.split('\n')) {
    if (frames.length >= MAX_FRAMES) break;
    const parsed = FRAME_LINE.exec(line);
    if (!parsed) continue;
    const name = parsed[1];
    const location = LOCATION.exec(parsed[2] ?? parsed[3] ?? '');
    if (!location) continue;
    const filename = framePath(location[1]!, root);
    const fn = name !== undefined && FUNCTION_NAME.test(name) ? name : undefined;
    if (filename === undefined && fn === undefined) continue;
    const frame: StackFrame = {};
    if (fn !== undefined) frame.function = fn;
    if (filename !== undefined) {
      frame.filename = filename;
      frame.lineno = Number(location[2]);
      frame.colno = Number(location[3]);
    }
    frame.in_app = filename !== undefined && !filename.startsWith('node_modules/') && !filename.startsWith('node:');
    frames.push(frame);
  }
  return frames.reverse();
}

const hexId = () => crypto.randomUUID().replace(/-/g, '');

export function buildEvent(
  error: unknown,
  tags: Tags,
  base: { release: string | null; environment: string | null },
  options: { now?: Date; root?: string } = {},
): ErrorEvent {
  const type = exceptionType(error);
  const frames = stackFrames(error, options.root ?? appRoot());
  const event: ErrorEvent = {
    event_id: hexId(),
    timestamp: (options.now ?? new Date()).toISOString(),
    platform: 'node',
    level: 'error',
    server_name: 'web',
    tags: allowedTags(tags),
    exception: { values: [{ type, value: `Unhandled ${type}`, ...(frames.length ? { stacktrace: { frames } } : {}) }] },
  };
  if (base.release !== null && RELEASE.test(base.release)) event.release = base.release;
  if (base.environment !== null && ENVIRONMENT.test(base.environment)) event.environment = base.environment;
  return event;
}

export function fingerprint(event: ErrorEvent): string {
  const exception = event.exception.values[0];
  const top = exception.stacktrace?.frames.at(-1);
  return [
    exception.type,
    event.tags.code ?? '',
    event.tags.route ?? '',
    top ? `${top.filename ?? ''}:${top.function ?? ''}:${top.lineno ?? ''}` : '',
  ].join('\n');
}

export function envelope(event: ErrorEvent, sentAt: Date = new Date()): string {
  const payload = JSON.stringify(event);
  return [
    JSON.stringify({ event_id: event.event_id, sent_at: sentAt.toISOString() }),
    JSON.stringify({ type: 'event', length: new TextEncoder().encode(payload).length, content_type: 'application/json' }),
    payload,
  ].join('\n') + '\n';
}

export const authHeader = (dsn: Dsn): string => `Sentry sentry_version=7, sentry_key=${dsn.publicKey}, sentry_client=poii-error-reporter/1.0`;

// Limits and sending ------------------------------------------------------------------------------------------------

export type LimitOutcome = 'send' | 'duplicate' | 'rate_limited';

export class ReportLimiter {
  private windowStart = Number.NEGATIVE_INFINITY;
  private sentInWindow = 0;
  private readonly sentAt = new Map<string, number>();
  readonly dropped = { duplicate: 0, rate_limited: 0 };

  constructor(
    private readonly perMinute = MAX_REPORTS_PER_MINUTE,
    private readonly dedupeMs = DEDUPE_MS,
    private readonly now: () => number = Date.now,
  ) {}

  check(key: string): LimitOutcome {
    const t = this.now();
    for (const [seen, at] of this.sentAt) {
      if (t - at < this.dedupeMs) break;
      this.sentAt.delete(seen);
    }
    if (this.sentAt.has(key)) {
      this.dropped.duplicate++;
      return 'duplicate';
    }
    if (t - this.windowStart >= WINDOW_MS) {
      this.windowStart = t;
      this.sentInWindow = 0;
    }
    if (this.sentInWindow >= this.perMinute) {
      this.dropped.rate_limited++;
      return 'rate_limited';
    }
    this.sentInWindow++;
    this.sentAt.set(key, t);
    return 'send';
  }

  get window(): number {
    return this.windowStart;
  }
}

export interface ReporterOptions {
  fetch?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
  timeoutMs?: number;
  root?: string;
}

function failureReason(error: unknown): string {
  if (typeof error === 'number') return `status_${error}`;
  const cause = read(read(error, 'cause'), 'code');
  if (typeof cause === 'string' && /^[A-Z0-9_]{1,40}$/.test(cause)) return cause;
  const name = read(error, 'name');
  return typeof name === 'string' && /^[A-Za-z]{1,40}$/.test(name) ? name : 'unknown';
}

export class WebErrorReporter {
  private readonly limiter: ReportLimiter;
  private readonly inflight = new Set<Promise<void>>();
  private readonly fetch: typeof fetch;
  private readonly log: (line: string) => void;
  private readonly timeoutMs: number;
  private failing = false;
  private droppedLoggedFor = Number.NaN;

  constructor(
    private readonly settings: ErrorTrackingSettings,
    private readonly options: ReporterOptions = {},
  ) {
    this.limiter = new ReportLimiter(undefined, undefined, options.now ?? Date.now);
    this.fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.log = options.log ?? (line => console.warn(line));
    this.timeoutMs = options.timeoutMs ?? REPORT_TIMEOUT_MS;
  }

  /** Builds and sends a report in the background. Never throws, never waits. */
  capture(error: unknown, facts: RequestFacts): void {
    try {
      const event = buildEvent(error, requestTags(error, facts), this.settings, { root: this.options.root });
      const outcome = this.limiter.check(fingerprint(event));
      if (outcome === 'rate_limited' && this.droppedLoggedFor !== this.limiter.window) {
        this.droppedLoggedFor = this.limiter.window;
        this.log(JSON.stringify({ event: 'error_tracking.rate_limited', limitPerMinute: MAX_REPORTS_PER_MINUTE, droppedSoFar: this.limiter.dropped.rate_limited }));
      }
      if (outcome !== 'send') return;
      const sending: Promise<void> = this.post(envelope(event)).finally(() => this.inflight.delete(sending));
      this.inflight.add(sending);
    } catch {
      // A report must never break what it reports on.
    }
  }

  /** Waits for the reports in flight, at most `timeoutMs`. */
  async flush(timeoutMs: number = this.timeoutMs): Promise<void> {
    if (this.inflight.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>(resolve => {
      timer = setTimeout(resolve, timeoutMs);
    });
    await Promise.race([Promise.allSettled([...this.inflight]), limit]);
    clearTimeout(timer);
  }

  private async post(body: string): Promise<void> {
    const { dsn } = this.settings;
    try {
      const response = await this.fetch(dsn.envelopeUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-sentry-envelope', 'x-sentry-auth': authHeader(dsn) },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
        cache: 'no-store',
      });
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok) throw response.status;
      if (this.failing) this.log(JSON.stringify({ event: 'error_tracking.sending_again' }));
      this.failing = false;
    } catch (error) {
      if (this.failing) return;
      this.failing = true;
      this.log(JSON.stringify({ event: 'error_tracking.send_failed', reason: failureReason(error) }));
    }
  }
}

// The process's reporter --------------------------------------------------------------------------------------------

let current: WebErrorReporter | null | undefined;

/**
 * The reporter for this server process, made on first use from the environment (instrumentation.ts's register()
 * makes it at start). Null while the DSN is unset. A bad value turns it off with one log line that never holds the
 * value; the API, which reads the same setting, refuses to start with it.
 */
export function webReporter(): WebErrorReporter | null {
  if (current === undefined) {
    try {
      const settings = settingsFromEnv(process.env);
      current = settings ? new WebErrorReporter(settings) : null;
    } catch (error) {
      current = null;
      console.warn(JSON.stringify({ event: 'error_tracking.invalid_setting', message: error instanceof Error ? error.message : 'invalid' }));
    }
  }
  return current;
}

/** What instrumentation.ts's onRequestError calls: the method and Next's route template, nothing else of the request. */
export function reportRequestError(error: unknown, facts: RequestFacts): void {
  webReporter()?.capture(error, facts);
}
