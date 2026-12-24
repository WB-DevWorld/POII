import { request, type APIRequestContext, type Page } from '@playwright/test';
import { expect, test } from './security-guard';

// Rules (ADR-0015 §6), against the real built API and web app: a rule made on /rules files and labels every source it
// matches at once, and then each new one, marked "by rule"; undo asks first, saying what goes and what stays, and
// takes out exactly what the rule did (a filing a person took over stays); run again, turn off and on, delete; and
// refusals in plain words.
const apiUrl = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const projectName = `Bills ${runId}`;
const tagName = `bills-${runId}`;
const ruleName = `Invoices go to Bills (${runId})`;

type Filing = { projects: Array<{ id: string; filedByRule: boolean }>; folders: Array<{ id: string }> };
type Assignment = { label: { id: string }; madeBy: string; state: string };
type Seed = { projectId: string; folderId: string; tagId: string; march: string; april: string; lunch: string };

async function post<T = { id: string }>(api: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await api.post(path, { data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return (await response.json()) as T;
}

async function withApi<T>(use: (api: APIRequestContext) => Promise<T>): Promise<T> {
  const api = await request.newContext({ baseURL: apiUrl });
  try {
    return await use(api);
  } finally {
    await api.dispose();
  }
}

const paste = (api: APIRequestContext, title: string) => post(api, '/v1/sources', { title, kind: 'paste', content: `${title}\n\nTotal: 120 EUR.\n` });
const filing = (sourceId: string) => withApi(async api => (await (await api.get(`/v1/sources/${sourceId}/filing`)).json()) as Filing);
const labelsOn = (sourceId: string) => withApi(async api => (await (await api.get(`/v1/assignments?sourceId=${sourceId}`)).json()) as Assignment[]);

let seeded: Promise<Seed> | undefined;
function seed(): Promise<Seed> {
  seeded ??= withApi(async api => {
    const project = await post(api, '/v1/projects', { name: projectName });
    const folder = await post(api, '/v1/folders', { projectId: project.id, name: '2026' });
    const tag = await post(api, '/v1/labels', { kind: 'tag', name: tagName });
    const march = await paste(api, `Invoice ${runId} March`);
    const april = await paste(api, `Invoice ${runId} April`);
    const lunch = await paste(api, `Lunch ${runId}`);
    return { projectId: project.id, folderId: folder.id, tagId: tag.id, march: march.id, april: april.id, lunch: lunch.id };
  });
  return seeded;
}

const ruleCard = (page: Page) => page.getByTestId('rule').filter({ has: page.getByRole('heading', { name: ruleName, exact: true }) });

test.describe.configure({ mode: 'serial' });

test('a rule files and labels what it matches and every new source; undo asks first and takes out exactly what it did', async ({ page }) => {
  const s = await seed();
  // The label list offers the 100 most used; the new tag is found by its name ("Find a label", owner's page budget).
  await page.goto(`/rules?labelq=${encodeURIComponent(tagName)}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Rules');

  const form = page.getByTestId('new-rule');
  await form.getByLabel('Name', { exact: true }).fill(ruleName);
  await form.getByLabel('Words in the title', { exact: true }).fill(`invoice ${runId}`);
  await form.getByLabel('File it in', { exact: true }).selectOption({ label: `${projectName} › 2026` });
  await form.getByLabel('Add a label', { exact: true }).selectOption({ label: tagName });
  await form.getByRole('button', { name: 'Create and apply the rule' }).click();
  await expect(page).toHaveURL(/\/rules\?notice=rule-created#rule-[0-9a-f-]{36}$/);
  await expect(page.getByTestId('notice')).toContainText('Rule created and applied to every source it matches.');

  const card = ruleCard(page);
  await expect(card.getByTestId('rule-state')).toHaveText('On');
  await expect(card.getByTestId('rule-when')).toHaveText(`its title contains “invoice ${runId}”`);
  await expect(card.getByTestId('rule-when').locator('[data-code="titleContains"]')).toHaveCount(1);
  await expect(card.getByTestId('rule-then')).toHaveText(`file it in “${projectName} › 2026” and add the tag “${tagName}”`);
  await expect(card.getByTestId('rule-applied')).toHaveText(
    '2 sources it filed in a project, 2 sources it filed in a folder and 2 labels it added.',
  );

  // The two invoices are filed and labelled by rule; lunch is left alone.
  for (const id of [s.march, s.april]) {
    const f = await filing(id);
    expect(f.projects).toEqual([expect.objectContaining({ id: s.projectId, filedByRule: true })]);
    expect(f.folders.map(x => x.id)).toEqual([s.folderId]);
    expect(await labelsOn(id)).toEqual([expect.objectContaining({ label: expect.objectContaining({ id: s.tagId }), madeBy: 'rule', state: 'confirmed' })]);
  }
  expect((await filing(s.lunch)).projects).toEqual([]);
  expect(await labelsOn(s.lunch)).toEqual([]);

  // A new source that matches is filed and labelled as it arrives, and its page says "By rule".
  const may = await withApi(api => paste(api, `Invoice ${runId} May`));
  expect((await filing(may.id)).folders.map(x => x.id)).toEqual([s.folderId]);
  await page.goto(`/sources/${may.id}#labels`);
  const chip = page.getByTestId('labels-on-source').getByTestId('source-label');
  await expect(chip).toContainText(tagName);
  await expect(chip.getByTestId('by-rule')).toHaveText('By rule');

  // A person files March in the folder themselves: that filing is theirs now, and undo leaves it.
  await withApi(api => post(api, '/v1/filing', { sourceIds: [s.march], folderId: s.folderId }));

  await page.goto('/rules');
  await ruleCard(page).getByTestId('rule-undo').click();
  await expect(page).toHaveURL(/\/rules\?undo=[0-9a-f-]{36}#confirm-/);
  const confirm = ruleCard(page).getByTestId('rule-confirm');
  await expect(confirm.getByRole('heading')).toHaveText(`Undo “${ruleName}”?`);
  await expect(confirm.getByTestId('rule-confirm-out').getByRole('listitem')).toHaveText([
    '2 sources it filed in a project',
    '2 sources it filed in a folder',
    '3 labels it added',
  ]);
  await expect(confirm.getByTestId('rule-confirm-stays')).toContainText('What stays: everything a person filed, or took over from the rule');
  // Nothing is taken out before the person says so.
  expect((await filing(s.april)).folders.map(x => x.id)).toEqual([s.folderId]);
  await confirm.getByRole('button', { name: 'Undo the rule' }).click();
  await expect(page).toHaveURL(/notice=rule-undone#rule-/);
  await expect(ruleCard(page).getByTestId('rule-state')).toHaveText('Off');
  await expect(ruleCard(page).getByTestId('rule-applied')).toHaveText('Nothing it did stands now.');

  // Exactly what the rule did is gone; the filing the person took over stays.
  expect((await filing(s.april)).projects).toEqual([]);
  expect((await filing(may.id)).folders).toEqual([]);
  expect((await filing(s.march)).folders.map(x => x.id)).toEqual([s.folderId]);
  for (const id of [s.march, s.april, may.id]) expect(await labelsOn(id)).toEqual([]);
});

test('run again, turn off and on, and delete after a confirmation', async ({ page }) => {
  const s = await seed();
  await page.goto('/rules');
  await ruleCard(page).getByRole('button', { name: 'Run again' }).click();
  await expect(page).toHaveURL(/notice=rule-run#rule-/);
  await expect(ruleCard(page).getByTestId('rule-state')).toHaveText('On');
  // March is the person's filing now, so the rule files April and May again, and labels all three.
  await expect(ruleCard(page).getByTestId('rule-applied')).toHaveText(
    '2 sources it filed in a project, 2 sources it filed in a folder and 3 labels it added.',
  );

  await ruleCard(page).getByRole('button', { name: 'Turn off' }).click();
  await expect(page).toHaveURL(/notice=rule-off#rule-/);
  await expect(ruleCard(page)).toHaveAttribute('data-enabled', 'false');
  const june = await withApi(api => paste(api, `Invoice ${runId} June`));
  expect(await labelsOn(june.id)).toEqual([]);
  await ruleCard(page).getByRole('button', { name: 'Turn on' }).click();
  await expect(page).toHaveURL(/notice=rule-on#rule-/);
  await expect(ruleCard(page)).toHaveAttribute('data-enabled', 'true');

  await ruleCard(page).getByTestId('rule-remove').click();
  const confirm = ruleCard(page).getByTestId('rule-confirm');
  await expect(confirm.getByRole('heading')).toHaveText(`Delete “${ruleName}”?`);
  await expect(confirm).toContainText('It is undone first.');
  await expect(confirm).toContainText('Then the rule is deleted for good.');
  await confirm.getByRole('button', { name: 'Delete the rule' }).click();
  await expect(page).toHaveURL(/\/rules\?notice=rule-removed$/);
  await expect(ruleCard(page)).toHaveCount(0);
  expect(await labelsOn(s.april)).toEqual([]);
  expect((await filing(s.march)).folders.map(x => x.id)).toEqual([s.folderId]);
});

test('refusals in plain words: a rule with no condition, and a label archived meanwhile', async ({ page }) => {
  const s = await seed();
  const name = `Nothing to match (${runId})`;
  await page.goto(`/rules?labelq=${encodeURIComponent(tagName)}`);
  const form = page.getByTestId('new-rule');
  await form.getByLabel('Name', { exact: true }).fill(name);
  await form.getByLabel('Add a label', { exact: true }).selectOption({ label: tagName });
  await form.getByRole('button', { name: 'Create and apply the rule' }).click();
  await expect(form.getByTestId('problem')).toContainText('Say when the rule applies');

  // The label is archived after the page was opened: the API refuses, and the page says why.
  await form.getByLabel('Words in the title', { exact: true }).fill(`receipt ${runId}`);
  await withApi(api => api.patch(`/v1/labels/${s.tagId}`, { data: { archived: true } }));
  await form.getByRole('button', { name: 'Create and apply the rule' }).click();
  const problem = form.getByTestId('problem');
  await expect(problem).toHaveAttribute('data-code', 'label_archived');
  await expect(problem).toContainText('That label is archived');
  await withApi(api => api.patch(`/v1/labels/${s.tagId}`, { data: { archived: false } }));
  await page.goto('/rules');
  await expect(page.getByRole('heading', { name, exact: true })).toHaveCount(0);
});
