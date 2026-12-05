'use server';

// Assistants (ADR-0015 §13), the owner's: register an assistant as a client of the connector, disable one, revoke one
// connection. PLACEHOLDER until the Design session draws this screen (see page.tsx). The API decides everything: who may
// (`manage_connectors`), which callback URLs, what a client gets. A confidential client's secret comes back from the API
// in this one response: it goes into the action's answer, to be shown this once, and nowhere else (not logged, not
// stored, never put back into the form). Never sent with an Idempotency-Key: the API never stores these replies.
import { revalidatePath } from 'next/cache';
import type { CreatedConnectorClientResponse } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem, type Problem } from '@/lib/api';
import { connectorProblem, isClientId, parseRegistration, type RegistrationValues } from '@/lib/connector-clients';

/** The answer of a registration: the new client's ID and, for a confidential client, its secret, shown once. */
export type RegisterState =
  | { ok: true; clientId: string; name: string; secret: string | null; redirectUris: string[] }
  | { ok: false; problem: Problem; values: RegistrationValues }
  | null;

const ID = /^[0-9a-f-]{36}$/i;
const PATH = '/settings/connector';

export async function registerClientAction(_state: RegisterState, fd: FormData): Promise<RegisterState> {
  const parsed = parseRegistration(fd);
  if (!parsed.ok) return { ok: false, problem: { code: 'invalid_input', message: parsed.message }, values: parsed.values };
  let created: CreatedConnectorClientResponse;
  try {
    created = await apiJson<CreatedConnectorClientResponse>('/v1/connector/clients', { method: 'POST', body: parsed.body });
  } catch (error) {
    return {
      ok: false,
      problem: connectorProblem(toProblem(error), 'register'),
      values: { name: parsed.body.name, callbacks: parsed.body.redirectUris.join('\n'), confidential: parsed.body.confidential },
    };
  }
  revalidatePath(PATH);
  return {
    ok: true,
    clientId: created.client.clientId,
    name: created.client.name,
    secret: created.clientSecret,
    redirectUris: created.client.redirectUris,
  };
}

export async function disableClientAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const clientId = String(fd.get('clientId') ?? '');
  if (!isClientId(clientId)) return { ok: false, problem: { code: 'invalid_input', message: 'Unknown assistant.' } };
  try {
    await apiJson(`/v1/connector/clients/${encodeURIComponent(clientId)}`, { method: 'DELETE' });
  } catch (error) {
    return { ok: false, problem: connectorProblem(toProblem(error), 'disable') };
  }
  revalidatePath(PATH);
  return { ok: true, message: 'Disabled. It can no longer connect, and every connection it had stopped on its next request.' };
}

export async function revokeConnectionAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = String(fd.get('connectionId') ?? '');
  if (!ID.test(id)) return { ok: false, problem: { code: 'invalid_input', message: 'Unknown connection.' } };
  try {
    await apiJson(`/v1/connector/grants/${id}`, { method: 'DELETE' });
  } catch (error) {
    return { ok: false, problem: connectorProblem(toProblem(error), 'revoke') };
  }
  revalidatePath(PATH);
  return { ok: true, message: 'Revoked. The assistant stops on its next request. To use it again, connect it again from the assistant.' };
}
