import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConnectorClientView, ConnectorGrantView } from '@poii/contracts';
import {
  activeConnections, CALLBACK_URLS_MAX, callbackLines, connectorProblem, isClientId, KNOWN_CALLBACKS, listState, orderClients, orderGrants,
  parseRegistration,
} from '../src/lib/connector-clients';

// The Assistants page (ADR-0015 §13): its form, its order and its words for the API's answers. The API's own rules:
// apps/api/test/connector.api.test.ts. The page in a browser: connector-settings.signin.spec.ts.

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [name, value] of Object.entries(fields)) fd.set(name, value);
  return fd;
};

test('a registration is read from the form: the name trimmed, one callback URL per line, a secret only when ticked', () => {
  const parsed = parseRegistration(form({ name: '  Team assistant ', callbacks: 'https://assistant.example.test/callback\r\n\r\n' }));
  assert.deepEqual(parsed, { ok: true, body: { name: 'Team assistant', redirectUris: ['https://assistant.example.test/callback'], confidential: false } });
  const two = parseRegistration(form({ name: 'On this computer', callbacks: 'http://127.0.0.1/callback\nhttp://localhost/callback\nhttp://127.0.0.1/callback', confidential: 'on' }));
  assert.deepEqual(two, { ok: true, body: { name: 'On this computer', redirectUris: ['http://127.0.0.1/callback', 'http://localhost/callback'], confidential: true } });
  assert.deepEqual(callbackLines(' https://a.example.test/cb, https://b.example.test/cb  https://a.example.test/cb '), ['https://a.example.test/cb', 'https://b.example.test/cb']);
});

test('a registration the API would refuse is refused in words, and what was typed comes back', () => {
  const refused = (fields: Record<string, string>) => {
    const parsed = parseRegistration(form(fields));
    assert.equal(parsed.ok, false, JSON.stringify(fields));
    return parsed as Extract<typeof parsed, { ok: false }>;
  };
  assert.match(refused({ name: '   ', callbacks: 'https://a.example.test/cb' }).message, /Give the assistant a name/);
  assert.match(refused({ name: 'x'.repeat(101), callbacks: 'https://a.example.test/cb' }).message, /at most 100 characters/);
  assert.match(refused({ name: 'A', callbacks: '  \n ' }).message, /Enter the callback URL/);
  const many = Array.from({ length: CALLBACK_URLS_MAX + 1 }, (_, i) => `https://a.example.test/cb${i}`).join('\n');
  assert.match(refused({ name: 'A', callbacks: many }).message, /At most 10 callback URLs/);
  assert.match(refused({ name: 'A', callbacks: `https://a.example.test/${'x'.repeat(2048)}` }).message, /at most 2048 characters/);
  for (const bad of ['assistant.example.test/cb', 'ftp://a.example.test/cb', 'javascript:alert(1)']) {
    assert.match(refused({ name: 'A', callbacks: bad }).message, /is not a web address/, bad);
  }
  const back = refused({ name: ' Mine ', callbacks: 'not a url', confidential: 'on' });
  assert.deepEqual(back.values, { name: ' Mine ', callbacks: 'not a url', confidential: true });
});

test('the known callback URLs are the ones docs/api.md lists, each a web address the API takes', () => {
  const urls = KNOWN_CALLBACKS.flatMap(k => k.urls);
  assert.deepEqual(urls, ['https://claude.ai/api/mcp/auth_callback', 'https://chatgpt.com/connector_platform_oauth_redirect', 'http://127.0.0.1/callback', 'http://localhost/callback']);
  for (const known of KNOWN_CALLBACKS) {
    const parsed = parseRegistration(form({ name: known.assistant.slice(0, 100), callbacks: known.urls.join('\n') }));
    assert.equal(parsed.ok, true, known.assistant);
  }
});

test('a client id goes into the API path only when it has the shape Better Auth gives it', () => {
  assert.ok(isClientId('qWERtyUIop-asd_fGHjkl12'));
  for (const bad of ['', '../grants', 'a/b', 'a b', 'a%2Fb', 'x'.repeat(201)]) assert.equal(isClientId(bad), false, bad);
});

const client = (clientId: string, disabled: boolean): ConnectorClientView => ({
  clientId, name: clientId, redirectUris: ['https://a.example.test/cb'], confidential: false, registeredBy: 'owner', disabled, createdAt: null,
});
const grant = (id: string, clientId: string, state: ConnectorGrantView['state']): ConnectorGrantView => ({
  id, clientId, clientName: clientId, scopes: ['read'], assistantActorId: id, assistantDisplayName: `${clientId}, through the connector`,
  createdByActorId: id, state, createdAt: '2026-12-05T10:00:00.000Z', lastUsedAt: null, revokedAt: state === 'revoked' ? '2026-12-05T11:00:00.000Z' : null,
  revokedByActorId: null,
});

test('assistants in use come before disabled ones, and active connections before revoked ones, each in the API’s order', () => {
  assert.deepEqual(orderClients([client('c', true), client('b', false), client('a', true), client('d', false)]).map(c => c.clientId), ['b', 'd', 'c', 'a']);
  const grants = [grant('1', 'a', 'revoked'), grant('2', 'a', 'active'), grant('3', 'b', 'active'), grant('4', 'a', 'active')];
  assert.deepEqual(orderGrants(grants).map(g => g.id), ['2', '3', '4', '1']);
  assert.deepEqual([...activeConnections(grants)], [['a', 2], ['b', 1]]);
});

test('a list the API refuses: 404 means the connector is off, 403 that only the owner may, anything else is a problem', () => {
  assert.equal(listState({ code: 'not_found', message: 'Not found', status: 404 }), 'off');
  assert.equal(listState({ code: 'http_404', message: 'x', status: 404 }), 'off');
  assert.equal(listState({ code: 'role_not_allowed', message: 'x', status: 403 }), 'not_allowed');
  assert.equal(listState({ code: 'api_unreachable', message: 'x' }), 'problem');
  assert.equal(listState({ code: 'internal_error', message: 'x', status: 500 }), 'problem');
});

test('an action the API refuses is put in the page’s words; the code stays as it was', () => {
  const redirect = connectorProblem({ code: 'invalid_redirect_uri', message: 'Redirect URIs must all use https', status: 400 }, 'register');
  assert.equal(redirect.code, 'invalid_redirect_uri');
  assert.match(redirect.message, /^Nothing was registered\. The callback URLs must all start with https:\/\//);
  assert.match(connectorProblem({ code: 'role_not_allowed', message: 'x', status: 403 }, 'revoke').message, /Only the owner/);
  assert.match(connectorProblem({ code: 'not_found', message: 'x', status: 404 }, 'register').message, /connector is off now/);
  assert.match(connectorProblem({ code: 'not_found', message: 'x', status: 404 }, 'disable').message, /not registered any more/);
  assert.match(connectorProblem({ code: 'not_found', message: 'x', status: 404 }, 'revoke').message, /connection is not there any more/);
  assert.equal(connectorProblem({ code: 'invalid_client_metadata', message: 'bad name', status: 400 }, 'register').message, 'Nothing was registered: bad name');
  const other = { code: 'api_timeout', message: 'The API did not answer within 10 seconds.' };
  assert.deepEqual(connectorProblem(other, 'register'), other);
});
