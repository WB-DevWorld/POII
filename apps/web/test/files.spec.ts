import { request, type APIRequestContext, type Page } from '@playwright/test';
import { WORDS } from './menu';
import { expect, test } from './security-guard';

// Files and folders and the opening screen (ADR-0015 §5), against the real built API and web app: a project with
// nested folders, a source filed in two folders, the refusal to move a folder into its own folder in plain words,
// saved views, the phone's stacked panes and details sheet, and the opening screen with Home one step away.
const apiUrl = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const projectName = `Garden ${runId}`;

type Seed = { decidedId: string; waitingId: string; decidedTitle: string; waitingTitle: string };
let seeded: Promise<Seed> | undefined;
let projectId = '';

async function post(api: APIRequestContext, path: string, data: unknown) {
  const response = await api.post(path, { data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return (await response.json()) as { id: string };
}

/** Two sources of this run: one quoted by a confirmed decision, one by a suggestion still waiting for review. */
function seed(): Promise<Seed> {
  seeded ??= (async () => {
    const api = await request.newContext({ baseURL: apiUrl });
    try {
      const quote = async (title: string, line: string, confirm: boolean) => {
        const content = `${title}\n\nOwner: ${line}\nAssistant: Noted.\n`;
        const source = await post(api, '/v1/sources', { title, kind: 'paste', content });
        const startChar = content.indexOf(line);
        const record = await post(api, '/v1/records', {
          kind: 'decision', title: `${line} (${runId})`, statementMode: 'quoted', statedRole: 'owner',
          evidence: [{ sourceId: source.id, startChar, endChar: startChar + line.length }],
        });
        if (confirm) await post(api, `/v1/records/${record.id}/confirm`, {});
        return source.id;
      };
      const decidedTitle = `Planting plan ${runId}`;
      const waitingTitle = `Watering rota ${runId}`;
      const decidedId = await quote(decidedTitle, 'We plant the tomatoes in May.', true);
      const waitingId = await quote(waitingTitle, 'The beds are watered every evening.', false);
      return { decidedId, waitingId, decidedTitle, waitingTitle };
    } finally {
      await api.dispose();
    }
  })();
  return seeded;
}

async function settle(page: Page) {
  await expect(page.getByTestId('loading')).toHaveCount(0);
}

async function openFiles(page: Page, path = '/files') {
  await page.goto(path);
  await settle(page);
}

/**
 * Opens one of the page's disclosures (New project, New folder, Move, ...) and returns it. New folder, Rename, Move
 * and Remove sit in the place's menu ("This folder" or "This project"), which opens first.
 */
async function tool(page: Page, testId: string) {
  const box = page.getByTestId(testId);
  const menu = page.getByTestId('files-place-menu').filter({ has: box });
  if ((await menu.count()) && (await menu.getAttribute('open')) === null) await menu.locator(':scope > summary').click();
  // Every tool arrives closed ("New project" too, even with no project yet); one already open stays so.
  if ((await box.getAttribute('open')) === null) await box.locator('summary').click();
  await expect(box).toHaveAttribute('open', '');
  return box;
}

async function createFolder(page: Page, name: string) {
  const box = await tool(page, 'new-folder');
  await box.getByRole('textbox').fill(name);
  await box.getByRole('button', { name: 'Create folder' }).click();
  await expect(page).toHaveURL(/notice=folder-created/);
  await settle(page);
  await expect(page.getByTestId('files-place-title')).toHaveText(name);
}

test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  // Whatever happened above, the other spec files expect "/" to open on Home.
  const api = await request.newContext({ baseURL: apiUrl });
  await api.patch('/v1/me/settings', { data: { openingScreen: 'start' } });
  await api.dispose();
});

