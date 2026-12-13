import { expect, test } from './security-guard';

// A project's own page (ADR-0023 §4, step 4): Overview, Chats, Files and folders, Records, each its own address, read
// on the server so that every section works without JavaScript.

const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

test('a project page: where it stands, its files and folders, and its records, without JavaScript', async ({ browser, request }) => {
  const post = async <T>(path: string, data: unknown): Promise<T> => {
    const r = await request.post(`${api}${path}`, { data });
    expect(r.ok(), `${path}: ${r.status()} ${await r.text()}`).toBe(true);
    return (await r.json()) as T;
  };
  const project = await post<{ id: string }>('/v1/projects', { name: `Harbour depot ${runId}`, description: `Moving the depot to the harbour (${runId}).` });
  const folder = await post<{ id: string }>('/v1/folders', { projectId: project.id, name: 'Planning' });
  const content = `We move the depot to the harbour in March (${runId}).\nShould the old site stay open on Saturdays?\n`;
  const source = await post<{ id: string }>('/v1/sources', { title: `Depot planning call ${runId}`, kind: 'paste', content });
  await post('/v1/filing', { sourceIds: [source.id], folderId: folder.id, home: true });
  const decided = content.split('\n')[0]!;
  const decision = await post<{ id: string }>('/v1/records', {
    kind: 'decision', title: `The depot moves to the harbour in March (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar: 0, endChar: decided.length }],
  });
  const confirmed = await request.post(`${api}/v1/records/${decision.id}/confirm`, { data: {} });
  expect(confirmed.ok(), `confirm: ${confirmed.status()} ${await confirmed.text()}`).toBe(true);
  const asked = content.split('\n')[1]!;
  const question = await post<{ id: string }>('/v1/records', {
    kind: 'question', title: `Does the old site stay open on Saturdays? (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar: decided.length + 1, endChar: decided.length + 1 + asked.length }],
  });

  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(`/files?project=${project.id}`);
  await page.getByTestId('files-project-page').click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Harbour depot ${runId}`);
  await expect(page.getByTestId('project-purpose')).toHaveText(`Moving the depot to the harbour (${runId}).`);
  const sections = page.getByTestId('project-sections');
  await expect(sections.getByRole('link')).toHaveText(['Overview', 'Chats', 'Files and folders', 'Records']);
  await expect(sections.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');

  // Where it stands: the decision in force and the open question, each leading with its words.
  await expect(page.locator(`[data-testid="project-decision"][data-record-id="${decision.id}"]`)).toContainText('Decided');
  await expect(page.locator(`[data-testid="project-question"][data-record-id="${question.id}"]`)).toBeVisible();
  await expect(page.locator(`[data-testid="project-source"][data-source="${source.id}"]`)).toHaveCount(1);
  await expect(page.getByText('No chats filed here yet.')).toBeVisible();

  await sections.getByRole('link', { name: 'Files and folders' }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}\\?section=files$`));
  await expect(page.getByTestId('project-folders')).toContainText('Planning');
  await expect(page.locator(`[data-testid="project-source"][data-source="${source.id}"]`)).toBeVisible();
  await expect(page.getByTestId('project-organise')).toHaveAttribute('href', `/files?project=${project.id}`);

  await sections.getByRole('link', { name: 'Records' }).click();
  await expect(sections.getByRole('link', { name: 'Records' })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator(`[data-testid="project-decision"][data-record-id="${decision.id}"]`)).toBeVisible();
  await expect(page.locator(`[data-testid="project-question"][data-record-id="${question.id}"]`)).toBeVisible();
  await context.close();
});

test('a project that is not there says so and leads back', async ({ page }) => {
  await page.goto('/projects/0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b');
  await expect(page.getByTestId('project-gone')).toContainText('This project is not there any more.');
});
