// Release policy (the gap noted in #189): the AI settings decide spending, and the identity settings decide who gets
// in, so they are read only in files the release policy gates in their class: apps/api/src/ai/settings.ts
// (spending-and-caps) and apps/api/src/auth/settings.ts (identity-auth-permissions-tokens). config.ts is routine: it
// composes them into Settings and re-exports their names. This test reads every source file under apps/api/src and
// fails when a file reads one of those settings but the repository's own classifier (.github/release-policy/
// check-coverage.mjs, the same matcher as the classify workflow) does not gate that file in the setting's class, and
// when config() changes a value those files return. No database. This test is itself gated as
// release-workflows-and-policy (risk-classes.json v10), so a routine PR cannot weaken it.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { gatedClasses, loadPolicy } from '../../../.github/release-policy/check-coverage.mjs';
import { aiConfig, aiEnabledSetting } from '../src/ai/settings.js';
import {
  accessLobbySettings, authSettings, connectorSettings, identitySettings, metricsTokenSetting, webBaseUrlSetting,
} from '../src/auth/settings.js';
import { config } from '../src/config.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_DIR = 'apps/api/src';

/** Each gated class and the settings only its files may read. Every entry is a prefix: it covers the names it starts. */
const GROUPS = [
  {
    gatedClass: 'spending-and-caps',
    what: 'AI settings (caps, limits, models, keys, the request-text log)',
    home: 'apps/api/src/ai/settings.ts',
    prefixes: ['POII_AI_', 'ANTHROPIC_', 'OPENAI_'],
  },
  {
    gatedClass: 'identity-auth-permissions-tokens',
    what: 'identity settings (adapter, owner, sessions, client address, web address, AccessLobby, connector, metrics secret, audit log)',
    home: 'apps/api/src/auth/settings.ts',
    prefixes: [
      'POII_IDENTITY_ADAPTER', 'POII_ALLOW_LOCAL_OWNER_REMOTE', 'POII_OWNER_', 'POII_SESSION_', 'POII_TRUST_PROXY',
      'POII_CLIENT_IP_HEADER', 'POII_API_BASE_URL', 'WEB_BASE_URL', 'POII_ACCESSLOBBY_', 'POII_CONNECTOR_', 'BETTER_AUTH_',
      'POII_METRICS_TOKEN', 'POII_AUDIT_', 'POII_TEAM_',
    ],
  },
].map(group => ({ ...group, pattern: new RegExp(`^(?:${group.prefixes.join('|')})[A-Z0-9_]*$`) }));

/**
 * Files that may read one of these settings without being gated in its class, each with the reason. Only a file that
 * names a setting for another purpose (a list of names to redact, say) belongs here, never one that decides a value.
 */
const ALLOWED: Record<string, string> = {};

/** The TypeScript sources under apps/api/src, as repository paths with forward slashes. */
function sourceFiles(): string[] {
  return readdirSync(join(repoRoot, SOURCE_DIR), { recursive: true, encoding: 'utf8' })
    .map(path => `${SOURCE_DIR}/${path.replace(/\\/g, '/')}`)
    .filter(path => path.endsWith('.ts') && !path.endsWith('.d.ts') && !/\.test\./.test(path))
    .sort();
}

/**
 * The setting names a source reads: `env.NAME`, `const { NAME } = env`, a string that is a name (`env['NAME']`,
 * `numberEnv(env, 'NAME', …)`, `key('NAME')`) or the start of a template that builds one (`` `POII_AI_${…}` ``).
 * Comments, and messages that only mention a name, are not reads.
 */
function settingNames(path: string, text: string): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const key = ts.isBindingElement(node) ? node.propertyName ?? node.name : undefined;
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)) found.push(node.name.text);
    else if (key && ts.isIdentifier(key)) found.push(key.text);
    else if (ts.isStringLiteralLike(node)) found.push(node.text);
    else if (ts.isTemplateExpression(node)) found.push(node.head.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found.filter(name => GROUPS.some(group => group.pattern.test(name)));
}

test('the scan finds setting reads and ignores mentions', () => {
  const sample = [
    '// POII_AI_ENABLED in a comment is not a read',
    "const a = env.POII_AI_ENABLED === 'true';",
    "const b = numberEnv(env, 'POII_AI_MAX_INPUT_CHARS', 100_000, 100, 2_000_000);",
    'const c = env[`POII_SESSION_TTL_HOURS`];',
    'const d = `POII_AI_${provider.toUpperCase()}_MODEL`;',
    'const { POII_TRUST_PROXY: trust } = process.env;',
    "throw new Error('POII_SESSION_SECRET is required');",
    'const e = `POII_ACCESSLOBBY_* is set but ${name} is not`;',
  ].join('\n');
  assert.deepEqual(settingNames('sample.ts', sample),
    ['POII_AI_ENABLED', 'POII_AI_MAX_INPUT_CHARS', 'POII_SESSION_TTL_HOURS', 'POII_AI_', 'POII_TRUST_PROXY']);
});