test('a project with nested folders, and a source filed in two of them', async ({ page }) => {
  const { decidedId, decidedTitle } = await seed();
  await openFiles(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Files and folders');
  // The page's heading stays; the place in view is the list's heading, and the tree starts with Everything (A18, A9).
  await expect(page.getByTestId('files-place-title')).toHaveText('Everything');
  await expect(page.getByTestId('tree-everything')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('tree-everything')).toHaveText(/^Everything\s*\d+$/);
  // The tree's group names are small words in the body font, in sentence case (A19).
  const group = await page.getByTestId('files-tree').getByRole('heading', { name: 'Saved views' }).evaluate(el => {
    const style = getComputedStyle(el);
    return { transform: style.textTransform, font: style.fontFamily };
  });
  expect(group.transform).toBe('none');
  expect(group.font).toMatch(/^"?Geist"?,/);
  await expect(page.getByTestId('files-views').getByRole('link')).toHaveText(
    ['Decided now', 'Waiting for me', 'Replaced decisions', 'Never sent to AI', 'Not in a folder yet'].map(t => new RegExp(`^${t}\\s*\\d*$`)),
  );

  // A project, then a folder, a folder inside it, and a second folder at the top.
  const newProject = await tool(page, 'new-project');
  await newProject.getByLabel('Name').fill(projectName);
  await newProject.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\?project=[0-9a-f-]{36}&notice=project-created$/);
  projectId = new URL(page.url()).searchParams.get('project')!;
  await settle(page);
  await expect(page.getByTestId('files-place-title')).toHaveText(projectName);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Files and folders');
  await expect(page.getByTestId('tree-everything')).not.toHaveAttribute('aria-current');
  await expect(page.getByTestId('notice')).toContainText('Project created.');
  // One menu for the place's tools, closed until wanted (A4).
  await expect(page.getByTestId('files-place-menu').locator(':scope > summary')).toHaveText('This project');
  await expect(page.getByTestId('files-place-menu')).not.toHaveAttribute('open');
  await expect(page.getByTestId('rename-folder')).toHaveCount(0);

  await createFolder(page, 'Beds');
  await createFolder(page, 'Tomatoes');
  await expect(page.getByTestId('files-crumbs')).toHaveText(`Files and folders › ${projectName} › Beds`);
  await expect(page.getByTestId('files-place-menu').locator(':scope > summary')).toHaveText('This folder');
  for (const t of ['new-folder', 'rename-folder', 'move-folder', 'remove-folder']) {
    await expect(page.getByTestId('files-place-menu').getByTestId(t)).toHaveCount(1);
  }
  await page.getByTestId('files-crumbs').getByRole('link', { name: projectName }).click();
  await settle(page);
  await createFolder(page, 'Tools');

  // The tree: the project open, its folders nested by name.
  const tree = page.getByTestId('files-tree');
  await expect(tree.getByTestId('tree-folder')).toHaveText([/^Beds/, /^Tomatoes/, /^Tools/]);
  await expect(tree.getByTestId('tree-folder').filter({ hasText: 'Tools' })).toHaveAttribute('aria-current', 'page');
  await page.goto(`/files?project=${projectId}`);
  await settle(page);
  await expect(page.getByTestId('files-folder-row')).toHaveText([/^Beds/, /^Tools/]);

  // File the decided source in two folders; the first filing makes the project its home.
  await openFiles(page, `/files?item=${decidedId}`);
  const details = page.getByTestId('files-details');
  await expect(details.getByRole('heading', { level: 2 })).toHaveText(decidedTitle);
  await expect(details.getByTestId('details-where')).toHaveText('Not in a folder yet. It is kept and searchable all the same.');
  await details.getByLabel('File it in', { exact: true }).selectOption({ label: `${projectName} › Beds › Tomatoes` });
  await details.getByRole('button', { name: 'File it' }).click();
  await expect(page).toHaveURL(/notice=filed/);
  await settle(page);
  await details.getByLabel('File it in', { exact: true }).selectOption({ label: `${projectName} › Tools` });
  await details.getByRole('button', { name: 'File it' }).click();
  await expect(page).toHaveURL(/notice=filed/);
  await settle(page);

  const where = details.getByTestId('details-project').filter({ hasText: projectName });
  await expect(where.getByTestId('home-tag')).toHaveText('Home project');
  await expect(where.getByTestId('details-path')).toHaveText([
    new RegExp(`^${projectName} › Beds › Tomatoes`),
    new RegExp(`^${projectName} › Tools`),
  ]);
  await expect(details.getByTestId('details-marked')).toHaveText('One record is marked in it.');
  await expect(details.getByTestId('details-from')).toHaveText('Pasted in');
  // Open to read, and "All details", which opens the Reader's Details panel (A13).
  await expect(details.getByTestId('details-open')).toHaveAttribute('href', `/sources/${decidedId}/read`);
  await expect(details.getByTestId('details-all')).toHaveText('All details');
  await expect(details.getByTestId('details-all')).toHaveAttribute('href', `/sources/${decidedId}/read?details=1#reader-details`);

  // It is in both folders; each opens it in the reading view.
  await where.getByRole('link', { name: `${projectName} › Beds › Tomatoes` }).click();
  await settle(page);
  await expect(page.getByTestId('files-place-title')).toHaveText('Tomatoes');
  const row = page.locator(`[data-testid="files-row"][data-source="${decidedId}"]`);
  await expect(row).toBeVisible();
  await openFiles(page, `/files?project=${projectId}&folder=${await folderIdOf(page, 'Tools')}`);
  await row.getByTestId('files-open').click();
  await expect(page).toHaveURL(new RegExp(`/sources/${decidedId}/read$`));
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(decidedTitle);

  // Nothing archived in a folder: the empty place says so and offers the active files (A14).
  const tools = await folderIdOf(page, 'Tools');
  await openFiles(page, `/files?project=${projectId}&folder=${tools}&archived=archived`);
  await expect(page.getByTestId('files-empty')).toHaveText('Nothing archived here.');
  await page.getByTestId('files-show-active').click();
  await expect(page).toHaveURL(new RegExp(`/files\\?project=${projectId}&folder=${tools}&archived=active$`));
  await settle(page);
  await expect(row).toBeVisible();
});

