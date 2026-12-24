'use server';

// Work apps (ADR-0027), the owner's: connect an app, read it now, change when it reads and what AI may see, give a new
// key, disconnect. The API decides who may (`manage_work_apps`). A key passes through to the API in this one request: it
// is not logged, stored or put back into the form, and the API keeps it encrypted.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { UpdateWorkAppRequest, WorkAppView } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem } from '@/lib/api';
import { isWorkApp, parseConnect, parseSchedule, parseSettings, workAppProblem } from '@/lib/work-apps';

const ID = /^[0-9a-f-]{36}$/i;
const PATH = '/settings/connector-apps';
const PATH_API = '/v1/connector-apps';
const UNKNOWN: ActionState = { ok: false, problem: { code: 'invalid_input', message: 'Unknown connection.' } };

export async function connectAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseConnect(fd);
  if (!parsed.ok) return { ok: false, problem: parsed.problem };
  let made: WorkAppView;
  try {
    made = await apiJson<WorkAppView>(PATH_API, { method: 'POST', body: parsed.body });
  } catch (error) {
    return { ok: false, problem: workAppProblem(toProblem(error)) };
  }
  revalidatePath(PATH);
  redirect(`${PATH}?connected=${made.id}#connection-${made.id}`);
}

/** One request about one connection, then the page as it now is. */
async function change(fd: FormData, method: 'POST' | 'PATCH' | 'DELETE', suffix: string, body: UpdateWorkAppRequest | undefined, message?: string): Promise<ActionState> {
  const id = String(fd.get('id') ?? '');
  if (!ID.test(id)) return UNKNOWN;
  try {
    await apiJson(`${PATH_API}/${id}${suffix}`, { method, ...(body ? { body } : {}) });
  } catch (error) {
    return { ok: false, problem: workAppProblem(toProblem(error)) };
  }
  revalidatePath(PATH);
  return { ok: true, message };
}

export async function readNowAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  return change(fd, 'POST', '/read', undefined);
}

export async function scheduleAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  return change(fd, 'PATCH', '', parseSchedule(fd), 'Saved.');
}

export async function aiAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  return change(fd, 'PATCH', '', { aiAllowed: fd.get('aiAllowed') === 'true' });
}

export async function keyAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const app = fd.get('app');
  const secret = String(fd.get('secret') ?? '').trim();
  if (!isWorkApp(app)) return UNKNOWN;
  if (!secret) return { ok: false, problem: { code: 'invalid_input', message: 'Paste the key.' } };
  const settings = parseSettings(app, fd);
  if (!settings.ok) return { ok: false, problem: settings.problem };
  return change(fd, 'PATCH', '', { settings: settings.body, secret }, 'Saved. The app accepted the key.');
}

export async function disconnectAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  return change(fd, 'DELETE', '', undefined);
}