test('every file that reads an AI or identity setting is gated in that setting\'s class', () => {
  const policy = loadPolicy();
  const files = sourceFiles();
  assert.ok(files.length > 50, `the scan sees the API sources (${files.length} files)`);
  const readers = new Map(GROUPS.map(group => [group.gatedClass, [] as string[]]));
  const problems: string[] = [];
  for (const file of files) {
    const names = settingNames(file, readFileSync(join(repoRoot, file), 'utf8'));
    for (const group of GROUPS) {
      const read = [...new Set(names.filter(name => group.pattern.test(name)))];
      if (read.length === 0) continue;
      readers.get(group.gatedClass)!.push(file);
      if (file in ALLOWED) continue;
      const classes: string[] = gatedClasses(file, policy);
      if (classes.includes(group.gatedClass)) continue;
      problems.push(`${file} reads ${read.join(', ')} but is ${classes.length ? `gated only as ${classes.join(', ')}` : 'routine'}: `
        + `${group.what} are read only in paths gated as ${group.gatedClass}, such as ${group.home}`);
    }
  }
  assert.equal(problems.length, 0, `\n${problems.join('\n')}`);
  for (const group of GROUPS) assert.ok(readers.get(group.gatedClass)!.length > 0, `the scan finds where the ${group.what} are read`);
  for (const file of Object.keys(ALLOWED)) assert.ok(files.includes(file), `${file} is allowed but no longer exists`);
});

test('config() takes the gated settings as those files return them', () => {
  const envs: NodeJS.ProcessEnv[] = [
    {},
    {
      POII_AI_ENABLED: 'true', ANTHROPIC_API_KEY: 'test-key', POII_AI_PROVIDER_DEFAULT: 'openai', POII_AI_MONTHLY_CAP_USD_OPENAI: '7',
      POII_AI_DAILY_CAP_USD_ANTHROPIC: '0.5', POII_AI_LOG_REQUEST_TEXT: 'true', POII_AI_MAX_INPUT_CHARS: '5000', POII_AI_OPENAI_MODEL_TOP: 'model-x',
    },
    {
      POII_IDENTITY_ADAPTER: 'local-signin', POII_SESSION_SECRET: 'x'.repeat(32), POII_SESSION_TTL_HOURS: '12', POII_OWNER_LOGIN: 'owner.b',
      POII_OWNER_DISPLAY_NAME: 'Owner B', POII_ALLOW_LOCAL_OWNER_REMOTE: 'true', POII_TRUST_PROXY: 'true', POII_CLIENT_IP_HEADER: 'cf-connecting-ip',
      POII_API_BASE_URL: 'https://api.poii.test', WEB_BASE_URL: 'https://poii.test', POII_ACCESSLOBBY_ISSUER: 'https://lobby.test',
      POII_ACCESSLOBBY_CLIENT_ID: 'poii', POII_ACCESSLOBBY_API_URL: 'https://lobby.test/api',
      POII_ACCESSLOBBY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), POII_CONNECTOR_ENABLED: 'true',
      POII_CONNECTOR_ACCESS_TOKEN_MINUTES: '5', POII_METRICS_TOKEN: 'm'.repeat(40),
    },
  ];
  for (const values of envs) {
    const env = { DATABASE_URL: 'postgres://localhost/poii', ...values };
    const settings = config(env);
    const identity = identitySettings(env);
    assert.deepEqual(
      { identityAdapter: settings.identityAdapter, allowLocalOwnerRemote: settings.allowLocalOwnerRemote, ownerDisplayName: settings.ownerDisplayName },
      identity);
    assert.deepEqual(settings.auth, authSettings(env, identity.identityAdapter));
    assert.deepEqual(settings.accesslobby, accessLobbySettings(env, identity.identityAdapter));
    assert.deepEqual(settings.connector, connectorSettings(env, identity.identityAdapter, settings.auth.apiBaseUrl));
    assert.equal(settings.webBaseUrl, webBaseUrlSetting(env));
    assert.equal(settings.metricsToken, metricsTokenSetting(env));
    assert.equal(settings.aiEnabled, aiEnabledSetting(env));
    assert.deepEqual(settings.ai, aiConfig(env));
  }
});
