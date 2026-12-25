import { expect, test } from './security-guard';

// A project's own page (ADR-0023 §4, step 4): Overview, Chats, Files and folders, Records, Timeline, Connections, each its own
// address, read on the server so that every section works without JavaScript.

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
  await expect(page.getByTestId('project-ask'), 'AI is off here, so asking with it is not offered').toHaveCount(0);
  const sections = page.getByTestId('project-sections');
  await expect(sections.getByRole('link')).toHaveText(['Overview', /^Chats\s*0$/, /^Files and folders\s*1$/, /^Records\s*2$/, 'Timeline', 'Connections']);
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

  // Its last five weeks: a day for each, one picture with a sentence, and the same days in words.
  const activity = page.getByTestId('project-activity');
  await expect(activity.getByRole('heading', { name: 'Five weeks of this project' })).toBeVisible();
  await expect(activity.locator('[data-day]')).toHaveCount(35);
  await expect(activity.getByRole('img')).toHaveAccessibleName(/^Activity by day from .+ to .+\. The busiest day is .+, with 1 file and 1 decision\.$/);
  await activity.getByText('Each day in words').click();
  await expect(activity.getByTestId('project-activity-days').getByRole('listitem')).toHaveText([/1 file and 1 decision$/]);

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

test('Timeline: every chat, file and decision of a project in date order, a page at a time, without JavaScript', async ({ browser, request }) => {
  const post = async <T>(path: string, data: unknown): Promise<T> => {
    const r = await request.post(`${api}${path}`, { data });
    expect(r.ok(), `${path}: ${r.status()} ${await r.text()}`).toBe(true);
    return (await r.json()) as T;
  };
  const project = await post<{ id: string }>('/v1/projects', { name: `Tide tables ${runId}` });
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(`/projects/${project.id}?section=timeline`);
  const timeline = page.getByTestId('project-timeline');
  await expect(timeline).toContainText('Nothing here yet.');

  // 51 files, then a decision and the one that replaces it: 53 entries, 50 on the first page.
  const content = `The ferry waits for the tide (${runId}).\n`;
  const ids: string[] = [];
  for (let n = 1; n <= 51; n++) ids.push((await post<{ id: string }>('/v1/sources', { title: `Tide note ${n} ${runId}`, kind: 'paste', content: `${content}${n}` })).id);
  await post('/v1/filing', { sourceIds: ids, projectId: project.id });
  const decide = async (title: string, supersedesRecordId?: string) => {
    const made = await post<{ id: string }>('/v1/records', {
      kind: 'decision', title, statementMode: 'quoted', statedRole: 'owner', supersedesRecordId,
      evidence: [{ sourceId: ids[0], startChar: 0, endChar: content.length - 1 }],
    });
    await post(`/v1/records/${made.id}/confirm`, {});
    return made.id;
  };
  const first = await decide(`Wait for the tide (${runId})`);
  const second = await decide(`Sail at any tide (${runId})`, first);

  await page.reload();
  await expect(page.getByTestId('project-sections').getByRole('link', { name: 'Timeline' })).toHaveAttribute('aria-current', 'page');
  const rows = timeline.locator('li');
  await expect(rows).toHaveCount(50);
  await expect(rows.nth(0)).toHaveAttribute('data-record-id', second);
  await expect(rows.nth(0)).toContainText('Decided now');
  await expect(rows.nth(1)).toHaveAttribute('data-record-id', first);
  await expect(rows.nth(1)).toContainText('Replaced');
  await expect(rows.nth(2)).toHaveAttribute('data-source', ids[50]!);
  await expect(timeline.getByTestId('timeline-day').first().getByRole('heading', { level: 3 })).toHaveText(/^\w{3} \d{1,2} \w{3}$/);
  await expect(timeline).toContainText('Showing 1–50 of 53');
  await timeline.getByRole('link', { name: 'Older' }).click();
  await expect(rows).toHaveCount(3);
  await expect(rows.last()).toHaveAttribute('data-source', ids[0]!);
  await timeline.getByRole('link', { name: 'Newer' }).click();
  await expect(rows).toHaveCount(50);
  await context.close();
});

