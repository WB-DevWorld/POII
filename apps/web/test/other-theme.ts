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
 * Turns the device's setting to `scheme` on the page as it stands, and returns once the page is in that theme's
 * colours. No colour may be caught halfway through a transition, so every transition the change started is taken to
 * its end at once. It is not waited for: a transition only moves when the browser draws a frame, and a page behind
 * another one (axe opens one to put its results together) may draw none, so a wait can last for ever.
 */
export async function showInScheme(page: Page, scheme: Scheme, what: string) {
  await page.emulateMedia({ colorScheme: scheme });
  const shown = await page.evaluate(() => {
    // Reading a style makes the browser work the new colours out now, which is when a transition starts.
    const colour = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim().toLowerCase();
    for (const animation of document.getAnimations()) {
      try {
        animation.finish();
      } catch {
        // One without an end cannot be finished; it is not a change of colours.
      }
    }
    return colour;
  });
  expect(shown, `${what}: the page is in the ${scheme} theme`).toBe(PAGE_COLOUR[scheme]);
}

/** The axe rules whose answer depends on the colours: the contrast of text, and a link told apart from the text around it. */
const COLOUR_RULES = ['color-contrast', 'link-in-text-block'];

type Finding = { id: string; impact?: string | null; help: string; nodes: Array<{ target: unknown[]; failureSummary?: string }> };
type Findings = { violations: Finding[]; passes: unknown[]; incomplete: unknown[] };

/**
 * The colour rules' findings on the page as it stands. After a full axe pass (expectNoSeriousAxeFindings) axe is
 * still in the page, and is asked there: one call, where a second AxeBuilder pass puts axe into the page again and
 * opens another page to put the results together (about half a second a page, a minute over the suite). On a page
 * axe has not been put into, AxeBuilder does it. POII's pages have no frames, which is what AxeBuilder's longer way
 * is for.
 */
async function colourFindings(page: Page): Promise<Findings> {
  const inPage = await page.evaluate(async rules => {
    const axe = (window as unknown as { axe?: { run(context: Document, options: object): Promise<Findings> } }).axe;
    if (!axe) return null;
    const results = await axe.run(document, { runOnly: { type: 'rule', values: rules } });
    return {
      violations: results.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 5).map(n => ({ target: n.target.map(String), failureSummary: n.failureSummary })) })),
      passes: results.passes.map(() => null),
      incomplete: results.incomplete.map(() => null),
    };
  }, COLOUR_RULES);
  return inPage ?? (await new AxeBuilder({ page }).withRules(COLOUR_RULES).analyze());
}

/** axe on the page as it stands, for the rules that depend on the colours only: no serious or critical finding. */
export async function expectNoSeriousColourFindings(page: Page, what: string, testInfo?: TestInfo) {
  const results = await colourFindings(page);
  const serious = results.violations
    .filter(v => v.impact === 'serious' || v.impact === 'critical')
    .map(v => `${v.id}: ${v.help} → ${v.nodes.slice(0, 5).map(n => `${n.target.join(' ')} (${n.failureSummary?.replace(/\s+/g, ' ')})`).join(' | ')}`);
  if (testInfo && serious.length) await testInfo.attach(`axe colours ${what}`, { body: serious.join('\n'), contentType: 'text/plain' });
  expect(serious, `${what}: serious or critical findings that depend on the colours`).toEqual([]);
  // The rules did look at the page: a pass that found nothing to judge would prove nothing.
  expect(results.passes.length + results.incomplete.length + results.violations.length, `${what}: the colour rules found something to judge`).toBeGreaterThan(0);
}
