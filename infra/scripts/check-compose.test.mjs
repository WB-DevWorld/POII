// Tests for check_compose.py: the real compose.dokploy.yaml passes, and each invariant fails when broken
// (ADR-0015 §8, Security: normal user, memory and CPU limits, unique internal names, PostgreSQL pinned by digest).
// Renders the file with `docker compose config` and the same placeholders as CI. Needs Docker with Compose v2 and
// Python 3; skipped with a printed reason when either is missing.
// Run: node --test "infra/scripts/*.test.mjs"
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./check_compose.py', import.meta.url));
const CI_ENV = {
  POSTGRES_PASSWORD: 'ci-only-placeholder',
  API_IMAGE: `ghcr.io/example/api@sha256:${'0'.repeat(64)}`,
  WEB_IMAGE: `ghcr.io/example/web@sha256:${'0'.repeat(64)}`,
  WEB_BASE_URL: 'https://poii.example.test',
  GIT_SHA: '0'.repeat(40),
  POII_SESSION_SECRET: 'ci-only-placeholder',
};

// The origin-pull label slots of api (docs/runbooks/cloudflare.md, step 15) and the inert label each renders when unset.
const API_SLOTS = ['POII_TRAEFIK_API_LABEL', ...[2, 3, 4, 5, 6, 7, 8].map(slot => `POII_TRAEFIK_API_LABEL_${slot}`)];
const INERT_API_LABELS = Object.fromEntries(API_SLOTS.map((_, i) => [i === 0 ? 'poii.origin-pull' : `poii.origin-pull.api-${i + 1}`, 'off']));

const python = ['python3', 'python'].find(cmd => spawnSync(cmd, ['--version'], { encoding: 'utf8' }).status === 0);
const compose = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0;
const skip = !python ? 'Python 3 is not installed' : !compose ? 'docker compose is not available' : false;
if (skip) console.log(`check-compose tests skipped: ${skip}`);

