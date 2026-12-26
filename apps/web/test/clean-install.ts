// A clean install for browser tests that need an empty workspace: an empty, migrated database next to the one
// under test, with its own API and web server (the builds the Playwright config starts) on free ports and its own
// storage directory. The same approach as the restore test in journey-rest.spec.ts.
//
// `mockAi` turns AI on in that API with a MOCKED provider (mock-ai-provider.mjs, loaded before the API starts): the
// provider hosts are answered on the machine, with fake keys, so no request ever reaches a real AI provider.
// `preload` loads other test-only modules of this folder into that API the same way (newer-importer.mjs).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';

const webDir = join(__dirname, '..');
const apiDir = join(webDir, '..', 'api');

export type CleanInstall = { webUrl: string; apiUrl: string; stop: () => Promise<void>; /** With `countCalls`: the counting proxy. */ budgetUrl: string | null };

export type CleanInstallOptions = {
  /** AI on, answered by the mocked provider with the test keys (see above). */
  mockAi?: boolean;
  /** More environment for both servers, given their addresses (e.g. the identity adapter and WEB_BASE_URL). */
  env?: (urls: { webUrl: string; apiUrl: string }) => Record<string, string>;
  /** Test-only modules of this folder loaded into the API before it starts (`node --import`), by file name. */
  preload?: string[];
  /** The web server reaches the API through the page budget check's counting proxy (budget-proxy.mjs). */
  countCalls?: boolean;
};

/** The test key the mocked provider answers (mock-ai-provider.mjs): never a real one. */
const TEST_AI_KEY = 'test-not-a-real-key';
const MOCK_AI_ENV: Record<string, string> = {
  POII_AI_ENABLED: 'true',
  POII_AI_PROVIDER_DEFAULT: 'anthropic',
  ANTHROPIC_API_KEY: TEST_AI_KEY,
  OPENAI_API_KEY: TEST_AI_KEY,
};
type PgClient = { connect(): Promise<void>; query(sql: string): Promise<unknown>; end(): Promise<void> };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('no free port'))));
    });
  });
}

function start(args: string[], env: NodeJS.ProcessEnv): { child: ChildProcess; tail: () => string } {
  const child = spawn(process.execPath, args, { cwd: webDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream?.on('data', chunk => (output = `${output}${String(chunk)}`.slice(-2000)));
  return { child, tail: () => output };
}

async function stopChild(child: ChildProcess) {
  if (child.exitCode !== null || child.pid === undefined) return;
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGTERM');
  const killer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  await exited;
  clearTimeout(killer);
}

/** Child output goes into error messages: never with a connection string. */
const masked = (text: string) => text.replace(/postgres(ql)?:\/\/\S+/g, 'postgres://***');

async function waitUntilUp(url: string, tail: () => string) {
  try {
    await expect.poll(() => fetch(url).then(response => response.status, () => 0), { timeout: 60_000 }).toBe(200);
  } catch {
    throw new Error(`${url} did not come up. Last output: ${masked(tail())}`);
  }
}

export async function startCleanInstall(databaseUrl: string, label: string, options: CleanInstallOptions = {}): Promise<CleanInstall> {
  // pg is the API's dependency, not the web app's: load it from there.
  const pg = createRequire(join(apiDir, 'package.json'))('pg') as { Client: new (config: { connectionString: string }) => PgClient };
  const admin = async (sql: string) => {
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };
  const name = `poii_clean_${label.replace(/[^a-z0-9_]/gi, '_').toLowerCase()}`;
  const target = new URL(databaseUrl);
  target.pathname = `/${name}`;
  const storageDir = mkdtempSync(join(tmpdir(), 'poii-clean-storage-'));
  const children: ChildProcess[] = [];
  const stop = async () => {
    try {
      for (const child of children.reverse()) await stopChild(child);
      await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    } finally {
      rmSync(storageDir, { recursive: true, force: true });
    }
  };
  try {
    await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin(`CREATE DATABASE ${name}`);
    const [apiPort, webPort] = [await freePort(), await freePort()];
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    const webUrl = `http://127.0.0.1:${webPort}`;
    const env = {
      ...process.env,
      ...(options.mockAi ? MOCK_AI_ENV : {}),
      ...options.env?.({ webUrl, apiUrl }),
      DATABASE_URL: target.toString(),
      POII_STORAGE_LOCAL_DIR: storageDir,
    };
    const migrated = spawnSync(process.execPath, [join(apiDir, 'dist', 'migrate.js')], { cwd: webDir, env, encoding: 'utf8' });
    if (migrated.status !== 0) throw new Error(`migrating the clean install failed: ${masked(String(migrated.stderr).slice(-1000))}`);
    const preload = [...(options.mockAi ? ['mock-ai-provider.mjs'] : []), ...(options.preload ?? [])]
      .flatMap(file => ['--import', pathToFileURL(join(__dirname, file)).href]);
    const api = start([...preload, join(apiDir, 'dist', 'main.js')], { ...env, PORT: String(apiPort), GIT_SHA: `smoke-${label}` });
    children.push(api.child);
    await waitUntilUp(`${apiUrl}/health/ready`, api.tail);
    let budgetUrl: string | null = null;
    if (options.countCalls) {
      const proxyPort = await freePort();
      budgetUrl = `http://127.0.0.1:${proxyPort}`;
      const proxy = start([join(__dirname, 'budget-proxy.mjs')], { ...env, BUDGET_PROXY_PORT: String(proxyPort), SMOKE_API_PORT: String(apiPort) });
      children.push(proxy.child);
      await waitUntilUp(`${budgetUrl}/__budget/ready`, proxy.tail);
    }
    const web = start(
      [require.resolve('next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(webPort)],
      { ...env, PORT: String(webPort), HOSTNAME: '127.0.0.1', API_INTERNAL_URL: budgetUrl ?? apiUrl, WEB_BASE_URL: webUrl },
    );
    children.push(web.child);
    await waitUntilUp(webUrl, web.tail);
    return { webUrl, apiUrl, stop, budgetUrl };
  } catch (error) {
    await stop().catch(() => undefined);
    throw error;
  }
}
