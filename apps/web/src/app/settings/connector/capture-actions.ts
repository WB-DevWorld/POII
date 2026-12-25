'use server';

// Saving chats from connected tools (ADR-0026 §5), the owner's controls on the Assistants page: connect Claude Code (a
// capture token, shown once), allow a connector connection of Claude or ChatGPT to save, switch saving off and on, keep
// a connection's new chats away from AI (only tighter), stop saving, and show a chat's newest messages now. The API
// decides everything (`manage_connectors`; apps/api/src/modules/connector/capture.service.ts).
//
// The capture token's secret comes back from the API in one reply only. It goes into this action's answer, to be shown
// this once by CaptureConnectForm, and nowhere else: it is never logged, stored, put into a URL or a redirect, or put
// back into a form. Nothing here is sent with an Idempotency-Key, so the API never keeps a reply to replay. The page is
// a POST answer when the form is sent without JavaScript, and the service worker leaves every request but a GET alone
// (public/sw.js), so the answer is kept nowhere on the device either. test/saving-chats.signin.spec.ts checks it.
import { revalidatePath } from 'next/cache';
import type { CaptureChatView, CaptureConnectionView, CreatedCaptureConnectionResponse } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem, type Problem } from '@/lib/api';
import { captureProblem, isId, parseConnectAssistant, parseConnectHook, type CaptureAction, type ConnectValues } from '@/lib/connector-capture';

/** The answer of "Connect Claude Code": the new connection and its capture token's secret, shown once. */
export type ConnectHookState =
  | { ok: true; connectionId: string; secret: string; expiresAt: string | null }
  | { ok: false; problem: Problem; values: ConnectValues }
  | null;

const PATH = '/settings/connector';

const refused = (problem: Problem): ActionState => ({ ok: false, problem });

export async function connectClaudeCodeAction(_state: ConnectHookState, fd: FormData): Promise<ConnectHookState> {
  const parsed = parseConnectHook(fd);
  if (!parsed.ok) return { ok: false, problem: { code: 'invalid_input', message: parsed.message }, values: parsed.values };
  let created: CreatedCaptureConnectionResponse;
  try {
    created = await apiJson<CreatedCaptureConnectionResponse>('/v1/captures/connections', { method: 'POST', body: parsed.body });
  } catch (error) {
    return {
      ok: false,
      problem: captureProblem(toProblem(error), 'connect'),
      values: { aiAllowed: String(parsed.body.aiAllowed), days: String(fd.get('days') ?? ''), grant: '' },
    };
  }
  revalidatePath(PATH);
  if (!created.secret) {
    // Never expected for Claude Code: without its token the hook cannot save. Said, not hidden.
    return {
      ok: false,
      problem: { code: 'capture_no_token', message: 'Claude Code was connected, but no capture token came back. Stop saving for it below and connect it again.' },
      values: { aiAllowed: String(parsed.body.aiAllowed), days: '', grant: '' },
    };
  }
  return { ok: true, connectionId: created.connection.id, secret: created.secret, expiresAt: created.connection.token?.expiresAt ?? null };
}

/** Allows a connector connection of Claude or ChatGPT to save chats (§5, "Allow saving"). No secret is involved. */
export async function allowSavingAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseConnectAssistant(fd);
  if (!parsed.ok) return refused({ code: 'invalid_input', message: parsed.message });
  try {
    await apiJson('/v1/captures/connections', { method: 'POST', body: parsed.body });
  } catch (error) {
    return refused(captureProblem(toProblem(error), 'allow'));
  }
  revalidatePath(PATH);
  const name = parsed.body.tool === 'claude' ? 'Claude' : 'ChatGPT';
  return { ok: true, message: `Saving is on for this connection. Ask ${name} to save a chat to POII; it is listed here when it arrives.` };
}

async function patch(fd: FormData, body: { saving?: boolean; aiAllowed?: false }, action: CaptureAction): Promise<ActionState | CaptureConnectionView> {
  const id = String(fd.get('connectionId') ?? '');
  if (!isId(id)) return refused({ code: 'invalid_input', message: 'Unknown connection.' });
  try {
    return await apiJson<CaptureConnectionView>(`/v1/captures/connections/${id}`, { method: 'PATCH', body });
  } catch (error) {
    return refused(captureProblem(toProblem(error), action));
  }
}

/** Switches saving off or on for a connection that has not stopped (`saving` is "off" or "on"). */
export async function setSavingAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const saving = String(fd.get('saving') ?? '');
  if (saving !== 'on' && saving !== 'off') return refused({ code: 'invalid_input', message: 'Choose whether to switch saving on or off.' });
  const answer = await patch(fd, { saving: saving === 'on' }, 'saving');
  if (answer && 'ok' in answer) return answer;
  revalidatePath(PATH);
  return {
    ok: true,
    message: saving === 'on'
      ? 'Saving is on again. New messages from this tool are saved as they arrive.'
      : 'Saving is off. New messages from this tool are refused until you switch it on again; what was saved stays.',
  };
}

/** Keeps a connection's new chats away from AI (§6). Only tighter: nothing on this page loosens it again. */
export async function keepAwayFromAiAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const answer = await patch(fd, { aiAllowed: false }, 'ai');
  if (answer && 'ok' in answer) return answer;
  revalidatePath(PATH);
  return { ok: true, message: 'New chats from this tool are kept away from AI. Chats saved before keep their own setting.' };
}

/** "Stop saving" (§5): a hook's capture token stops at once; a connector connection stops saving and its reads go on. */
export async function stopSavingAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = String(fd.get('connectionId') ?? '');
  if (!isId(id)) return refused({ code: 'invalid_input', message: 'Unknown connection.' });
  let stopped: CaptureConnectionView;
  try {
    stopped = await apiJson<CaptureConnectionView>(`/v1/captures/connections/${id}`, { method: 'DELETE' });
  } catch (error) {
    return refused(captureProblem(toProblem(error), 'stop'));
  }
  revalidatePath(PATH);
  return {
    ok: true,
    message: stopped.way === 'hook'
      ? 'Saving stopped. The capture token no longer works; what was saved stays. To save again, connect Claude Code again.'
      : 'Saving stopped for this connection. It can still read POII as before; what was saved stays.',
  };
}

/** "Show the newest messages now" (§2): the chat's waiting messages go into its readable copy at once. */
export async function settleChatAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = String(fd.get('chatId') ?? '');
  if (!isId(id)) return refused({ code: 'invalid_input', message: 'Unknown chat.' });
  try {
    await apiJson<CaptureChatView>(`/v1/captures/chats/${id}/settle`, { method: 'POST' });
  } catch (error) {
    return refused(captureProblem(toProblem(error), 'settle'));
  }
  revalidatePath(PATH);
  const sourceId = String(fd.get('sourceId') ?? ''); // sent by the Reader, to show them there
  if (isId(sourceId)) revalidatePath(`/sources/${sourceId}/read`);
  return { ok: true, message: 'The newest messages are in the chat’s readable copy now.' };
}
