'use server';

// Allowing or denying an assistant on the connector's consent page (ADR-0015 §13). PLACEHOLDER until the Design
// session draws this screen: the API decides everything (who may connect, the signed request, the scopes); this only
// passes the person's answer on and sends the browser where the API says, back to the assistant.
import { redirect } from 'next/navigation';
import type { ConnectorDecisionResponse } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem } from '@/lib/api';

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value : '';
};

export async function decideConnectorAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const oauthQuery = text(fd, 'oauthQuery');
  const decision = text(fd, 'decision');
  if (!oauthQuery || (decision !== 'allow' && decision !== 'deny')) {
    return { ok: false, problem: { code: 'invalid_input', message: 'Choose Allow or Deny.' } };
  }
  let answer: ConnectorDecisionResponse;
  try {
    answer = await apiJson<ConnectorDecisionResponse>('/v1/connector/authorization', { method: 'POST', body: { oauthQuery, decision } });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  let target: URL;
  try {
    target = new URL(answer.redirectTo);
  } catch {
    return { ok: false, problem: { code: 'connector_request_invalid', message: 'The assistant gave no address to return to.' } };
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') {
    return { ok: false, problem: { code: 'connector_request_invalid', message: 'The assistant gave no address to return to.' } };
  }
  // Back to the assistant (its registered redirect URI, checked by the API): an absolute address on another site.
  redirect(target.href);
}
