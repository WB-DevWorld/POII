// The connector's settings page (/settings/connector, ADR-0015 §13): the owner registers the assistants that may reach
// POII as a remote MCP server, disables one, and revokes one connection. This file holds that page's words and checks,
// pure so they are unit tested (test/connector-clients.test.ts). The API decides everything that matters (who may,
// which callback URLs, what a client gets): apps/api/src/modules/connector. These checks only spare a round trip and
// put the API's refusals into plain words.
import type { ConnectorClientView, ConnectorGrantView } from '@poii/contracts';
import type { Problem } from './api';

/** As CreateConnectorClientRequest allows: a name of 1 to 100 characters, 1 to 10 callback URLs of at most 2048. */
export const CLIENT_NAME_MAX = 100;
export const CALLBACK_URLS_MAX = 10;
export const CALLBACK_URL_MAX = 2048;

/**
 * The callback URL each assistant uses, as docs/api.md ("Connector", "Exposing it") lists them, shown as a hint on the
 * form. The assistant's own connector settings have the last word.
 */
export const KNOWN_CALLBACKS: { assistant: string; urls: string[]; note?: string }[] = [
  { assistant: 'claude.ai, and its desktop and phone apps', urls: ['https://claude.ai/api/mcp/auth_callback'] },
  { assistant: 'ChatGPT', urls: ['https://chatgpt.com/connector_platform_oauth_redirect'], note: 'or the one its connector settings show' },
  { assistant: 'Claude Code, on your own computer', urls: ['http://127.0.0.1/callback', 'http://localhost/callback'], note: 'both; any port matches' },
];

/** The body of POST /v1/connector/clients, from the form. */
export type Registration = { name: string; redirectUris: string[]; confidential: boolean };

/** What was typed, put back into the form when it is refused (without JavaScript the page is drawn again). */
export type RegistrationValues = { name: string; callbacks: string; confidential: boolean };

export type ParsedRegistration = { ok: true; body: Registration } | { ok: false; message: string; values: RegistrationValues };

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value : '';
};

/** The callback URLs as typed: one per line (spaces or commas between them work too), blanks and repeats left out. */
export function callbackLines(typed: string): string[] {
  const seen = new Set<string>();
  for (const part of typed.split(/[\s,]+/)) if (part) seen.add(part);
  return [...seen];
}

/** Reads the registration form. Refuses only what the API would refuse anyway, in plainer words. */
export function parseRegistration(fd: FormData): ParsedRegistration {
  const values: RegistrationValues = { name: text(fd, 'name'), callbacks: text(fd, 'callbacks'), confidential: fd.get('confidential') === 'on' };
  const refuse = (message: string): ParsedRegistration => ({ ok: false, message, values });
  const name = values.name.trim();
  if (!name) return refuse('Give the assistant a name, for example the name of the assistant and where it runs.');
  if (name.length > CLIENT_NAME_MAX) return refuse(`A name has at most ${CLIENT_NAME_MAX} characters.`);
  const urls = callbackLines(values.callbacks);
  if (urls.length === 0) return refuse('Enter the callback URL the assistant uses. The hint under the field lists the known ones.');
  if (urls.length > CALLBACK_URLS_MAX) return refuse(`At most ${CALLBACK_URLS_MAX} callback URLs for one assistant.`);
  for (const url of urls) {
    if (url.length > CALLBACK_URL_MAX) return refuse(`A callback URL has at most ${CALLBACK_URL_MAX} characters.`);
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return refuse(`“${url}” is not a web address. A callback URL starts with https://.`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return refuse(`“${url}” is not a web address. A callback URL starts with https://.`);
  }
  return { ok: true, body: { name, redirectUris: urls, confidential: values.confidential } };
}

/** A client id as Better Auth makes them (letters, digits, - and _), checked before it goes into the API's path. */
const CLIENT_ID = /^[A-Za-z0-9_-]{1,200}$/;
export const isClientId = (value: string) => CLIENT_ID.test(value);

/** The registered assistants: those in use first, then the disabled ones; each group newest first, as the API gives them. */
export function orderClients(clients: readonly ConnectorClientView[]): ConnectorClientView[] {
  return [...clients.filter(c => !c.disabled), ...clients.filter(c => c.disabled)];
}

/** The connections: active ones first, then the revoked ones; each group newest first, as the API gives them. */
export function orderGrants(grants: readonly ConnectorGrantView[]): ConnectorGrantView[] {
  return [...grants.filter(g => g.state === 'active'), ...grants.filter(g => g.state !== 'active')];
}

/** How many active connections each client has. */
export function activeConnections(grants: readonly ConnectorGrantView[]): Map<string, number> {
  const count = new Map<string, number>();
  for (const g of grants) if (g.state === 'active') count.set(g.clientId, (count.get(g.clientId) ?? 0) + 1);
  return count;
}

/** What the page shows for a list it could not load: the connector off, not allowed, or a plain problem. */
export type ListState = 'off' | 'not_allowed' | 'problem';

/**
 * Every connector route answers 404 while the connector is off (POII_CONNECTOR_ENABLED is not true), and 403
 * `role_not_allowed` to someone without `manage_connectors`. Anything else is a real problem, shown as one.
 */
export function listState(problem: Problem): ListState {
  if (problem.status === 404) return 'off';
  if (problem.code === 'role_not_allowed' || problem.code === 'forbidden') return 'not_allowed';
  return 'problem';
}

/** The page's words for the API's refusals of an action; anything else is shown as the API said it. */
export function connectorProblem(problem: Problem, action: 'register' | 'disable' | 'revoke'): Problem {
  if (problem.code === 'role_not_allowed' || problem.code === 'forbidden') {
    return { ...problem, message: 'Only the owner registers assistants, disables them and revokes connections.' };
  }
  if (problem.status === 404) {
    const message = {
      register: 'The connector is off now, so nothing was registered.',
      disable: 'That assistant is not registered any more, or the connector is off now.',
      revoke: 'That connection is not there any more, or the connector is off now.',
    }[action];
    return { ...problem, message };
  }
  if (problem.code === 'invalid_redirect_uri') {
    return {
      ...problem,
      message:
        'Nothing was registered. The callback URLs must all start with https://, or all be on your own computer (http://127.0.0.1 or http://localhost), not both. A # part, a user name or a password in them is refused too.',
    };
  }
  if (problem.code === 'invalid_client_metadata') {
    return { ...problem, message: `Nothing was registered: ${problem.message}` };
  }
  return problem;
}
