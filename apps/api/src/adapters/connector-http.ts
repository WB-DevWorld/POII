// ADR-0027: the one way the work-app adapters call a web API. Only https, only hosts the adapters name (none comes from
// anything the app sent), no redirect followed (so a key never travels to another host), a time limit and a size limit.
import { setTimeout as sleep } from 'node:timers/promises';
import { ConnectorAppProblem } from '../ports/connector-app.js';

export const CONNECTOR_TIMEOUT_MS = 30_000;
/** The largest answer read into memory. */
export const CONNECTOR_MAX_BYTES = 12 * 1024 * 1024;
/** A wait the app asks for that is this short is waited out; a longer one ends the reading until then. */
const SHORT_WAIT_SECONDS = 15;
const SHORT_WAITS = 5;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface HttpAnswer {
  status: number;
  headers: Headers;
  text: string;
  /** The body as JSON; a ConnectorAppProblem when it is not. */
  json<T>(): T;
}

export interface HttpRequest {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined>;
  body?: string;
}

export class ConnectorHttp {
  constructor(private readonly appName: string, private readonly fetcher: FetchLike = fetch) {}

  unavailable(detail = 'did not answer as expected'): ConnectorAppProblem {
    return new ConnectorAppProblem('unavailable', `${this.appName} ${detail}. POII tries again later.`);
  }

  /** Answers any status below 500 except 429, which is waited out or thrown as `busy`. */
  async send(base: string, path: string, request: HttpRequest = {}): Promise<HttpAnswer> {
    const url = new URL(path, base);
    if (url.protocol !== 'https:' || url.origin !== new URL(base).origin) throw this.unavailable();
    for (const [name, value] of Object.entries(request.query ?? {})) if (value !== undefined) url.searchParams.set(name, String(value));
    for (let waits = 0; ; waits++) {
      let response: Response;
      let text: string;
      try {
        response = await this.fetcher(url.href, {
          method: request.method ?? 'GET', headers: { 'user-agent': 'POII', ...request.headers },
          ...(request.body === undefined ? {} : { body: request.body }),
          redirect: 'error', signal: AbortSignal.timeout(CONNECTOR_TIMEOUT_MS),
        });
        text = await this.body(response);
      } catch (error) {
        if (error instanceof ConnectorAppProblem) throw error;
        throw this.unavailable('could not be reached');
      }
      const wait = this.waitSeconds(response);
      if (wait !== null) {
        if (wait <= SHORT_WAIT_SECONDS && waits < SHORT_WAITS) {
          await sleep(wait * 1000);
          continue;
        }
        throw new ConnectorAppProblem('busy', `${this.appName} asked POII to wait before reading more.`, new Date(Date.now() + Math.max(wait, 60) * 1000));
      }
      if (response.status >= 500) throw this.unavailable();
      return {
        status: response.status, headers: response.headers, text,
        json: <T>() => {
          try {
            return JSON.parse(text) as T;
          } catch {
            throw this.unavailable();
          }
        },
      };
    }
  }

  /** Seconds to wait, from 429, or from the 403 GitHub answers over its limits; null when no wait was asked for. */
  private waitSeconds(response: Response): number | null {
    const after = Number(response.headers.get('retry-after') ?? Number.NaN);
    if (response.status === 429) return Number.isFinite(after) ? Math.min(Math.max(after, 1), 86_400) : 60;
    if (response.status !== 403) return null;
    if (Number.isFinite(after)) return Math.min(Math.max(after, 1), 86_400);
    if (response.headers.get('x-ratelimit-remaining') !== '0') return null;
    const reset = Number(response.headers.get('x-ratelimit-reset') ?? Number.NaN);
    return Number.isFinite(reset) ? Math.min(Math.max(Math.ceil(reset - Date.now() / 1000), 1), 86_400) : 60;
  }

  private async body(response: Response): Promise<string> {
    if (!response.body) return '';
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.byteLength;
      if (size > CONNECTOR_MAX_BYTES) throw new ConnectorAppProblem('unavailable', `${this.appName} sent more than POII reads at once.`);
      parts.push(part);
    }
    return Buffer.concat(parts).toString('utf8');
  }
}
