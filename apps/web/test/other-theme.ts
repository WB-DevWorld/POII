import AxeBuilder from '@axe-core/playwright';
import type { Page, TestInfo } from '@playwright/test';
import { expect } from './security-guard';

// The other theme on a page that is already open (ADR-0023 §11: both themes on both shapes of the shell).
//
// A page takes its colours from the tokens of globals.css, and nothing else changes with the theme: the same HTML,
// the same boxes. So a page that was opened and checked in one theme need not be opened again for the other: the
// device's setting is turned over where the page stands, and only what depends on the colours is checked a second
// time. That costs a fraction of a second a page, where opening every page again in the other theme cost as much as
// the first pass (minutes over the whole suite).

export type Scheme = 'light' | 'dark';
export const otherScheme = (scheme: Scheme): Scheme => (scheme === 'light' ? 'dark' : 'light');

/** The page colour (--bg) of each theme, as section 1 of globals.css sets it. */
const PAGE_COLOUR: Record<Scheme, string> = { light: '#f4f3ee', dark: '#0e1513' };

/**
 * Turns the device's setting to `scheme` on the page as it stands, and returns once the page is painted in that
 * theme. Reduced motion is asked for with it, so no colour is caught halfway through a transition (globals.css cuts
 * every transition short for it); anything still running is waited for. `restore: true` is for the way back on a
 * page that is checked further: the colours change with reduced motion still on, then motion is given back.
 */
export async function showInScheme(page: Page, scheme: Scheme, what: string, { restore = false } = {}) {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  const shown = await page.evaluate(async () => {
    // Reading a style makes the browser work the new colours out now, which is when a transition would start.
    const colour = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim().toLowerCase();
    await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => undefined)));
    return colour;
  });
  expect(shown, `${what}: the page is in the ${scheme} theme`).toBe(PAGE_COLOUR[scheme]);
  if (restore) await page.emulateMedia({ reducedMotion: null });
}

/** The axe rules whose answer depends on the colours: the contrast of text, and a link told apart from the text around it. */
const COLOUR_RULES = ['color-contrast', 'link-in-text-block'];

/** axe on the page as it stands, for the rules that depend on the colours only: no serious or critical finding. */
export async function expectNoSeriousColourFindings(page: Page, what: string, testInfo?: TestInfo) {
  const results = await new AxeBuilder({ page }).withRules(COLOUR_RULES).analyze();
  const serious = results.violations
    .filter(v => v.impact === 'serious' || v.impact === 'critical')
    .map(v => `${v.id}: ${v.help} → ${v.nodes.slice(0, 5).map(n => `${n.target.join(' ')} (${n.failureSummary?.replace(/\s+/g, ' ')})`).join(' | ')}`);
  if (testInfo && serious.length) await testInfo.attach(`axe colours ${what}`, { body: serious.join('\n'), contentType: 'text/plain' });
  expect(serious, `${what}: serious or critical findings that depend on the colours`).toEqual([]);
  // The rules did look at the page: a pass that found nothing to judge would prove nothing.
  expect(results.passes.length + results.incomplete.length + results.violations.length, `${what}: the colour rules found something to judge`).toBeGreaterThan(0);
}
