// ADR-0015 §8: "error tracking that never captures request bodies or source text". POII's own reporter, with no SDK
// that patches HTTP, console or fetch. Each report is built from a fixed allowlist of fields and nothing else is ever
// read: no request or response body, header, cookie, query string, raw URL, user, address, breadcrumb, `extra`,
// `contexts` or environment variable, and never an error's own message (a PostgreSQL error can quote row values). It is
// sent as one Sentry envelope to the self-hosted GlitchTip named by POII_ERROR_TRACKING_DSN.
// What a report holds, with an example: docs/runbooks/error-tracking.md. The sending side is reporter.ts.
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pgCode, pgConstraint } from '../common/db-error.js';
import { AppError } from '../common/errors.js';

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
  /** The DSN's public key, sent in the X-Sentry-Auth header only. */
  publicKey: string;
  projectId: string;
}

export interface ErrorTrackingSettings {
  dsn: Dsn;
  /** POII_ERROR_TRACKING_ENVIRONMENT, for example `staging`; null leaves the field out. */
  environment: string | null;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const DSN_SHAPE = 'POII_ERROR_TRACKING_DSN must look like https://<public key>@<host>/<project id>';
const ENVIRONMENT = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Reads a DSN. https only; plain http only to localhost (for tests). It needs a public key and a numeric project id,
 * and may not carry a secret key, a query or a fragment. A refusal never repeats the value: it holds the key.
 */
export function parseDsn(value: string): Dsn {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    // The parser's own error carries the input; it is not passed on.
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

/** POII_ERROR_TRACKING_DSN and POII_ERROR_TRACKING_ENVIRONMENT. Null (off, nothing is sent) while the DSN is unset or empty. */
export function errorTrackingSettings(env: NodeJS.ProcessEnv): ErrorTrackingSettings | null {
  const environment = env.POII_ERROR_TRACKING_ENVIRONMENT?.trim() || null;
  if (environment !== null && !ENVIRONMENT.test(environment)) {
    throw new Error('POII_ERROR_TRACKING_ENVIRONMENT must be 1 to 64 letters, digits, ., _ or -');
  }
  const dsn = env.POII_ERROR_TRACKING_DSN?.trim() ?? '';
  if (dsn === '') return null;
  return { dsn: parseDsn(dsn), environment };
}

// The event ---------------------------------------------------------------------------------------------------------

/** One stack frame: function name, a path relative to the app, line and column. Never source lines or variables. */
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
  server_name: 'api';
  release?: string;
  environment?: string;
  tags: Record<string, string>;
  exception: { values: [{ type: string; value: string; stacktrace?: { frames: StackFrame[] } }] };
}

/** Every tag a report may carry, and the only shape its value may have. Anything else is left out. */
const TAG_RULES = {
  /** POII's request id, only when it is a UUID (a client may send its own x-request-id). */
  request_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  method: /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|OTHER)$/,
  /** The route template from the metrics (`/v1/sources/:id`), `unmatched` or `/v1/auth/*`: never the path asked for. */
  route: /^(unmatched|\/[A-Za-z0-9/:._{}*-]{0,199})$/,
  status_class: /^([1-5]xx|other)$/,
  /** POII's error code (AppError codes, `internal`, `http_503` …). */
  code: /^[a-z][a-z0-9_]{0,63}$/,
  /** A PostgreSQL error's SQLSTATE and constraint name: schema names, not data. */
  db_code: /^[0-9A-Z]{5}$/,
  db_constraint: /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/,
  /** A background job's kind (one the code registers, else `other`) and its failure code. */
  job_kind: /^[a-z][a-z0-9_.-]{0,63}$/,
  job_code: /^[A-Za-z0-9_]{1,64}$/,
  /** How a process-level error arrived. */
  origin: /^(uncaughtException|unhandledRejection)$/,
} as const;
export type TagName = keyof typeof TAG_RULES;
export type Tags = Partial<Record<TagName, string | undefined>>;

/** Keeps only the allowlisted tags whose values have the allowed shape. */
export function allowedTags(raw: Tags): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, rule] of Object.entries(TAG_RULES) as Array<[TagName, RegExp]>) {
    const value = raw[name];
    if (typeof value === 'string' && rule.test(value)) out[name] = value;
  }
  return out;
}

