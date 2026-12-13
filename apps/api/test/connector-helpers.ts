// Test helpers of the connector's integration tests (ADR-0015 §13; ADR-0026 §4): an API under local-signin with the
// connector on, PKCE, a fetch through a local socket, raw requests as an assistant's servers send them, and form bodies.
// Moved unchanged from connector.api.test.ts, so that capture-tool.api.test.ts uses the same ones.
import 'reflect-metadata';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { configureHttpApp, createApp } from '../src/app.module.js';
import { config } from '../src/config.js';
import { createDb } from '../src/db/client.js';
import { OWNER_PASSWORD, TEST_SESSION_SECRET, WEB_ORIGIN, testAddress } from './auth-helpers.js';
import type { TestApi } from './helpers.js';

export const REDIRECT_URI = 'http://127.0.0.1:9/callback';

/**
 * The tool list and instructions every POII MCP server offers, as recorded before ADR-0026's poii_save_chat
 * (packages/mcp-tools/test/tool-list.json), and the same JSON text of what a client was given, to compare byte for byte.
 */
export const recordedToolList = () =>
  readFileSync(new URL('../../../packages/mcp-tools/test/tool-list.json', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
export const toolListText = (instructions: string | undefined, tools: unknown[]) => `${JSON.stringify({ instructions, tools }, null, 2)}\n`;

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

/**
 * An API under local-signin with the connector on. The issuer and resource derive from POII_API_BASE_URL, so the port is
 * chosen first and the API listens exactly there.
 */
export async function startConnectorApi(databaseUrl: string, env: Record<string, string> = {}): Promise<TestApi> {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const storageDir = mkdtempSync(join(tmpdir(), 'poii-test-storage-'));
  const settings = config({
    DATABASE_URL: databaseUrl, GIT_SHA: 'test', PORT: String(port), POII_STORAGE_LOCAL_DIR: storageDir, WEB_BASE_URL: WEB_ORIGIN,
    POII_IDENTITY_ADAPTER: 'local-signin', POII_OWNER_BOOTSTRAP_PASSWORD: OWNER_PASSWORD, POII_SESSION_SECRET: TEST_SESSION_SECRET,
    POII_TRUST_PROXY: 'true', POII_API_BASE_URL: base, POII_CONNECTOR_ENABLED: 'true', ...env,
  });
  const db = createDb(databaseUrl, 4);
  const { module, ports } = createApp(settings, db);
  const app = await NestFactory.create(module, { logger: false, bodyParser: false });
  configureHttpApp(app, ports);
  await app.listen(port, '127.0.0.1');
  return {
    base, app, db, settings, ports, storageDir,
    close: async () => {
      await app.close();
      await db.close();
      rmSync(storageDir, { recursive: true, force: true });
    },
  };
}

export const b64url = (data: Buffer) => data.toString('base64url');
export function pkce() {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

/**
 * A second listener for the test API on a local socket (a named pipe on Windows), and a fetch that goes through it. Some
 * workstation network filters rewrite loopback HTTP responses for paths containing "/mcp" (a chunked transfer-encoding
 * header over a body that is not chunked), which no HTTP client can read; a local socket is left alone. Same Express app,
 * same handlers. The fetch never follows a redirect and sends no browser headers (no Sec-Fetch-Mode), as an assistant's
 * server, or a browser navigating, would; each request comes from its own test address (POII_TRUST_PROXY is on).
 */
export async function socketTransport(api: TestApi): Promise<{ fetch: typeof fetch; close: () => Promise<void> }> {
  const name = `poii-test-${randomBytes(6).toString('hex')}`;
  const path = process.platform === 'win32' ? join('\\\\?\\pipe', name) : join(tmpdir(), `${name}.sock`);
  const server = createHttpServer(api.app.getHttpAdapter().getInstance());
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve));
  const viaSocket = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init.headers);
    headers.set('host', url.host);
    if (!headers.has('x-forwarded-for')) headers.set('x-forwarded-for', testAddress());
    const body = init.body === undefined || init.body === null ? undefined : String(init.body);
    if (body !== undefined) headers.set('content-length', String(Buffer.byteLength(body)));
    return new Promise<Response>((resolve, reject) => {
      const req = httpRequest({ socketPath: path, agent: false, method: init.method ?? 'GET', path: `${url.pathname}${url.search}`, headers: Object.fromEntries(headers) }, res => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const out = new Headers();
          for (const [key, value] of Object.entries(res.headers)) for (const one of [value ?? []].flat()) out.append(key, one);
          const status = res.statusCode ?? 500;
          resolve(new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), { status, headers: out }));
        });
      });
      req.on('error', reject);
      init.signal?.addEventListener('abort', () => req.destroy(new Error('aborted')));
      req.end(body);
    });
  }) as typeof fetch;
  return {
    fetch: viaSocket,
    close: () => new Promise<void>(resolve => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

/** A raw request without a browser's cookie or the web app's headers, as an assistant's servers send it. */
export const rawVia = (fetchImpl: typeof fetch) => async (url: string, init: RequestInit = {}) => {
  const response = await fetchImpl(url, { redirect: 'manual', ...init });
  const text = await response.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, headers: response.headers, body };
};
export type Raw = ReturnType<typeof rawVia>;

export const form = (fields: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
  body: new URLSearchParams(fields).toString(),
});
