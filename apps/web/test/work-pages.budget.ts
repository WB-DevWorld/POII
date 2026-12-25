// The owner's page budgets (page-budgets.budget.ts) on the pages of Ask POII, "Work with a model" (ADR-0024 §13) and "From my records": they
// need AI on and a model's answer, so they are measured on a clean install with the MOCKED model (clean-install.ts:
// fake keys, no request ever reaches a real AI provider), its web server behind the same counting proxy. Each page is
// measured with one project and again with twelve: "Look in" offers every project and folder, and must not ask per project.
import { expect, test } from '@playwright/test';
import { rounds, type BudgetCall } from './budget-rounds';
import { startCleanInstall } from './clean-install';

const CALLS = 6;
const ROUNDS = 2;
const JSON_KB = 150;
const PROJECTS = 12;

test('every page of Work with a model renders within its API budget, with one project and with twelve', async () => {
  test.setTimeout(240_000);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) for the install with the mocked model');
  const clean = await startCleanInstall(databaseUrl!, `work_budget_${Date.now().toString(36)}`, { mockAi: true, countCalls: true });
  try {
    const call = async <T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> => {
      const r = await fetch(`${clean.apiUrl}${path}`, {
        method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
      if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
      return (await r.json()) as T;
    };
    const addProject = async (n: number) => {
      const project = await call<{ id: string }>('POST', '/v1/projects', { name: `Depot ${n}` });
      await call('POST', '/v1/folders', { projectId: project.id, name: 'Rotas', parentFolderId: null });
    };
    await addProject(1);
    const content = 'Van rota\n\nDecision: the van leaves at seven.\n';
    const source = await call<{ id: string }>('POST', '/v1/sources', { title: 'Van rota', kind: 'paste', content });
    const { revision } = await call<{ revision: { id: string } }>('GET', `/v1/sources/${source.id}/reading`);
    const newChat = async () => (await call<{ chatId: string }>('POST', '/v1/chats', {
      mode: 'model', message: 'When does the van leave?', scope: { files: { kind: 'named', sourceIds: [source.id] } },
    })).chatId;
    const settled = async (chatId: string, state: string) =>
      expect.poll(async () => (await call<{ state: string }>('GET', `/v1/chats/${chatId}/turns/1`)).state, { timeout: 60_000 }).toBe(state);

    const answered = await newChat();
    const consent = await call<{ id: string }>('POST', '/v1/ai/consents', {
      mode: 'once', subject: { kind: 'chat', id: answered }, provider: 'anthropic', tasks: [{ task: 'work', tier: 'mid' }],
    });
    await call('POST', `/v1/chats/${answered}/turns/1/send`, { consentId: consent.id });
    await settled(answered, 'answered');
    const held = await newChat();
    const preview = await call<{ previewId: string }>('POST', `/v1/chats/${held}/turns/1/preview`, {});
    await call('POST', `/v1/chats/${held}/turns/1/send`, { previewId: preview.previewId });
    await settled(held, 'to_check');
    const unsent = await newChat();
    // The ids of two readings that ended, as a send that waited for attached files names them.
    const readings = ['1', '2'].map(n => `0190a000-0000-7000-8000-00000000000${n}`).join(',');
    // "From my records" uses the same chat page, and needs an answer to be measured too.
    const { chatId: records } = await call<{ chatId: string }>('POST', '/v1/chats', { message: 'When does the van leave?', scope: { kind: 'workspace' } });
    const asked = await call<{ previewId: string }>('POST', `/v1/chats/${records}/turns/1/preview`, {});
    await call('POST', `/v1/chats/${records}/turns/1/send`, { previewId: asked.previewId });
    await settled(records, 'answered');
    const { chatId: toCheck } = await call<{ chatId: string }>('POST', '/v1/chats', { message: 'When does the van leave?', scope: { kind: 'workspace' } });

    const pages: Array<[name: string, path: string]> = [
      ['A new chat', '/ask?mode=model'],
      ['A new chat about a file', `/ask?mode=model&source=${source.id}`],
      ['A new chat about a passage', `/ask?mode=model&source=${source.id}&revision=${revision.id}&select=0-8`],
      ['A chat, answered', `/ask/${answered}`],
      ['A chat, what was sent beside it', `/ask/${answered}?evidence=sent&turn=1`],
      ['A chat, its question waiting for the check', `/ask/${held}`],
      ['A chat, files read before sending', `/ask/${unsent}?reading=${readings}`],
      ['What the model may read', `/ask/${answered}/scope`],
      ['Check before it is sent', `/ask/${unsent}/turns/1/preview`],
      ['What the model asks to read', `/ask/${held}/turns/1/rounds/1`],
      ['What was sent', `/ask/${answered}/turns/1/sent`],
      ['A chat from my records, answered', `/ask/${records}`],
      ['A chat from my records, its marks', `/ask/${records}?evidence=marks&turn=1`],
      ['A chat from my records, what was sent beside it', `/ask/${records}?evidence=sent&turn=1`],
      ['A chat from my records, asked again', `/ask/${records}?again=1`],
      ['A chat from my records, the check over it', `/ask/${toCheck}?check=1`],
      ['A chat from my records, what was sent', `/ask/${records}/turns/1/sent`],
    ];
    const rows: string[] = [];
    const over: string[] = [];
    const before = new Map<string, number>();
    for (const projects of [1, PROJECTS]) {
      for (let n = 2; n <= projects; n++) await addProject(n);
      for (const [name, path] of pages) {
        await fetch(`${clean.budgetUrl}/__budget/mark`);
        const page = await fetch(`${clean.webUrl}${path}`, { redirect: 'manual' });
        await page.arrayBuffer();
        const calls = (await (await fetch(`${clean.budgetUrl}/__budget/calls`)).json()) as BudgetCall[];
        const most = Math.max(0, ...rounds(calls));
        const kb = calls.reduce((sum, c) => sum + c.bytes, 0) / 1024;
        const fails = [
          page.status !== 200 && `the page answered ${page.status}`,
          // A refused call draws a page with less on it, which would measure as within the budget.
          calls.some(c => c.status >= 400) && 'an API call failed',
          calls.length > CALLS && `${calls.length} calls`, most > ROUNDS && `${most} rounds`, kb > JSON_KB && `${kb.toFixed(0)} KB`,
          before.has(name) && before.get(name) !== calls.length && `${before.get(name)} calls with one project, ${calls.length} with ${projects}`,
        ].filter(Boolean);
        before.set(name, calls.length);
        rows.push(`| ${name} | ${projects} | ${calls.length} | ${most} | ${kb.toFixed(0)} | ${fails.length ? `over: ${fails.join(', ')}` : 'within'} |`);
        if (fails.length) over.push(`${name}, ${projects} project(s): ${fails.join(', ')}; ${calls.map(c => `${c.method} ${c.path.replace(/[0-9a-f-]{36}/g, ':id')} ${c.status}`).join('; ')}`);
      }
    }
    console.log(['| Work with a model | Projects | Calls | Rounds | KB | |', '| --- | --- | --- | --- | --- | --- |', ...rows].join('\n'));
    expect(over, 'pages over the budget').toEqual([]);
  } finally {
    await clean.stop();
  }
});
