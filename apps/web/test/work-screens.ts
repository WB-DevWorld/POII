// The pages of Ask POII's "Work with a model" that need AI on and a model's answer (ADR-0024 §13): the page that changes
// what a chat may read, and the round check of "Ask every time" (a question waiting after a step whose reply asked to
// read). The suite's own servers run with AI off, so SCREEN_PAGES opens these two on a clean install of their own whose
// API answers the provider hosts with a MOCKED model, the way ask-work.spec.ts reaches them (clean-install.ts, `mockAi`;
// mock-ai-provider.mjs: fake keys, and no request ever reaches a real AI provider).
//
// `test` here is security-guard.ts's with one worker fixture, `workSeed`: the install is made the first time a test of
// the worker asks for it, and stopped (its database dropped) when the worker ends. Tests that do not ask for it start
// nothing. Without DATABASE_URL (as the API under test has it) there is no install and `workSeed` is null.
import { request, type APIRequestContext } from '@playwright/test';
import { startCleanInstall } from './clean-install';
import type { WorkScreenSeed } from './screens';
import { expect, test as guarded } from './security-guard';

async function call<T>(api: APIRequestContext, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const r = await api.fetch(path, { method, ...(body === undefined ? {} : { data: body }) });
  expect(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`).toBeTruthy();
  return (await r.json()) as T;
}

/**
 * A chat of "Work with a model" that looks in a folder holding one file, whose first question was sent under "Ask every
 * time": the mocked model's first step asks for the list of what it may read, so the question waits for the person's
 * check of that step. Nothing is chosen there, so every walk finds it waiting.
 */
async function seedWork(apiUrl: string, webUrl: string): Promise<WorkScreenSeed> {
  const runId = Date.now().toString(36);
  const api = await request.newContext({ baseURL: apiUrl });
  try {
    const project = await call<{ id: string }>(api, 'POST', '/v1/projects', { name: `Screens, working with a model ${runId}` });
    const folder = await call<{ id: string }>(api, 'POST', '/v1/folders', { projectId: project.id, name: 'Pricing', parentFolderId: null });
    const title = `Pricing talks, March ${runId}`;
    const content = [title, '', 'The team met to talk about prices.', '', 'Decision: the price list changes on the first of May.', ''].join('\n');
    const source = await call<{ id: string }>(api, 'POST', '/v1/sources', { title, kind: 'paste', content });
    await call(api, 'POST', '/v1/filing', { sourceIds: [source.id], folderId: folder.id });
    const chat = await call<{ chatId: string; turnNo: number }>(api, 'POST', '/v1/chats', {
      mode: 'model',
      message: 'When does the price list change?',
      scope: { files: { kind: 'folder', folderId: folder.id }, chats: { kind: 'none' } },
    });
    const preview = await call<{ previewId: string }>(api, 'POST', `/v1/chats/${chat.chatId}/turns/${chat.turnNo}/preview`, {});
    await call(api, 'POST', `/v1/chats/${chat.chatId}/turns/${chat.turnNo}/send`, { previewId: preview.previewId });
    type Turn = { state: string; work: { rounds: Array<{ roundNo: number }> } | null };
    let turn: Turn | null = null;
    await expect.poll(async () => {
      turn = await call<Turn>(api, 'GET', `/v1/chats/${chat.chatId}/turns/${chat.turnNo}`);
      return turn.state;
    }, { message: 'the question waits for the check of its first step', timeout: 60_000 }).toBe('to_check');
    const roundNo = (turn as Turn | null)?.work?.rounds.at(-1)?.roundNo;
    expect(roundNo, 'the step that waits').toBeTruthy();
    return { webUrl, chatId: chat.chatId, turnNo: chat.turnNo, roundNo: roundNo! };
  } finally {
    await api.dispose();
  }
}

export const test = guarded.extend<object, { workSeed: WorkScreenSeed | null }>({
  workSeed: [
    // eslint-disable-next-line no-empty-pattern -- Playwright reads a fixture's dependencies from this pattern: none.
    async ({}, use) => {
      const databaseUrl = process.env.DATABASE_URL;
      if (!databaseUrl) {
        await use(null);
        return;
      }
      const clean = await startCleanInstall(databaseUrl, `screens_work_${Date.now().toString(36)}`, { mockAi: true });
      try {
        await use(await seedWork(clean.apiUrl, clean.webUrl));
      } finally {
        await clean.stop();
      }
    },
    { scope: 'worker', timeout: 240_000 },
  ],
});

export { expect };
