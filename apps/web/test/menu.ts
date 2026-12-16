// The one menu in the browser tests (ADR-0023 §2 and §4): a side menu on a desktop, an icon rail on a tablet and a
// menu button on a phone, the last two opening the same drawer. A spec that follows a menu link asks for it here, so
// it works at whatever size the spec runs: on a desktop the link is in sight; elsewhere the drawer is opened first,
// as a person would.
import type { Locator, Page } from '@playwright/test';
import { DEVICE_WIDTHS, newChatNav, primaryNav, searchNav, spendingTodayNav } from '../src/lib/navigation';
import { expect } from './security-guard';

/**
 * The five menu words the owner decided on 2026-12-06 and may still change (ADR-0023 "Open points" 1). The browser
 * tests read them from the app's one list (lib/navigation), so a change of wording is one edit there; the unit test
 * test/tokens.test.ts is where the decided words are written out and checked.
 */
export const WORDS = {
  newChat: newChatNav.label,
  search: searchNav.label,
  home: primaryNav[0]!.label,
  files: primaryNav[3]!.label,
  spendingToday: spendingTodayNav.label,
} as const;

/** Where a tablet and a desktop begin, in px (ADR-0023 "Open points" 10), from the same one place. */
export const WIDTHS = DEVICE_WIDTHS;

/** The menu's landmark: at every size it holds the menu button (when there is one) and the menu itself. */
export const menuOf = (page: Page): Locator => page.getByRole('navigation', { name: 'Primary' });

/** Whether the menu is open as a drawer. */
export const drawerOpen = (page: Page): Promise<boolean> => page.getByTestId('menu').evaluate(el => el.matches(':popover-open'));

/**
 * The menu with every item in sight: as it stands on a desktop; on a phone and a tablet, after pressing the menu
 * button. Returns the landmark.
 */
export async function openMenu(page: Page): Promise<Locator> {
  const button = page.getByTestId('menu-open');
  if ((await button.isVisible()) && !(await drawerOpen(page))) {
    await button.click();
    await expect(page.getByTestId('menu-close'), 'the drawer opened').toBeVisible();
  }
  return menuOf(page);
}

/**
 * The person's row at the foot of the menu, folded open: their lists and setup pages, the theme and Sign out (a
 * <details>, open by itself on a page it holds). Opens the drawer first where the menu is behind its button.
 */
export async function openPersonMenu(page: Page): Promise<Locator> {
  const nav = await openMenu(page);
  const person = page.getByTestId('menu-person');
  if (!(await person.evaluate(el => (el as HTMLDetailsElement).open))) await person.locator('summary').click();
  await expect(person, 'the person\'s list is open').toHaveAttribute('open', '');
  return nav;
}

/**
 * A link of the menu by its exact words, with the drawer opened first where the menu is behind its button, and the
 * person's list folded open when the link is one of theirs.
 */
export async function menuLink(page: Page, name: string): Promise<Locator> {
  const nav = await openMenu(page);
  const link = nav.getByRole('link', { name, exact: true });
  if (await link.evaluate(el => !!el.closest('details:not([open])')).catch(() => false)) await openPersonMenu(page);
  return link;
}

/** How many records wait for review, as the API counts them: exactly, whatever the number. */
export async function waitingInApi(page: Page): Promise<number> {
  const api = `http://127.0.0.1:${Number(process.env.SMOKE_API_PORT ?? 3001)}`;
  const response = await page.request.get(`${api}/v1/records/count?reviewState=candidate`);
  expect(response.status(), 'the count of the review queue').toBe(200);
  const { total } = (await response.json()) as { total: number };
  expect(Number.isInteger(total), 'a whole number').toBe(true);
  return total;
}

/** The names the menu button and the Waiting for review item carry for `count` records (lib/navigation). */
export function countWords(count: number): { button: string; figure: string | null; item: string | null } {
  return {
    button: count === 0 ? 'Open the menu, nothing waiting for review' : `Open the menu, ${count} waiting for review`,
    figure: count === 0 ? null : String(count),
    item: count === 0 ? null : `${count} waiting`,
  };
}
