import { expect, test } from './security-guard';

// Assistants (/settings/connector, ADR-0015 §13) under local-owner, the adapter the main suite runs. The connector needs
// POII's own sign-in, so here it is always off: the API answers 404 on every connector route, the menu does not offer
// the page, and the page says the connector is off and where the owner's checklist is, instead of failing. With the
// connector on (register, the client ID and secret shown once, a connection, revoke, disable, someone not allowed):
// connector-settings.signin.spec.ts. The API's own rules: apps/api/test/connector.api.test.ts.

test('Assistants with the connector off: not in the menu, and the page says the connector is off, with and without JavaScript', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/home');
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await expect(nav.getByTestId('nav-people')).toBeAttached();
  await expect(nav.getByTestId('nav-connector')).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Assistants', exact: true })).toHaveCount(0);

  for (const context of [page.context(), await browser.newContext({ javaScriptEnabled: false })]) {
    const p = context === page.context() ? page : await context.newPage();
    await p.goto('/settings/connector');
    await expect(p.getByRole('heading', { level: 1 })).toHaveText('Assistants');
    const off = p.getByTestId('connector-off');
    await expect(off).toContainText('The connector is off on this POII, so no assistant can connect to it.');
    // Words for people; the checklist's path only under Technical details, closed (ADR-0014).
    await expect(off.locator('xpath=following-sibling::p[1]')).toHaveText('The owner switches it on in the server settings, together with POII’s own sign-in.');
    const technical = p.getByTestId('technical-details');
    await expect(technical).not.toHaveAttribute('open', /.*/);
    await expect(technical.locator('dd')).toContainText('docs/runbooks/staging-deploy.md');
    // Saving chats from connected tools is off here too (POII_CAPTURE_ENABLED): the page says so and who switches it on.
    // With it on: capture-settings.signin.spec.ts.
    await expect(p.getByTestId('capture-off')).toContainText('Saving chats from connected tools is off on this POII. Once the owner switches it on');
    // Nothing to register, list or revoke, and no error.
    await expect(p.getByTestId('problem')).toHaveCount(0);
    await expect(p.getByTestId('register-form')).toHaveCount(0);
    await expect(p.getByTestId('connector-clients')).toHaveCount(0);
    await expect(p.getByTestId('connector-connections')).toHaveCount(0);
    if (p !== page) await context.close();
  }
});
