// Playwright `test` for every browser spec: a test fails when the browser refuses something under POII's
// Content-Security-Policy (a `securitypolicyviolation` event or a "Refused to …" console error) or rejects a
// security header (for example an unknown Permissions-Policy feature). ADR-0015 §8.
import { expect, test as base } from '@playwright/test';

type Report = (detail: string) => void;

export const test = base.extend<{ securityGuard: string[] }>({
  securityGuard: [
    async ({ context }, use) => {
      const problems: string[] = [];
      await context.exposeBinding('__poiiPolicyViolation', ({ page }, detail: string) => {
        problems.push(`${page.url()}: ${detail}`);
      });
      await context.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', event => {
          const report = (window as unknown as { __poiiPolicyViolation?: Report }).__poiiPolicyViolation;
          report?.(`${event.effectiveDirective} refused ${event.blockedURI || '(inline)'} at ${event.sourceFile}:${event.lineNumber} ${event.sample}`);
        });
      });
      context.on('console', message => {
        if (message.type() !== 'error') return;
        const text = message.text();
        if (/Content Security Policy|Permissions-Policy|Refused to/i.test(text)) problems.push(`console: ${text}`);
      });
      await use(problems);
      expect(problems, 'the browser refused something under the security headers').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