/** The facts of a failed request the exception filter passes on. The request object itself never reaches this module. */
export interface RequestFacts {
  requestId?: string;
  method?: string;
  route?: string;
  status: number;
  code: string;
}

export const statusClassOf = (status: number): string => (status >= 100 && status < 600 ? `${Math.trunc(status / 100)}xx` : 'other');

export function requestTags(error: unknown, facts: RequestFacts): Tags {
  const method = facts.method?.toUpperCase();
  return {
    request_id: facts.requestId,
    method: method && /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method) ? method : 'OTHER',
    route: facts.route,
    status_class: statusClassOf(facts.status),
    code: facts.code,
    db_code: pgCode(error),
    db_constraint: pgCode(error) ? pgConstraint(error) : undefined,
  };
}

export function jobTags(error: unknown, facts: { kind: string; code: string }): Tags {
  return { job_kind: facts.kind, job_code: facts.code, db_code: pgCode(error), db_constraint: pgCode(error) ? pgConstraint(error) : undefined };
}

/**
 * AppError messages that are fixed text in the code. Most AppError messages interpolate something (a name, a status,
 * a file name: see errors.ts and its callers), so only these exact texts are sent; any other AppError is reported by
 * its code.
 */
export const FIXED_APP_ERROR_MESSAGES: ReadonlySet<string> = new Set([
  'Request context was not resolved',
  'AI execution is off; use the manual path',
]);

/**
 * Error codes that are a deliberate refusal answered with a 5xx, not a fault: `ai_disabled` is how the `off` AI adapter
 * answers every AI endpoint while AI is switched off. They are still counted in the metrics; they are never reported.
 */
export const NOT_REPORTED_CODES: ReadonlySet<string> = new Set(['ai_disabled']);

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]{0,99}$/;

/** The error's class name (`DatabaseError`, `DrizzleQueryError`, `AppError` …); `NonError` for a thrown non-error. */
export function exceptionType(error: unknown): string {
  if (!(error instanceof Error)) return 'NonError';
  const ctor = (error as { constructor?: { name?: unknown } }).constructor?.name;
  if (typeof ctor === 'string' && IDENTIFIER.test(ctor)) return ctor;
  return typeof error.name === 'string' && IDENTIFIER.test(error.name) ? error.name : 'Error';
}

/** Fixed text only: never the error's own message. */
export function exceptionValue(error: unknown, type: string): string {
  if (error instanceof AppError) {
    if (FIXED_APP_ERROR_MESSAGES.has(error.message)) return error.message;
    return TAG_RULES.code.test(error.code) ? `AppError ${error.code}` : 'AppError';
  }
  return `Unhandled ${type}`;
}

/** The repository root (the image's /app): frame paths are made relative to it. */
export const APP_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

const FRAME_LINE = /^\s*at (?:(.+?) \((.+)\)|(.+))$/;
const LOCATION = /^(.+):(\d{1,9}):(\d{1,9})$/;
const FUNCTION_NAME = /^(?:async |new )?[A-Za-z_$<#][A-Za-z0-9_$<>.#]{0,150}(?: \[as [A-Za-z0-9_$<>.#]{1,100}\])?$/;
const FILE_PATH = /^[A-Za-z0-9_./@+:()[\]~-]{1,300}$/;

function normalisedRoot(root: string): string {
  const slashed = root.replace(/\\/g, '/');
  return slashed.endsWith('/') ? slashed : `${slashed}/`;
}

/** A frame's file, relative to the app (`apps/api/dist/…`, `node_modules/pg/…`, `node:internal/…`); undefined otherwise. */
export function framePath(location: string, root: string = APP_ROOT): string | undefined {
  let path = location;
  if (path.startsWith('node:')) return FILE_PATH.test(path) ? path : undefined;
  if (path.startsWith('file://')) {
    // By hand rather than fileURLToPath, so a Linux path reads the same on any platform the tests run on.
    try {
      path = decodeURIComponent(path.slice('file://'.length));
    } catch {
      return undefined;
    }
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1); // file:///C:/… on Windows
  }
  path = path.replace(/\\/g, '/');
  const base = normalisedRoot(root);
  const modules = path.lastIndexOf('/node_modules/');
  let relative: string;
  if (modules !== -1) relative = path.slice(modules + 1);
  else if (path.toLowerCase().startsWith(base.toLowerCase())) relative = path.slice(base.length);
  else return undefined; // an absolute path outside the app
  return FILE_PATH.test(relative) && !relative.split('/').includes('..') ? relative : undefined;
}

