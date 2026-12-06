import type { APIRequestContext, APIResponse } from '@playwright/test';

// An agent with an owner token, for the browser tests, kept out of Playwright's trace and HTML report.
//
// A trace records every call of a Playwright API context (the `request` fixture and `request.newContext()` alike)
// with its headers and bodies, and the HTML report keeps every step's title, which for `expect(value, message)` is
// the message. CI uploads the report of a failed smoke run (ci.yml, poii-smoke-report) only when
// infra/scripts/artifact-scan.sh finds nothing in it. A token made and used through a Playwright context would be in
// it as the body of POST /v1/tokens (the scan's generic-api-key rule reads `"secret":"poii_…"` as a key, so the
// report of the failure is not uploaded), as the agent's Bearer header (no rule sees that), and in the title of any
// expect whose message quotes the response. Node's own fetch is not traced: the token is made and used here, and
// neither the secret nor a response that holds it reaches an expect message.
//
// Under local-owner (as in CI) the owner's call needs no credential.

export type AgentResponse = Pick<APIResponse, 'ok' | 'status' | 'text' | 'json'>;

/** What the tests ask of an agent: the calls of a Playwright API context they use, answered outside the trace. */
export type UntracedAgent = {
  get(path: string): Promise<AgentResponse>;
  post(path: string, options: { data: unknown }): Promise<AgentResponse>;
  patch(path: string, options: { data: unknown }): Promise<AgentResponse>;
  dispose(): Promise<void>;
};

/** Either kind of API caller, for a test's own `post` helper. */
export type ApiCaller = APIRequestContext | UntracedAgent;

async function call(url: string, method: string, headers: Record<string, string>, data?: unknown): Promise<AgentResponse> {
  const response = await fetch(url, {
    method,
    headers: data === undefined ? headers : { ...headers, 'content-type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const text = await response.text();
  return {
    ok: () => response.ok,
    status: () => response.status,
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

/** Makes an owner token as the owner, and returns an agent that calls the API with it. */
export async function untracedAgent(apiUrl: string, token: { name: string; scopes: string[]; expiresAt: string }): Promise<UntracedAgent> {
  const created = await call(`${apiUrl}/v1/tokens`, 'POST', {}, token);
  // Only a refusal's body is quoted: a created token's body is its secret.
  if (!created.ok()) throw new Error(`/v1/tokens: ${created.status()} ${await created.text()}`);
  const { secret } = (await created.json()) as { secret: string };
  const auth = { authorization: `Bearer ${secret}` };
  return {
    get: path => call(`${apiUrl}${path}`, 'GET', auth),
    post: (path, { data }) => call(`${apiUrl}${path}`, 'POST', auth, data),
    patch: (path, { data }) => call(`${apiUrl}${path}`, 'PATCH', auth, data),
    dispose: async () => undefined,
  };
}
