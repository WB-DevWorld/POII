// Waiting for the fonts before a page is measured (ADR-0023 §11: "the layout checks wait for the fonts to load before
// they measure"). POII's fonts come with `font-display: swap` (src/app/fonts.ts): a page is laid out in a system font
// first and again when its font files are there, so a measurement taken at the load event could judge either layout.
// CI's browser has one system font, DejaVu Sans, far wider than Geist: without this wait a check there would pass or
// fail on a font no person sees for longer than a moment.
import type { APIRequestContext, APIResponse, Page } from '@playwright/test';
import { expect } from './security-guard';

/** The family every page's text is set in (globals.css --font-sans). */
export const BODY_FONT = 'Geist';
/**
 * The most a page's fonts may take. They are POII's own files, preloaded or a few kilobytes each, so they arrive in
 * milliseconds; the limit is for a busy CI machine. A page still waiting after it fails the check: it is never
 * measured half-loaded, and never waits without end.
 */
export const FONTS_TIMEOUT_MS = 10_000;

export type FontState = { settled: boolean; faces: Array<{ family: string; status: string }> };

/** In the browser: lays the page out, so every font its text needs has been asked for, and waits until none is loading. */
function settleFonts(limit: number): Promise<FontState> {
  const deadline = performance.now() + limit;
  const faces = () => [...document.fonts].map(face => ({ family: face.family.replace(/^["']|["']$/g, ''), status: face.status as string }));
  const late = (ms: number) => new Promise<false>(resolve => setTimeout(() => resolve(false), Math.max(0, ms)));
  return (async () => {
    for (;;) {
      // A font is fetched only once some text needs it, which the browser learns when it lays the page out.
      void document.documentElement.offsetHeight;
      const ready = await Promise.race([document.fonts.ready.then(() => true as const), late(deadline - performance.now())]);
      if (!ready) return { settled: false, faces: faces() };
      // The new font can change which text is shown in which face: look again until nothing is loading.
      void document.documentElement.offsetHeight;
      if (!faces().some(face => face.status === 'loading')) return { settled: true, faces: faces() };
    }
  })();
}

/**
 * Resolves once the page shows in its own fonts: nothing is still loading, and the body font is there. Fails, with the
 * page and the faces named, when a font is still loading after FONTS_TIMEOUT_MS or the body font did not load, so a
 * layout is never judged on the fallback by accident. A face no text on the page uses stays unloaded, and that is fine
 * (Geist Mono on a page without raw text); so is a fallback face whose system font is not on this machine.
 */
export async function fontsReady(page: Page, what = 'the page'): Promise<void> {
  const state = await page.evaluate(settleFonts, FONTS_TIMEOUT_MS);
  const where = `${what} (${new URL(page.url()).pathname})`;
  const named = (status: string) => state.faces.filter(face => face.status === status).map(face => face.family);
  expect(state.settled ? [] : named('loading'), `${where}: fonts still loading after ${FONTS_TIMEOUT_MS / 1000} s`).toEqual([]);
  expect(state.settled, `${where}: the fonts settled within ${FONTS_TIMEOUT_MS / 1000} s`).toBe(true);
  expect(named('loaded'), `${where}: the page's text is in ${BODY_FONT} (faces: ${state.faces.map(f => `${f.family} ${f.status}`).join(', ') || 'none'})`).toContain(BODY_FONT);
}

/**
 * Asks for a file as a stranger would: no cookie, and no redirect followed, so a file behind sign-in would answer with
 * its redirect and not with the sign-in page. If the connection drops before any answer (the server had just closed
 * the socket the last request used), it asks once more; an answer, whatever it says, is never asked for again.
 */
export async function askWithoutSession(request: APIRequestContext, path: string): Promise<APIResponse> {
  const ask = () => request.get(path, { maxRedirects: 0, headers: { cookie: '' } });
  try {
    return await ask();
  } catch (error) {
    if (!/ECONNRESET|socket hang up/.test(String(error))) throw error;
    return ask();
  }
}
