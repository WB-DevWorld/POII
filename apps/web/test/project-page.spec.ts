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
  await expect(sections.getByRole('link')).toHaveText(['Overview', 'Chats', /^Files and folders\s*1$/, 'Records']);
  await expect(sections.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('project-files-count')).toHaveText('1');

  // Where it stands: the decision in force with the words it rests on, the open question, and the source whose
  // question still waits for review, each leading with its state in a tag.
  const decisionRow = page.locator(`[data-testid="project-decision"][data-record-id="${decision.id}"]`);
  await expect(decisionRow).toContainText('Decided now');
  await expect(decisionRow.getByTestId('project-decision-quote')).toHaveText(decided);
  await expect(page.locator(`[data-testid="project-question"][data-record-id="${question.id}"]`)).toContainText('Open question');
  const review = page.locator(`[data-testid="project-review"][data-source="${source.id}"]`);
  await expect(review).toContainText(`1 record to review in “Depot planning call ${runId}”`);
  await expect(review.getByRole('link', { name: /^Review/ })).toHaveAttribute('href', `/sources/${source.id}/read?show=waiting`);
  const sourceRow = page.locator(`[data-testid="project-source"][data-source="${source.id}"]`);
  await expect(sourceRow).toHaveCount(1);
  await expect(sourceRow.getByTestId('project-source-waiting')).toHaveText('1 awaiting review');
  await expect(page.getByText('No chats filed here yet.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'All 1 files and folders' })).toHaveAttribute('href', `/projects/${project.id}?section=files`);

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

test('an empty project says what to do first, and a source added from it is filed in it', async ({ page, request }) => {
  const made = await request.post(`${api}/v1/projects`, { data: { name: `Empty quay ${runId}` } });
  expect(made.ok(), `project: ${made.status()} ${await made.text()}`).toBe(true);
  const project = (await made.json()) as { id: string };

  await page.goto(`/projects/${project.id}`);
  const empty = page.getByTestId('project-empty');
  await expect(empty).toContainText('Nothing is filed here yet');
  await expect(page.getByTestId('project-files-count')).toHaveText('0');
  await empty.getByRole('link', { name: 'Add a source' }).click();
  await expect(page).toHaveURL(new RegExp(`/sources/new\\?project=${project.id}$`));
  await expect(page.getByTestId('new-source-project')).toContainText(`Empty quay ${runId}`);
  await page.getByLabel('Title').fill(`Quay notes ${runId}`);
  await page.getByLabel('Paste text or Markdown').fill(`The quay opens at six (${runId}).`);
  await page.getByRole('button', { name: 'Save source' }).click();
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}\/read\?notice=created-read$/);
  const sourceId = /\/sources\/([0-9a-f-]{36})\//.exec(page.url())![1]!;

  await page.goto(`/projects/${project.id}`);
  await expect(page.getByTestId('project-empty')).toHaveCount(0);
  await expect(page.locator(`[data-testid="project-source"][data-source="${sourceId}"]`)).toContainText(`Quay notes ${runId}`);
  await expect(page.getByTestId('project-files-count')).toHaveText('1');
});

test('a project that is not there says so and leads back', async ({ page }) => {
  await page.goto('/projects/0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b');
  await expect(page.getByTestId('project-gone')).toContainText('This project is not there any more.');
});
