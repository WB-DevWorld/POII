import { expect, test } from './security-guard';

// #13 AI smoke, with AI off (as in CI): the source page links to the AI page, which explains why AI is
// unavailable (off, or never send to AI) and points to the manual path. No provider is involved.
const apiPort = Number(process.env.SMOKE_API_PORT ?? 3001);
const apiUrl = `http://127.0.0.1:${apiPort}`;
const runId = `${Date.now().toString(36)}`;

test('AI page explains AI is off and never-send sources are unavailable', async ({ page, request }) => {
  const allowed = await request.post(`${apiUrl}/v1/sources`, {
    data: { title: `AI smoke allowed ${runId}`, kind: 'paste', content: `AI smoke ${runId}: Decision: ship weekly.` },
  });
  expect(allowed.ok()).toBeTruthy();
  const allowedId = (await allowed.json()).id as string;
  const secret = await request.post(`${apiUrl}/v1/sources`, {
    data: { title: `AI smoke never send ${runId}`, kind: 'paste', content: `AI smoke secret ${runId}.`, aiAllowed: false },
  });
  expect(secret.ok()).toBeTruthy();
  const secretId = (await secret.json()).id as string;

  // With AI off the Reader offers no "Find decisions in this file"; an old link still leads to the page that says why.
  await page.goto(`/sources/${allowedId}/read?panel=details`);
  await expect(page.getByTestId('reader-details')).toBeVisible();
  await expect(page.getByTestId('reader-ai')).toHaveCount(0);
  await page.goto(`/sources/${allowedId}/ai`);
  await page.waitForURL(new RegExp(`/ai/check/${allowedId}`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Check before it is sent');
  await expect(page.getByTestId('ai-unavailable')).toHaveAttribute('data-reason', 'off');
  await expect(page.getByTestId('ai-prompt')).toHaveCount(0);

  // Organising with AI says AI is off in words; the setting's name is only under "Technical details" (ADR-0023 §6).
  await page.goto(`/ai/organise?source=${allowedId}`);
  const off = page.getByTestId('organise-unavailable');
  await expect(off).toHaveAttribute('data-reason', 'off');
  await expect(off).not.toContainText('POII_AI_ENABLED');
  await expect(page.getByTestId('organise-off-technical')).toContainText('POII_AI_ENABLED=true');

  await page.goto(`/ai/check/${secretId}`);
  await expect(page.getByTestId('ai-unavailable')).toHaveAttribute('data-reason', 'never_send');
  await expect(page.getByTestId('ai-unavailable')).toContainText('Never send to AI');
  await expect(page.getByRole('button', { name: /Prepare preview|Send/ })).toHaveCount(0);

  // The API refuses AI regardless of the page (off here: 503 ai_disabled).
  const direct = await request.post(`${apiUrl}/v1/ai/preview`, { data: { sourceId: secretId } });
  expect(direct.status()).toBe(503);
});
