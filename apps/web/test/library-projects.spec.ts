import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './security-guard';
import { makeZip } from './zip-writer';

// ADR-0015 §5: the projects of a ChatGPT export become projects in Files and folders when the owner accepts them, and
// the conversations from them are filed there by a rule: those already imported at once, the rest when imported.
const runId = Date.now().toString(36);
const exportProject = `g-p-${runId}`;

function exportZip(): Buffer {
  const conversations = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8')) as Array<Record<string, unknown>>;
  const fresh = conversations.map((c, i) => ({
    ...c, conversation_id: `proj-${runId}-${i}`, id: `proj-${runId}-${i}`, title: `${String(c.title)} ${runId}`, gizmo_id: exportProject,
  }));
  return makeZip([{ name: 'conversations.json', data: JSON.stringify(fresh), deflate: true }]);
}

test('an export project is brought into Files and folders, and its conversations follow it there', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/imports/library/new');
  await page.getByLabel('Choose the export, or the files').setInputFiles({ name: `projects-${runId}.zip`, mimeType: 'application/zip', buffer: exportZip() });
  await page.getByTestId('upload-start').click();
  await expect(page).toHaveURL(/\/imports\/library\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await expect(page.getByTestId('batch-summary')).toContainText('2 conversations', { timeout: 60_000 });
  const batchUrl = page.url();

  // Bring in and import the first conversation only.
  await page.getByTestId('item').first().getByRole('checkbox').check();
  await page.getByTestId('decide-form').getByRole('button', { name: 'Bring in', exact: true }).click();
  await expect(page.getByText('Marked 1 item.')).toBeVisible();
  await page.goto(batchUrl);
  await page.getByTestId('import-form').getByRole('button', { name: 'Import the chosen items' }).click();
  await expect(page.getByTestId('import-result')).toContainText('Imported 1', { timeout: 60_000 });

  // The export project waits as a suggestion; accept it into a new project of its own name.
  await page.goto(batchUrl);
  const row = page.locator(`[data-export-project="${exportProject}"]`);
  await expect(row).toContainText('ChatGPT');
  await expect(row).toContainText('2 items');
  await row.getByRole('checkbox').check();
  await page.getByTestId('accept-projects-form').getByRole('button', { name: 'Bring the ticked projects into Files and folders' }).click();
  await expect(page.getByTestId('projects-accepted')).toContainText('now in Files and folders (1 new)');
  await expect(page.getByTestId('projects-accepted')).toContainText('1 source was filed');
  const link = row.getByRole('link');
  await expect(link).toBeVisible();

  // The project in Files and folders holds the imported conversation.
  await link.click();
  await expect(page).toHaveURL(/\/files\?project=/);
  await expect(page.getByRole('main')).toContainText(runId);

  // Importing the second conversation files it there too, by the same rule.
  await page.goto(`${batchUrl}?importStatus=not_imported`);
  await page.getByTestId('item').first().getByRole('checkbox').check();
  await page.getByTestId('decide-form').getByRole('button', { name: 'Bring in', exact: true }).click();
  await page.goto(batchUrl);
  await page.getByTestId('import-form').getByRole('button', { name: 'Import the chosen items' }).click();
  await expect(page.getByTestId('import-result')).toContainText('Imported 1', { timeout: 60_000 });
  await page.goto(batchUrl);
  await row.getByRole('link').click();
  await expect(page.getByTestId('loading')).toHaveCount(0);
  const titles = await page.getByRole('main').getByRole('link', { name: new RegExp(runId) }).allInnerTexts();
  expect(titles.length).toBeGreaterThanOrEqual(2);
});
