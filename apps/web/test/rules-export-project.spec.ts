import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { request } from '@playwright/test';
import { expect, test } from './security-guard';

// A rule on an export project (ADR-0015 §5 and §6): the rule form offers the export projects POII knows of, here one a
// project in Files and folders stands for, so nobody has to type a "g-p-…" id. The rule then labels the conversation
// imported from that export project.
const apiUrl = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const exportProject = `g-p-${runId}`;

test('the rule form offers known export projects, and a rule on one labels what came from it', async ({ page }) => {
  const api = await request.newContext({ baseURL: apiUrl });
  const post = async (path: string, data: unknown) => {
    const response = await api.post(path, { data });
    expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
    return (await response.json()) as Record<string, any>;
  };
  try {
    await post('/v1/projects', { name: `Harbour build ${runId}`, externalRefs: [{ provider: 'chatgpt', id: exportProject }] });
    const tag = await post('/v1/labels', { kind: 'tag', name: `harbour-${runId}` });
    const conversations = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8')) as Array<Record<string, unknown>>;
    const conversation = { ...conversations[0], conversation_id: `rule-${runId}`, id: `rule-${runId}`, title: `Harbour call ${runId}`, gizmo_id: exportProject };
    const imported = await post('/v1/imports/conversations', { file: [conversation], fileName: 'conversations.json', conversationIds: [`rule-${runId}`] });
    const sourceId = String(imported.results[0].sourceId);

    await page.goto(`/rules?labelq=${encodeURIComponent(`harbour-${runId}`)}`);
    const form = page.getByTestId('new-rule');
    const picker = form.getByTestId('rule-export-project');
    await expect(picker.locator('option', { hasText: exportProject })).toHaveText(
      `ChatGPT · unnamed (${exportProject}) · in Files and folders as “Harbour build ${runId}”`,
    );
    await form.getByLabel('Name', { exact: true }).fill(`Harbour conversations (${runId})`);
    await picker.selectOption({ value: `chatgpt:${exportProject}` });
    await form.getByLabel('Add a label', { exact: true }).selectOption({ label: `harbour-${runId}` });
    await form.getByRole('button', { name: 'Create and apply the rule' }).click();
    await expect(page).toHaveURL(/\/rules\?notice=rule-created#rule-[0-9a-f-]{36}$/);

    const card = page.getByTestId('rule').filter({ has: page.getByRole('heading', { name: `Harbour conversations (${runId})`, exact: true }) });
    await expect(card.getByTestId('rule-when')).toContainText(exportProject);
    const labels = (await (await api.get(`/v1/assignments?sourceId=${sourceId}`)).json()) as Array<{ label: { id: string }; madeBy: string }>;
    expect(labels).toEqual([expect.objectContaining({ label: expect.objectContaining({ id: tag.id }), madeBy: 'rule' })]);
  } finally {
    await api.dispose();
  }
});