/** The id of one of this run's folders, from the tree. */
async function folderIdOf(page: Page, name: string): Promise<string> {
  await openFiles(page, `/files?project=${projectId}`);
  const href = await page.getByTestId('files-tree').getByTestId('tree-folder').filter({ hasText: name }).getAttribute('href');
  return new URL(href!, 'http://poii.test').searchParams.get('folder')!;
}

test('moving a folder into its own folder is refused in plain words; moving it elsewhere works', async ({ page }) => {
  expect(projectId, 'the project from the test before').not.toBe('');
  const beds = await folderIdOf(page, 'Beds');
  await openFiles(page, `/files?project=${projectId}&folder=${beds}`);
  const move = await tool(page, 'move-folder');
  await move.getByLabel('Move it, with everything in it, into').selectOption({ label: 'Beds › Tomatoes' });
  await move.getByRole('button', { name: 'Move' }).click();
  const problem = move.getByTestId('problem');
  await expect(problem).toHaveAttribute('data-code', 'folder_cycle');
  await expect(problem).toContainText('A folder cannot go inside itself or inside one of its own folders.');
  await expect(problem).toContainText('Nothing was changed.');
  await expect(page).not.toHaveURL(/notice=/);

  // Tools moves into Beds.
  const tools = await folderIdOf(page, 'Tools');
  await openFiles(page, `/files?project=${projectId}&folder=${tools}`);
  const moveTools = await tool(page, 'move-folder');
  await moveTools.getByLabel('Move it, with everything in it, into').selectOption({ label: 'Beds' });
  await moveTools.getByRole('button', { name: 'Move' }).click();
  await expect(page).toHaveURL(/notice=folder-moved/);
  await settle(page);
  await expect(page.getByTestId('files-crumbs')).toHaveText(`Files and folders › ${projectName} › Beds`);

  // A second project with the same name is refused in plain words too.
  const again = await tool(page, 'new-project');
  await again.getByLabel('Name').fill(projectName.toUpperCase());
  await again.getByRole('button', { name: 'Create project' }).click();
  await expect(again.getByTestId('problem')).toHaveAttribute('data-code', 'project_name_taken');
  await expect(again.getByTestId('problem')).toContainText('A project with that name already exists.');
});

