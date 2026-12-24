import { expect, test } from './security-guard';

// Work apps (/settings/connector-apps, ADR-0027), off as they are unless the owner switches them on: not in the menu,
// and the page says so without an error, with and without JavaScript. The forms' checks: work-apps.test.ts. Reading, keys
// and who may: apps/api/test/connector-apps.api.test.ts.

test('Work apps switched off: not in the menu, and the page says so, with and without JavaScript', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/home');
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await expect(nav.getByTestId('nav-people')).toBeAttached();
  await expect(nav.getByTestId('nav-work-apps')).toHaveCount(0);
  const plain = await browser.newContext({ javaScriptEnabled: false });
  for (const p of [page, await plain.newPage()]) {
    await p.goto('/settings/connector-apps?app=github');
    await expect(p.getByRole('heading', { level: 1 })).toHaveText('Work apps');
    await expect(p.getByTestId('work-apps-off')).toContainText('Work apps are switched off on this POII.');
    await expect(p.getByTestId('problem')).toHaveCount(0);
    await expect(p.getByTestId('work-app-form')).toHaveCount(0);
    await expect(p.getByTestId('technical-details')).not.toHaveAttribute('open', /.*/);
  }
  await plain.close();
});
