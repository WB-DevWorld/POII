import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './security-guard';

// Where a source is, in the reading view (the reading-first sketches 2, 3, 11 and 12): the breadcrumb names its
// project and folder, and from 1920 px a pane lists what else is in that folder. Against the real built API and
// web app; data made through the API (local-owner).
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

type Seed = { plans: string; next: string; loose: string; folderId: string; projectName: string };

async function seed(request: APIRequestContext): Promise<Seed> {
  const decision = 'We plant the beans in May.';
  const plansText = `Garden plan (${runId})\n\n${decision} The peas go in after.`;
  const plans = await post(request, '/v1/sources', { title: `Garden plan ${runId}`, kind: 'paste', content: plansText });
  const next = await post(request, '/v1/sources', { title: `Seed order ${runId}`, kind: 'paste', content: `Seed order (${runId}): beans, peas.` });
  const loose = await post(request, '/v1/sources', { title: `Loose note ${runId}`, kind: 'paste', content: `A note filed nowhere (${runId}).` });
  const startChar = plansText.indexOf(decision);
  await post(request, '/v1/records', {
    kind: 'decision', title: `Beans in May (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: plans.id, startChar, endChar: startChar + decision.length }],
  });
  const projectName = `Allotment ${runId}`;
  const project = await post(request, '/v1/projects', { name: projectName });
  const folder = await post(request, '/v1/folders', { projectId: project.id, name: 'Plans' });
  await post(request, '/v1/filing', { sourceIds: [plans.id, next.id], folderId: folder.id, home: true }, 200);
  return { plans: plans.id, next: next.id, loose: loose.id, folderId: folder.id, projectName };
}

let data: Seed | undefined;
const seeded = async (request: APIRequestContext) => (data ??= await seed(request));

test('the breadcrumb names the project and folder; a source filed nowhere says so', async ({ page, request }) => {
  const d = await seeded(request);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/sources/${d.plans}/read`);
  const crumbs = page.getByTestId('reader-crumbs');
  await expect(crumbs, 'the path ends in the source itself').toHaveText(`Files and folders › ${d.projectName} › Plans › Garden plan ${runId}`);
  await expect(crumbs.getByRole('link', { name: 'Plans' })).toHaveAttribute('href', new RegExp(`folder=${d.folderId}`));
  await expect(page.getByTestId('reader-lead')).toContainText('kept exactly as it arrived');
  // The folder pane is for very wide screens only.
  await expect(page.getByTestId('reader-place')).toBeHidden();

  await crumbs.getByRole('link', { name: 'Plans' }).click();
  await expect(page).toHaveURL(new RegExp(`/files\\?.*folder=${d.folderId}`));

  await page.goto(`/sources/${d.loose}/read`);
  await expect(page.getByTestId('reader-crumbs')).toHaveText(`Files and folders › Not in a folder yet › Loose note ${runId}`);
});

test('from 1920 px a pane lists what else is in the folder, this source marked as the current one', async ({ page, request }) => {
  const d = await seeded(request);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/sources/${d.plans}/read`);
  const pane = page.getByTestId('reader-place');
  await expect(pane).toBeVisible();
  await expect(pane.getByRole('heading', { level: 2 })).toHaveText('Plans');
  await expect(pane.getByRole('link', { name: new RegExp(`Garden plan ${runId}`) })).toHaveAttribute('aria-current', 'page');
  await expect(pane.getByRole('link', { name: new RegExp(`Loose note ${runId}`) })).toHaveCount(0);

  // The text keeps its reading measure: the pane sits beside it, never on top of it.
  const [paneBox, textBox] = await Promise.all([pane.boundingBox(), page.getByTestId('reading-text').boundingBox()]);
  expect(paneBox!.x + paneBox!.width).toBeLessThanOrEqual(textBox!.x);

  await pane.getByRole('link', { name: new RegExp(`Seed order ${runId}`) }).click();
  await expect(page).toHaveURL(new RegExp(`/sources/${d.next}/read`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Seed order ${runId}`);
});