test('saved views fill themselves from the records', async ({ page }) => {
  const { decidedId, waitingId } = await seed();
  const row = (id: string) => page.locator(`[data-testid="files-row"][data-source="${id}"]`);

  await openFiles(page);
  await page.getByTestId('files-views').getByRole('link', { name: /^Waiting for me/ }).click();
  await expect(page).toHaveURL(/\/files\?view=waiting$/);
  await settle(page);
  await expect(page.getByTestId('files-place-title')).toHaveText('Waiting for me');
  await expect(page.getByTestId('files-views').getByRole('link', { name: /^Waiting for me/ })).toHaveAttribute('aria-current', 'page');
  await expect(row(waitingId)).toContainText('1 waiting');
  // A suggestion waiting is no decision in force: no "decided" on its row (the owner's decision 30).
  await expect(row(waitingId).getByTestId('files-row-decided')).toHaveCount(0);
  await expect(row(decidedId)).toHaveCount(0);

  await openFiles(page, '/files?view=decided_now');
  await expect(row(decidedId)).toBeVisible();
  // Its row says how many decisions in force rest on it, in a green tag (the owner's decision 30).
  await expect(row(decidedId).getByTestId('files-row-decided')).toHaveText('1 decided');
  await expect(row(decidedId).getByTestId('files-row-decided')).toHaveClass('tag ok');
  await expect(row(waitingId)).toHaveCount(0);

  // Not in a folder yet: the waiting source is; the one filed above is not.
  await openFiles(page, '/files?view=unfiled');
  await expect(page.getByTestId('files-place-title')).toHaveText('Not in a folder yet');
  await expect(row(waitingId)).toBeVisible();
  await expect(row(decidedId)).toHaveCount(0);
});

test('a source filed only in a project archived since is reached by browsing: Archived projects, the project, its folder', async ({ page }) => {
  // Through the API, as the web app has no control to archive a project: a source filed only in a folder of a
  // project, and that project archived afterwards. It is in no project in use and not under "Not in a folder yet".
  const title = `Seed list ${runId}`;
  const archivedName = `Allotment ${runId}`;
  const api = await request.newContext({ baseURL: apiUrl });
  let sourceId = '';
  let archivedId = '';
  try {
    sourceId = (await post(api, '/v1/sources', { title, kind: 'paste', content: `${title}\n\nOwner: We sow the beans in April.\n` })).id;
    archivedId = (await post(api, '/v1/projects', { name: archivedName })).id;
    const folderId = (await post(api, '/v1/folders', { projectId: archivedId, name: 'Seeds' })).id;
    await post(api, '/v1/filing', { sourceIds: [sourceId], folderId });
    const archived = await api.patch(`/v1/projects/${archivedId}`, { data: { archived: true } });
    expect(archived.ok(), `archiving: ${archived.status()} ${await archived.text()}`).toBeTruthy();
  } finally {
    await api.dispose();
  }
  const row = page.locator(`[data-testid="files-row"][data-source="${sourceId}"]`);
  await openFiles(page, '/files?view=unfiled');
  await expect(row).toHaveCount(0);

  // Files and folders: the fold at the end of the tree holds the archived projects, closed until opened.
  await openFiles(page);
  const fold = page.getByTestId('files-tree').getByTestId('files-archived');
  await expect(fold).not.toHaveAttribute('open');
  const node = fold.getByTestId('tree-project').filter({ hasText: archivedName });
  await expect(node).toBeHidden();
  await fold.locator('summary').click();
  await expect(fold).toHaveAttribute('open', '');
  await expect(node).toBeVisible();
  await expect(node).toContainText('Archived');
  await node.click();
  await expect(page).toHaveURL(new RegExp(`/files\\?project=${archivedId}$`));
  await settle(page);

  // The project, marked Archived and browsed as any project; nothing can be filed or changed in it.
  await expect(page.getByTestId('files-place-title')).toHaveText(archivedName);
  await expect(page.getByTestId('project-archived')).toHaveText('Archived');
  await expect(page.getByTestId('archived-note')).toContainText('nothing new can be filed in it');
  await expect(page.getByTestId('files-crumbs')).toHaveText('Files and folders › Archived projects');
  await expect(page.getByTestId('files-archived')).toHaveAttribute('open', '');
  await expect(page.getByTestId('files-archived').getByTestId('tree-project').filter({ hasText: archivedName })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('new-folder')).toHaveCount(0);
  await page.getByTestId('files-folder-row').filter({ hasText: 'Seeds' }).click();
  await settle(page);

  // Its folder, and the source in it.
  await expect(page.getByTestId('files-place-title')).toHaveText('Seeds');
  await expect(page.getByTestId('files-crumbs')).toHaveText(`Files and folders › Archived projects › ${archivedName}`);
  for (const tool of ['new-folder', 'rename-folder', 'move-folder', 'remove-folder']) await expect(page.getByTestId(tool)).toHaveCount(0);
  await expect(row).toBeVisible();
  // Nothing is marked in it: the row says nothing about marks; the details do (A10).
  await expect(row.getByTestId('files-row-badge')).toHaveCount(0);
  await expect(row).not.toContainText('Nothing marked yet');

  // Its details mark the project Archived, and do not offer it for filing.
  await row.getByTestId('files-details-link').click();
  await settle(page);
  const details = page.getByTestId('files-details');
  await expect(details.getByRole('heading', { level: 2 })).toHaveText(title);
  const where = details.getByTestId('details-project').filter({ hasText: archivedName });
  await expect(where.getByTestId('details-archived')).toHaveText('Archived');
  await expect(where.getByTestId('details-path')).toHaveText(new RegExp(`^${archivedName} › Seeds`));
  await expect(details.locator(`optgroup[label="${archivedName}"]`)).toHaveCount(0);

  // It opens to read, and the reading view's crumbs lead back to the archived project.
  await row.getByTestId('files-open').click();
  await expect(page).toHaveURL(new RegExp(`/sources/${sourceId}/read$`));
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await page.getByTestId('reader-crumbs').getByRole('link', { name: archivedName }).click();
  await expect(page).toHaveURL(new RegExp(`/files\\?project=${archivedId}$`));
  await settle(page);
  await expect(page.getByTestId('files-place-title')).toHaveText(archivedName);
});

