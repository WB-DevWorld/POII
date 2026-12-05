import type { Page } from '@playwright/test';
import { expect } from './security-guard';

// Moving by keyboard and checking where focus is, for keyboard-journey.spec.ts and signin.spec.ts (ADR-0015 Targets:
// the whole journey works by keyboard alone; WCAG 2.4.7 and 2.4.11).

/** Presses Tab (Shift+Tab with `back`) until the focused element matches `selector`; fails after `max` presses. */
export async function tabTo(page: Page, selector: string, { back = false, max = 300 }: { back?: boolean; max?: number } = {}): Promise<void> {
  for (let presses = 1; presses <= max; presses++) {
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
    if (await page.evaluate(s => document.activeElement?.matches(s) ?? false, selector)) return;
  }
  throw new Error(`${back ? 'Shift+Tab' : 'Tab'} never reached ${selector} in ${max} presses`);
}

/**
 * Focus is on `selector` (waiting for it after a form was sent: the page that comes back puts it there), shows a
 * ring, and is in the window and not entirely hidden behind something else (WCAG 2.4.11): at least one of five points
 * spread over its visible part shows the element itself.
 */
export async function expectFocus(page: Page, selector: string, what: string) {
  await expect
    .poll(() => page.evaluate(s => document.activeElement?.matches(s) ?? false, selector), { message: `${what}: focus is on ${selector}` })
    .toBe(true);
  const focus = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const style = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const left = Math.max(r.left, 0);
    const right = Math.min(r.right, window.innerWidth);
    const top = Math.max(r.top, 0);
    const bottom = Math.min(r.bottom, window.innerHeight);
    const inView = right > left && bottom > top;
    const points = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]] as const;
    const shown =
      inView &&
      points.some(([x, y]) => {
        const hit = document.elementFromPoint(left + (right - left) * x, top + (bottom - top) * y);
        return !!hit && (hit === el || el.contains(hit));
      });
    const cover = inView ? document.elementFromPoint((left + right) / 2, (top + bottom) / 2) : null;
    return {
      name: `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 50)}"`,
      outline: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2,
      shadow: style.boxShadow !== 'none',
      inView,
      shown,
      cover: cover ? `${cover.tagName.toLowerCase()}.${String(cover.className).slice(0, 40)}` : null,
    };
  });
  expect(focus.outline || focus.shadow, `${what}: ${focus.name} shows a focus ring`).toBe(true);
  expect(focus.inView, `${what}: ${focus.name} is in the window`).toBe(true);
  expect(focus.shown, `${what}: ${focus.name} is not hidden (covered by ${focus.cover})`).toBe(true);
}