test('Connections: where a project comes from, and the typed links between its items, without JavaScript', async ({ browser, request }) => {
  const post = async <T>(path: string, data: unknown): Promise<T> => {
    const r = await request.post(`${api}${path}`, { data });
    expect(r.ok(), `${path}: ${r.status()} ${await r.text()}`).toBe(true);
    return (await r.json()) as T;
  };
  const project = await post<{ id: string }>('/v1/projects', { name: `Ferry timetable ${runId}` });
  // A session the Claude Code hook saved (its origin as scripts/poii-hook.mjs writes it), and a note pasted here.
  const session = await post<{ id: string }>('/v1/sources', {
    title: `Claude Code session ${runId}`, kind: 'paste', content: `--- 1 · user prompt · now ---\nDraft the winter timetable (${runId}).\n`,
    origin: { importedFrom: 'claude-code-hook', cwd: `ferry-${runId}` }, originKey: `claude-code:${runId}`,
  });
  const note = await post<{ id: string }>('/v1/sources', { title: `Timetable note ${runId}`, kind: 'paste', content: `Winter boats leave at nine (${runId}).\n` });
  const outside = await post<{ id: string }>('/v1/sources', { title: `Harbour notice ${runId}`, kind: 'paste', content: `The harbour closes at ten (${runId}).\n` });
  await post('/v1/filing', { sourceIds: [session.id, note.id], projectId: project.id });
  const between = await post<{ id: string }>('/v1/links', { kind: 'supports', fromSourceId: note.id, toSourceId: session.id });
  const away = await post<{ id: string }>('/v1/links', { kind: 'mentions', fromSourceId: note.id, toSourceId: outside.id });

  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(`/projects/${project.id}`);
  const sections = page.getByTestId('project-sections');
  await sections.getByRole('link', { name: 'Connections' }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}\\?section=connections$`));
  await expect(sections.getByRole('link', { name: 'Connections' })).toHaveAttribute('aria-current', 'page');

  const origins = page.getByTestId('project-origins');
  await expect(origins.getByRole('heading', { name: 'Where it comes from' })).toBeVisible();
  const hook = origins.locator('[data-testid="project-origin"][data-way="hook"]');
  await expect(hook).toContainText('Claude Code');
  await expect(hook).toContainText(`1 session`);
  await expect(hook).toContainText(`folder “ferry-${runId}”`);
  await expect(origins.getByTestId('project-origins-others')).toHaveText('One more was added in POII itself: pasted, uploaded or asked in Ask POII.');

  const links = page.getByTestId('project-links');
  const supports = links.locator(`[data-testid="project-link"][data-link="${between.id}"]`);
  await expect(supports.getByTestId('project-link-kind')).toHaveText('Supports');
  await expect(supports.getByRole('link', { name: `Timetable note ${runId}` })).toHaveAttribute('href', `/sources/${note.id}/read`);
  await expect(supports.getByRole('link', { name: `Claude Code session ${runId}` })).toHaveAttribute('href', `/sources/${session.id}/read`);
  await expect(supports).toContainText('Linked by a person');
  await expect(supports.getByTestId('project-link-elsewhere')).toHaveCount(0);
  const mentions = links.locator(`[data-testid="project-link"][data-link="${away.id}"]`);
  await expect(mentions.getByTestId('project-link-kind')).toHaveText('Mentions');
  await expect(mentions.getByTestId('project-link-elsewhere')).toContainText(`“Harbour notice ${runId}” is not filed in this project`);
  await context.close();
});

test('Connections of a project with nothing linked and nothing from outside say what would appear', async ({ page, request }) => {
  const made = await request.post(`${api}/v1/projects`, { data: { name: `Quiet slipway ${runId}` } });
  expect(made.ok(), `project: ${made.status()} ${await made.text()}`).toBe(true);
  const project = (await made.json()) as { id: string };
  await page.goto(`/projects/${project.id}?section=connections`);
  await expect(page.getByTestId('project-origins')).toContainText('Nothing filed here came from an export, a connected assistant or the Claude Code hook yet');
  await expect(page.getByTestId('project-links')).toContainText('No chats or files here are linked yet');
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