/**
 * The frames of an error's stack, oldest first as Sentry expects. Only the lines after the error's message are read
 * (a message can hold several lines, even ones that look like frames), and each frame keeps its function name, a path
 * relative to the app, a line and a column, each of a fixed shape. No source lines, no variables.
 */
export function stackFrames(error: unknown, root: string = APP_ROOT): StackFrame[] {
  if (!(error instanceof Error) || typeof error.stack !== 'string') return [];
  const stack = error.stack;
  const message = typeof error.message === 'string' ? error.message : '';
  let rest = stack;
  if (message !== '') {
    const at = stack.indexOf(message);
    if (at === -1) return []; // the frames cannot be told apart from the message: none are sent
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

export interface EventBase {
  release: string;
  environment: string | null;
}

const RELEASE = /^[0-9A-Za-z._-]{1,64}$/;

/** The whole report: fixed fields, allowlisted tags, the class name, a fixed text and the frames. */
export function buildEvent(error: unknown, tags: Tags, base: EventBase, options: { now?: Date; eventId?: string; root?: string } = {}): ErrorEvent {
  const type = exceptionType(error);
  const frames = stackFrames(error, options.root);
  const event: ErrorEvent = {
    event_id: options.eventId ?? randomUUID().replace(/-/g, ''),
    timestamp: (options.now ?? new Date()).toISOString(),
    platform: 'node',
    level: 'error',
    server_name: 'api',
    tags: allowedTags(tags),
    exception: { values: [{ type, value: exceptionValue(error, type), ...(frames.length ? { stacktrace: { frames } } : {}) }] },
  };
  if (RELEASE.test(base.release)) event.release = base.release;
  if (base.environment !== null && ENVIRONMENT.test(base.environment)) event.environment = base.environment;
  return event;
}

/** What makes two reports the same for the once-a-minute rule: type, code, route and the newest frame. */
export function fingerprint(event: ErrorEvent): string {
  const exception = event.exception.values[0];
  const top = exception.stacktrace?.frames.at(-1);
  return [
    exception.type,
    event.tags.code ?? event.tags.job_code ?? '',
    event.tags.route ?? event.tags.job_kind ?? event.tags.origin ?? '',
    top ? `${top.filename ?? ''}:${top.function ?? ''}:${top.lineno ?? ''}` : '',
  ].join('\n');
}

/** A Sentry envelope with one event item: envelope header, item header, payload. The DSN is not in it. */
export function envelope(event: ErrorEvent, sentAt: Date = new Date()): string {
  const payload = JSON.stringify(event);
  return [
    JSON.stringify({ event_id: event.event_id, sent_at: sentAt.toISOString() }),
    JSON.stringify({ type: 'event', length: Buffer.byteLength(payload, 'utf8'), content_type: 'application/json' }),
    payload,
  ].join('\n') + '\n';
}

/** The X-Sentry-Auth header: the protocol version, the public key and this reporter's name. */
export const authHeader = (dsn: Dsn): string => `Sentry sentry_version=7, sentry_key=${dsn.publicKey}, sentry_client=poii-error-reporter/1.0`;

// Limits ------------------------------------------------------------------------------------------------------------

export type LimitOutcome = 'send' | 'duplicate' | 'rate_limited';

/** At most MAX_REPORTS_PER_MINUTE per minute, and one per fingerprint per DEDUPE_MS. Holds at most that many fingerprints. */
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
    // Oldest first (insertion order): forget fingerprints sent more than dedupeMs ago.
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

  /** When the current one-minute window began (for logging a drop once per window). */
  get window(): number {
    return this.windowStart;
  }

  /** How many fingerprints are remembered (bounded by perMinute × dedupeMs / one minute). */
  get remembered(): number {
    return this.sentAt.size;
  }
}
