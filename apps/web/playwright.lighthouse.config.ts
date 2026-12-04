import { defineConfig } from '@playwright/test';
import smoke from './playwright.config';

// Page speed, the lab half (test/lighthouse.lab.ts, scripts/lighthouse.ts): the smoke's configuration, so the same
// built API and web app start the same way on SMOKE_API_PORT and SMOKE_WEB_PORT, with only the Lighthouse run in it.
// Lighthouse writes its own reports (apps/web/lighthouse-report), so Playwright writes no HTML report and no trace.
if (process.env.POII_E2E_IDENTITY) throw new Error('The Lighthouse run measures pages under local-owner, as the smoke does: unset POII_E2E_IDENTITY');

export default defineConfig({
  ...smoke,
  testMatch: /lighthouse\.lab\.ts$/,
  testIgnore: [],
  reporter: [['list']],
  use: { ...smoke.use, trace: 'off' },
});