function render(extraEnv = {}) {
  // Only the placeholders and PATH-like basics: a POII_* variable in the caller's shell must not change the result.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(POII_|POSTGRES_|API_IMAGE|WEB_IMAGE|WEB_BASE_URL|GIT_SHA)/.test(key)));
  const result = spawnSync('docker', ['compose', '-f', join(REPO, 'compose.dokploy.yaml'), 'config', '--format', 'json'], {
    cwd: REPO, encoding: 'utf8', env: { ...env, ...CI_ENV, ...extraEnv },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

describe('check_compose.py', { skip }, () => {
  let dir;
  let rendered;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'poii-check-compose-'));
    rendered = render();
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  let counter = 0;
  /** Runs the check on a rendered config as it is; extra arguments are Dockerfile paths. */
  function runOn(config, ...dockerfiles) {
    const file = join(dir, `config-${counter++}.json`);
    writeFileSync(file, JSON.stringify(config));
    return spawnSync(python, [SCRIPT, file, ...dockerfiles], { encoding: 'utf8' });
  }
  /** Runs the check on a copy of the rendered config changed by `mutate`; extra arguments are Dockerfile paths. */
  function run(mutate = () => {}, ...dockerfiles) {
    const config = structuredClone(rendered);
    mutate(config);
    return runOn(config, ...dockerfiles);
  }
  function failed(result, pattern) {
    assert.equal(result.status, 1, `expected a failure, got: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, pattern);
  }
  function fails(pattern, mutate, ...dockerfiles) {
    failed(run(mutate, ...dockerfiles), pattern);
  }

  test('the real compose.dokploy.yaml passes', () => {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /normal user, memory, CPU and log limits on every service, a restart after a Docker crash, unique internal names/);
  });

  test('every service has limits by default, and each can be set per environment', () => {
    for (const name of ['db', 'storage-init', 'migrate', 'api', 'web']) {
      assert.ok(Number(rendered.services[name].mem_limit) > 0, `${name} mem_limit`);
      assert.ok(Number(rendered.services[name].cpus) > 0, `${name} cpus`);
    }
    const custom = render({ POII_API_MEMORY_LIMIT: '2g', POII_API_CPUS: '2', POII_DB_SHM_SIZE: '512m', POII_WEB_MEMORY_LIMIT: '1g' });
    assert.equal(Number(custom.services.api.mem_limit), 2 * 1024 ** 3);
    assert.equal(Number(custom.services.api.cpus), 2);
    assert.equal(Number(custom.services.db.shm_size), 512 * 1024 ** 2);
    assert.equal(Number(custom.services.web.mem_limit), 1024 ** 3);
  });

  test('PostgreSQL must be pinned by digest', () => {
    fails(/db must run .*postgres:17\.x pinned by digest/, c => { c.services.db.image = 'postgres:17'; });
    fails(/db must run/, c => { c.services.db.image = 'public.ecr.aws/docker/library/postgres:17.12-trixie'; });
    fails(/db must run/, c => { c.services.db.image = `public.ecr.aws/docker/library/postgres:18@sha256:${'a'.repeat(64)}`; });
  });

  test('memory and CPU limits are required on every service', () => {
    fails(/api has no memory limit/, c => { delete c.services.api.mem_limit; });
    fails(/web has no CPU limit/, c => { delete c.services.web.cpus; });
    fails(/storage-init has no memory limit/, c => { delete c.services['storage-init'].mem_limit; });
    fails(/db needs shm_size/, c => { delete c.services.db.shm_size; });
  });

  test('long-running services come back after a Docker crash, and jobs never restart', () => {
    for (const name of ['db', 'api', 'web']) {
      fails(new RegExp(`${name} must have restart: always`), c => { c.services[name].restart = 'unless-stopped'; });
      fails(new RegExp(`${name} must have restart: always`), c => { delete c.services[name].restart; });
    }
    for (const name of ['migrate', 'storage-init']) {
      fails(new RegExp(`${name} must have restart: no`), c => { c.services[name].restart = 'always'; });
    }
  });

  test('a log limit is required on every service', () => {
    for (const name of ['db', 'storage-init', 'migrate', 'api', 'web']) {
      fails(new RegExp(`${name} has no log limit`), c => { delete c.services[name].logging.options; });
      fails(new RegExp(`${name} must log with the json-file driver`), c => { delete c.services[name].logging; });
    }
    fails(/api has no log limit/, c => { delete c.services.api.logging.options['max-file']; });
    fails(/api has no log limit/, c => { c.services.api.logging.options['max-size'] = '-1'; });
    fails(/api has no log limit/, c => { c.services.api.logging.options['max-size'] = '20'; });
    fails(/web may keep more than 100 MB of logs/, c => { c.services.web.logging.options['max-size'] = '500m'; });
    fails(/db must log with the json-file driver/, c => { c.services.db.logging.driver = 'none'; });
  });

  test('app services must not run as root, from Compose or from the image', () => {
    fails(/api must not run as root/, c => { c.services.api.user = 'root'; });
    fails(/migrate must not run as root/, c => { c.services.migrate.user = '0:0'; });
    const rootWeb = join(dir, 'Dockerfile.web-root');
    writeFileSync(rootWeb, 'FROM node AS build\nUSER node\nFROM node\nCMD ["node", "server.js"]\n');
    fails(/web has no Compose user, and .* does not end with a non-root USER/, () => {}, join(REPO, 'apps/api/Dockerfile'), rootWeb);
    const explicitRoot = join(dir, 'Dockerfile.api-root');
    writeFileSync(explicitRoot, 'FROM node\nUSER node\nUSER root\n');
    fails(/api has no Compose user/, () => {}, explicitRoot, join(REPO, 'apps/web/Dockerfile'));
    // A non-root Compose user is enough even when the image would run as root.
    const result = run(c => { c.services.web.user = '1000:1000'; }, join(REPO, 'apps/api/Dockerfile'), rootWeb);
    assert.equal(result.status, 0, result.stderr);
  });

  test('the ownership step stays narrow: root, no network, only the storage volume, only chown', () => {
    fails(/storage-init must have no network/, c => { delete c.services['storage-init'].network_mode; });
    fails(/storage-init must only re-own/, c => { c.services['storage-init'].entrypoint = ['sh', '-c', 'chown -R 0:0 /']; });
    fails(/storage-init keeps only the CHOWN/, c => { c.services['storage-init'].cap_add = ['SYS_ADMIN']; });
    fails(/api must wait for storage-init/, c => { delete c.services.api.depends_on['storage-init']; });
  });

  test('internal URLs use the unique aliases, never the plain service names', () => {
    fails(/api DATABASE_URL must use poii-db-internal/, c => { c.services.api.environment.DATABASE_URL = 'postgres://poii@db:5432/poii'; });
    fails(/migrate DATABASE_URL must use poii-db-internal/, c => { c.services.migrate.environment.DATABASE_URL = 'postgres://poii@db:5432/poii'; });
    fails(/API_INTERNAL_URL must use poii-api-internal/, c => { c.services.web.environment.API_INTERNAL_URL = 'http://api:3001'; });
    fails(/POII_API_BASE_URL must use poii-api-internal/, c => { c.services.api.environment.POII_API_BASE_URL = 'http://api:3001'; });
    fails(/db must have the alias poii-db-internal/, c => { c.services.db.networks = { backend: null }; });
  });

  test('Cloudflare proxy settings: off by default, set per environment, and only the origin-pull label is allowed', () => {
    assert.equal(rendered.services.api.environment.POII_CLIENT_IP_HEADER, '');
    assert.equal(rendered.services.api.environment.POII_UPLOAD_CHUNK_BYTES, '');
    assert.deepEqual(rendered.services.web.labels, { 'poii.origin-pull': 'off' });
    assert.deepEqual(rendered.services.api.labels, INERT_API_LABELS);
    const router = 'traefik.http.routers.poii-staging-a1b2c3-1-websecure.tls.options';
    const behind = render({
      POII_CLIENT_IP_HEADER: 'cf-connecting-ip',
      POII_UPLOAD_CHUNK_BYTES: String(16 * 1024 ** 2),
      POII_TRAEFIK_WEB_LABEL: `${router}=poii-origin-pull@file`,
      POII_TRAEFIK_API_LABEL: `${router.replace('-1-', '-2-')}=poii-origin-pull@file`,
    });
    assert.equal(behind.services.api.environment.POII_CLIENT_IP_HEADER, 'cf-connecting-ip');
    assert.equal(behind.services.api.environment.POII_UPLOAD_CHUNK_BYTES, String(16 * 1024 ** 2));
    assert.deepEqual(behind.services.web.labels, { [router]: 'poii-origin-pull@file' });
    fails(/POII_CLIENT_IP_HEADER stays empty by default/, c => { c.services.api.environment.POII_CLIENT_IP_HEADER = 'cf-connecting-ip'; });
    fails(/web has an unexpected label traefik\.http\.routers\.x\.middlewares/, c => { c.services.web.labels = { 'traefik.http.routers.x.middlewares': 'y' }; });
    fails(/api has an unexpected label/, c => { c.services.api.labels = { [router]: 'default' }; });
    fails(/db has an unexpected label/, c => { c.services.db.labels = { 'poii.origin-pull': 'off' }; });
  });

  test('every api router can carry the origin-pull option: eight slots, each inert by default, each only that label', () => {
    // One label per Dokploy domain on api: /health and up to seven connector paths, each a router of its own (Dokploy
    // names it <app>-<domain key>-websecure). The routers of one host must all name the option, or Traefik uses none.
    const label = slot => `traefik.http.routers.poii-staging-a1b2c3-${slot + 10}-websecure.tls.options`;
    const filled = render(Object.fromEntries(API_SLOTS.map((variable, i) => [variable, `${label(i + 1)}=poii-origin-pull@file`])));
    assert.deepEqual(filled.services.api.labels, Object.fromEntries(API_SLOTS.map((_, i) => [label(i + 1), 'poii-origin-pull@file'])));
    const all = runOn(filled);
    assert.equal(all.status, 0, all.stderr);
    // Slots left unset stay inert next to the ones in use (the connector's register domain is optional).
    const some = render({ POII_TRAEFIK_API_LABEL: `${label(1)}=poii-origin-pull@file`, POII_TRAEFIK_API_LABEL_4: `${label(4)}=poii-origin-pull@file` });
    const expected = { ...INERT_API_LABELS, [label(1)]: 'poii-origin-pull@file', [label(4)]: 'poii-origin-pull@file' };
    delete expected['poii.origin-pull'];
    delete expected['poii.origin-pull.api-4'];
    assert.deepEqual(some.services.api.labels, expected);
    assert.equal(runOn(some).status, 0);
    // Any other label in any slot fails, as does the option under another name or an inert label switched on.
    failed(runOn(render({ POII_TRAEFIK_API_LABEL_5: 'traefik.http.routers.x.middlewares=y' })),
      /api has an unexpected label traefik\.http\.routers\.x\.middlewares/);
    failed(runOn(render({ POII_TRAEFIK_API_LABEL_8: `${label(8)}=default` })),
      /api has an unexpected label traefik\.http\.routers\.poii-staging-a1b2c3-18-websecure\.tls\.options/);
    failed(runOn(render({ POII_TRAEFIK_API_LABEL_3: 'traefik.enable=false' })), /api has an unexpected label traefik\.enable/);
    fails(/api has an unexpected label poii\.origin-pull\.api-2/, c => { c.services.api.labels['poii.origin-pull.api-2'] = 'on'; });
    fails(/api has an unexpected label poii\.origin-pull\.api-9/, c => { c.services.api.labels['poii.origin-pull.api-9'] = 'off'; });
    // The extra slots are api's: web has one router, and its only inert label is the plain one.
    fails(/web has an unexpected label poii\.origin-pull\.api-2/, c => { c.services.web.labels = { 'poii.origin-pull.api-2': 'off' }; });
  });

  test('the existing invariants still hold', () => {
    fails(/web publishes a host port/, c => { c.services.web.ports = [{ target: 3000, published: '3000' }]; });
    fails(/Backend network must be internal/, c => { c.networks.backend.internal = false; });
    fails(/AI stays off/, c => { c.services.api.environment.POII_AI_ENABLED = 'true'; });
  });

  test('the metrics token reaches the API only, and has no default', () => {
    assert.equal(rendered.services.api.environment.POII_METRICS_TOKEN, '');
    assert.equal(render({ POII_METRICS_TOKEN: 'set-per-environment' }).services.api.environment.POII_METRICS_TOKEN, 'set-per-environment');
    fails(/POII_METRICS_TOKEN must have no default/, c => { c.services.api.environment.POII_METRICS_TOKEN = 'baked-in'; });
    fails(/web must not receive POII_METRICS_TOKEN/, c => { c.services.web.environment.POII_METRICS_TOKEN = ''; });
    fails(/migrate must not receive POII_METRICS_TOKEN/, c => { c.services.migrate.environment.POII_METRICS_TOKEN = 'x'; });
  });

  test('the connector reaches the API only, and is off with registration closed by default', () => {
    const api = rendered.services.api.environment;
    assert.equal(api.POII_CONNECTOR_ENABLED, 'false');
    assert.equal(api.POII_CONNECTOR_OPEN_REGISTRATION, 'false');
    // Empty numbers keep the API's own defaults (apps/api/src/auth/settings.ts reads an empty value as unset).
    for (const key of ['POII_CONNECTOR_ACCESS_TOKEN_MINUTES', 'POII_CONNECTOR_REFRESH_TOKEN_DAYS', 'POII_CONNECTOR_RATE_LIMIT_PER_MINUTE']) {
      assert.equal(api[key], '', key);
    }
    const on = render({
      POII_CONNECTOR_ENABLED: 'true',
      POII_API_BASE_URL: 'https://poii.example.test',
      POII_CONNECTOR_ACCESS_TOKEN_MINUTES: '10',
      POII_CONNECTOR_RATE_LIMIT_PER_MINUTE: '30',
    }).services;
    assert.equal(on.api.environment.POII_CONNECTOR_ENABLED, 'true');
    assert.equal(on.api.environment.POII_API_BASE_URL, 'https://poii.example.test');
    assert.equal(on.api.environment.POII_CONNECTOR_ACCESS_TOKEN_MINUTES, '10');
    assert.equal(on.api.environment.POII_CONNECTOR_RATE_LIMIT_PER_MINUTE, '30');
    for (const name of ['db', 'storage-init', 'migrate', 'web']) {
      assert.ok(!JSON.stringify(on[name]).includes('POII_CONNECTOR_'), `${name} receives nothing of it`);
    }
    fails(/POII_CONNECTOR_ENABLED must default to false/, c => { c.services.api.environment.POII_CONNECTOR_ENABLED = 'true'; });
    fails(/POII_CONNECTOR_OPEN_REGISTRATION must default to false/, c => { c.services.api.environment.POII_CONNECTOR_OPEN_REGISTRATION = 'true'; });
    fails(/api must receive POII_CONNECTOR_ENABLED/, c => { delete c.services.api.environment.POII_CONNECTOR_ENABLED; });
    fails(/web must not receive POII_CONNECTOR_ENABLED/, c => { c.services.web.environment.POII_CONNECTOR_ENABLED = 'false'; });
    fails(/migrate must not receive POII_CONNECTOR_RATE_LIMIT_PER_MINUTE/, c => { c.services.migrate.environment.POII_CONNECTOR_RATE_LIMIT_PER_MINUTE = '60'; });
  });

  test('saving chats from connected tools reaches the API only, and is off with the API\'s own limits by default', () => {
    const api = rendered.services.api.environment;
    assert.equal(api.POII_CAPTURE_ENABLED, 'false');
    for (const key of ['POII_CAPTURE_MAX_MESSAGE_CHARS', 'POII_CAPTURE_MAX_CHAT_CHARS', 'POII_CAPTURE_RATE_LIMIT_PER_MINUTE']) {
      assert.equal(api[key], '', key);
    }
    const on = render({ POII_CAPTURE_ENABLED: 'true', POII_CAPTURE_RATE_LIMIT_PER_MINUTE: '30' }).services;
    assert.equal(on.api.environment.POII_CAPTURE_ENABLED, 'true');
    assert.equal(on.api.environment.POII_CAPTURE_RATE_LIMIT_PER_MINUTE, '30');
    for (const name of ['db', 'storage-init', 'migrate', 'web']) {
      assert.ok(!JSON.stringify(on[name]).includes('POII_CAPTURE_'), `${name} receives nothing of it`);
    }
    fails(/POII_CAPTURE_ENABLED must default to false/, c => { c.services.api.environment.POII_CAPTURE_ENABLED = 'true'; });
    fails(/api must receive POII_CAPTURE_ENABLED/, c => { delete c.services.api.environment.POII_CAPTURE_ENABLED; });
    fails(/POII_CAPTURE_MAX_CHAT_CHARS must have no default/, c => { c.services.api.environment.POII_CAPTURE_MAX_CHAT_CHARS = '10000'; });
    fails(/web must not receive POII_CAPTURE_ENABLED/, c => { c.services.web.environment.POII_CAPTURE_ENABLED = 'false'; });
  });

  test('error tracking reaches the API and the web app only, and has no default', () => {
    const dsn = 'https://publickey@errors.example.com/1';
    for (const name of ['api', 'web']) {
      assert.equal(rendered.services[name].environment.POII_ERROR_TRACKING_DSN, '', name);
      assert.equal(rendered.services[name].environment.POII_ERROR_TRACKING_ENVIRONMENT, '', name);
    }
    const set = render({ POII_ERROR_TRACKING_DSN: dsn, POII_ERROR_TRACKING_ENVIRONMENT: 'staging' });
    for (const name of ['api', 'web']) {
      assert.equal(set.services[name].environment.POII_ERROR_TRACKING_DSN, dsn, name);
      assert.equal(set.services[name].environment.POII_ERROR_TRACKING_ENVIRONMENT, 'staging', name);
    }
    for (const name of ['db', 'storage-init', 'migrate']) {
      assert.ok(!JSON.stringify(set.services[name]).includes('POII_ERROR_TRACKING'), `${name} receives nothing of it`);
    }
    fails(/POII_ERROR_TRACKING_DSN must have no default on api/, c => { c.services.api.environment.POII_ERROR_TRACKING_DSN = dsn; });
    fails(/POII_ERROR_TRACKING_DSN must have no default on web/, c => { c.services.web.environment.POII_ERROR_TRACKING_DSN = dsn; });
    fails(/POII_ERROR_TRACKING_ENVIRONMENT must have no default on web/, c => { c.services.web.environment.POII_ERROR_TRACKING_ENVIRONMENT = 'production'; });
    fails(/migrate must not receive POII_ERROR_TRACKING_DSN/, c => { c.services.migrate.environment.POII_ERROR_TRACKING_DSN = ''; });
    fails(/db must not receive POII_ERROR_TRACKING_ENVIRONMENT/, c => { c.services.db.environment.POII_ERROR_TRACKING_ENVIRONMENT = ''; });
    fails(/storage-init must not receive POII_ERROR_TRACKING_DSN/, c => { c.services['storage-init'].environment = { POII_ERROR_TRACKING_DSN: '' }; });
    fails(/web must receive POII_ERROR_TRACKING_DSN/, c => { delete c.services.web.environment.POII_ERROR_TRACKING_DSN; });
  });

  test('the real Dockerfiles end with the unprivileged user node', () => {
    for (const file of ['apps/api/Dockerfile', 'apps/web/Dockerfile']) {
      const lines = readFileSync(join(REPO, file), 'utf8').split('\n').map(line => line.trim());
      const lastFrom = lines.findLastIndex(line => /^FROM\s/i.test(line));
      assert.ok(lines.slice(lastFrom).includes('USER node'), `${file} final stage runs as node`);
    }
  });
});