test('phone: the tree is a sheet opened from the place’s chip; the crumbs and folder rows lead the way; chosen details open as a sheet', async ({ page }) => {
  const { waitingId, waitingTitle } = await seed();
  await page.setViewportSize({ width: 390, height: 844 });
  await openFiles(page);
  // The files come first: the tree is closed, behind a chip that names the place (A8). Nothing chosen yet: no details.
  await expect(page.getByTestId('files-tree')).toBeHidden();
  await expect(page.getByTestId('files-details')).toBeHidden();
  const where = page.getByTestId('files-where');
  await expect(where).toHaveText(/Everything/);
  await where.click();
  await expect(page).toHaveURL(/#projects$/);
  const tree = page.getByTestId('files-tree');
  await expect(tree).toBeVisible();
  expect(await tree.evaluate(el => getComputedStyle(el).position)).toBe('fixed');
  const sheetBox = (await tree.boundingBox())!;
  expect(Math.abs(sheetBox.y + sheetBox.height - 844)).toBeLessThanOrEqual(1.5);
  await expect(tree.getByTestId('tree-everything')).toHaveAttribute('aria-current', 'page');
  await expect(tree.getByTestId('new-project')).not.toHaveAttribute('open');
  await tree.getByTestId('files-tree-close').click();
  await expect(tree).toBeHidden();

  // No row looks chosen while nothing is open (A21). Each row: the title and its small line, its
  // tags under them, and "Details" (three dots, with its full name) at the right of both, on no line of its own.
  await expect(page.locator('[data-testid="files-row"][data-selected]')).toHaveCount(0);
  const waitingRow = page.locator(`[data-testid="files-row"][data-source="${waitingId}"]`);
  const title = (await waitingRow.getByTestId('files-open').boundingBox())!;
  const badge = (await waitingRow.getByTestId('files-row-badge').boundingBox())!;
  const detailsButton = (await waitingRow.getByTestId('files-details-link').boundingBox())!;
  expect(badge.y, 'the tags are under the title').toBeGreaterThanOrEqual(title.y + title.height - 1);
  const words = (await waitingRow.locator('[data-testid="files-open"]').locator('xpath=..').boundingBox())!;
  expect(detailsButton.x, 'Details is at the right of the title and the tags').toBeGreaterThanOrEqual(Math.max(words.x + words.width, badge.x + badge.width) - 1);
  expect(detailsButton.y, 'Details starts beside the words, not above them').toBeGreaterThanOrEqual(words.y - 1);
  expect(detailsButton.y + detailsButton.height, 'Details takes no line of its own').toBeLessThanOrEqual(badge.y + badge.height + 1);
  expect(detailsButton.height).toBeGreaterThanOrEqual(44);
  expect(detailsButton.width).toBeGreaterThanOrEqual(44);

  await page.locator(`[data-testid="files-row"][data-source="${waitingId}"]`).getByTestId('files-details-link').click();
  await expect(page).toHaveURL(new RegExp(`item=${waitingId}`));
  await settle(page);
  const sheet = page.getByTestId('files-details');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('heading', { level: 2 })).toHaveText(waitingTitle);
  // The sheet sits on the foot of the screen (there is no menu bar there any more, ADR-0023 §2), and the menu button
  // in the top bar is clear of it, above it (WCAG 2.4.11).
  const box = (await sheet.boundingBox())!;
  expect(Math.abs(box.y + box.height - 844)).toBeLessThanOrEqual(1.5);
  const menuButton = (await page.getByTestId('menu-open').boundingBox())!;
  expect(menuButton.y + menuButton.height, 'the menu button is above the sheet').toBeLessThanOrEqual(box.y);
  expect(menuButton.y, 'the menu button is in the window').toBeGreaterThanOrEqual(0);
  expect(await sheet.evaluate(el => getComputedStyle(el).position)).toBe('fixed');
  await sheet.getByTestId('details-close').click();
  await expect(page).not.toHaveURL(/item=/);
  await settle(page);
  await expect(page.getByTestId('files-details')).toBeHidden();

  await openFiles(page, `/files?project=${projectId}`);
  await expect(page.getByTestId('files-tree')).toBeHidden();
  await expect(page.getByTestId('files-where')).toHaveText(new RegExp(projectName));
  await expect(page.getByTestId('files-crumbs').getByRole('link', { name: 'Files and folders' })).toBeVisible();
  await page.getByTestId('files-folder-row').filter({ hasText: 'Beds' }).click();
  await settle(page);
  await expect(page.getByTestId('files-place-title')).toHaveText('Beds');
});

