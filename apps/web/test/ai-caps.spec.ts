import type { AiCapsResponse, AiUsageResponse } from '@poii/contracts';
import { formatUsd } from '../src/lib/ai-spending';
import { openPersonMenu } from './menu';
import { expect, test } from './security-guard';
import { formatDay } from '../src/lib/format';

// AI spending (ADR-0015 §11) under local-owner, as in CI's main browser run (AI off): the owner reads every limit, what
// was spent and when each starts again, and is told why the limits cannot be changed here (no password to enter
// again). Changing a limit with the password, the refusals and other roles: ai-caps.signin.spec.ts.
const apiUrl = `http://127.0.0.1:${Number(process.env.SMOKE_API_PORT ?? 3001)}`;

test('AI spending: the owner finds it in the menu, reads the limits and the ledger, and is told changes need password sign-in', async ({ page, request }) => {
  const caps = (await (await request.get(`${apiUrl}/v1/ai/caps`)).json()) as AiCapsResponse;
  const usage = (await (await request.get(`${apiUrl}/v1/ai/usage`)).json()) as AiUsageResponse;
  expect(caps.canChange, 'local-owner has no password to enter again').toBe(false);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/glossary');
  await (await openPersonMenu(page)).getByRole('link', { name: 'AI spending', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/ai$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('AI spending');
  await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'AI spending', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('ai-off')).toContainText('AI is off on this POII');

  for (const provider of ['anthropic', 'openai'] as const) {
    const card = page.locator(`[data-testid="ai-caps-provider"][data-provider="${provider}"]`);
    const used = usage.providers.find(p => p.provider === provider)!;
    for (const period of ['daily', 'monthly'] as const) {
      const cap = caps.caps.find(c => c.provider === provider && c.period === period)!;
      const figures = period === 'daily' ? used.daily : used;
      const row = card.locator(`li[data-period="${period}"]`);
      await expect(row.getByTestId('cap-limit')).toContainText(formatUsd(cap.capUsd));
      await expect(row.getByTestId('cap-limit').locator('[data-code]')).toHaveAttribute('data-code', cap.source);
      await expect(row.getByTestId('cap-spent')).toHaveText(formatUsd(figures.spentUsd));
      await expect(row.getByTestId('cap-left')).toHaveText(formatUsd(figures.remainingUsd));
    }
    await expect(card.locator('li[data-period="daily"]')).toContainText(`${formatDay(usage.dayResetsAt)}, 00:00 UTC`);
    await expect(card.locator('li[data-period="monthly"]')).toContainText(`${formatDay(usage.monthResetsAt)}, 00:00 UTC`);
  }

  // The owner may manage the limits, but under local-owner there is no password to enter again: no form, the reason.
  await expect(page.getByTestId('caps-need-signin')).toContainText('runs without sign-in');
  // In words; the setting names only under Technical details, closed (ADR-0014).
  const settings = page.getByTestId('caps-need-signin').getByTestId('caps-settings');
  await expect(settings).not.toHaveAttribute('open', /.*/);
  await expect(settings.locator('dd').first()).toContainText('POII_AI_DAILY_CAP_USD_ANTHROPIC');
  expect(await page.getByTestId('caps-need-signin').innerText(), 'no setting name in the words').not.toContain('POII_');
  await expect(page.getByTestId('cap-change-form')).toHaveCount(0);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);

  // The API refuses a change whatever the page offers.
  const refused = await request.put(`${apiUrl}/v1/ai/caps`, {
    data: { provider: 'anthropic', period: 'daily', capUsd: 5, currentPassword: 'not checked under local-owner' },
  });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error).toBe('caps_need_local_signin');
});