test('the opening screen: Files and folders or Ask POII opens POII, Home stays in the menu, and Home can be chosen again', async ({ page }) => {
  await openFiles(page, '/account');
  const card = page.getByTestId('opening-screen');
  await expect(card.getByRole('radio', { name: /^Home/ })).toBeChecked();
  await expect(card.getByRole('radio', { name: /^Ask POII/ })).toBeEnabled();

  await card.getByRole('radio', { name: /^Files and folders/ }).check();
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/account\?notice=opening-files$/);
  await settle(page);
  await expect(page.getByTestId('notice')).toHaveText('Saved. POII opens on Files and folders. Home stays in the menu.');

  // "/" now opens on Files and folders, and so does the POII mark in the header.
  await page.goto('/');
  await expect(page).toHaveURL(/\/files$/);
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Files and folders');
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await expect(nav.getByRole('link', { name: WORDS.files, exact: true })).toHaveAttribute('aria-current', 'page');

  // Home is one step away, in the menu.
  await nav.getByRole('link', { name: WORDS.home, exact: true }).click();
  await expect(page).toHaveURL(/\/home$/);
  await settle(page);
  await expect(page).toHaveTitle(/^Home\b/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^POII keeps what you said/);
  await expect(nav.getByRole('link', { name: WORDS.home, exact: true })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('link', { name: 'POII' }).first().click();
  await expect(page).toHaveURL(/\/files$/);

  // Ask POII (ADR-0020 §9): "/" opens /ask.
  await openFiles(page, '/account');
  await page.getByTestId('opening-screen').getByRole('radio', { name: /^Ask POII/ }).check();
  await page.getByTestId('opening-screen').getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/notice=opening-ask$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/ask$/);
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ask POII');

  // Back to Home.
  await openFiles(page, '/account');
  await page.getByTestId('opening-screen').getByRole('radio', { name: /^Home/ }).check();
  await page.getByTestId('opening-screen').getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/notice=opening-start$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/$/);
  await settle(page);
  // Home: its window title says so; its main heading is what POII is for (owner decision 21).
  await expect(page).toHaveTitle(/^Home\b/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^POII keeps what you said/);
});
