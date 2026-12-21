// The app's frame in one call (owner's page budget, 21 Dec 2026: at most 6 calls in 2 rounds a page). `POST /v1/frame`
// records this page's visit and answers who is asking, the review count, the menu's projects, what the person opened
// last and what AI cost, all of which the frame used to read with seven calls in three rounds. Read once per request,
// only for a page with the menu (lib/navigation showsMenu); lib/visit, lib/me and lib/menu read their parts from it.
import { headers } from 'next/headers';
import { cache } from 'react';
import type { FrameResponse } from '@poii/contracts';
import { apiJson, toProblem, type Result } from './api';
import { showsMenu } from './navigation';
import { openedItemOf } from './opened';
import { PATH_HEADER } from './session';

/** Whether this request's page has the menu, from the path the proxy passed (unknown means it has). */
export const pageHasMenu = cache(async (): Promise<boolean> => {
  const path = (await headers()).get(PATH_HEADER);
  const pathname = path?.split(/[?#]/, 1)[0] || '/';
  // The folded lists' old addresses only send the browser on (lib/folds.ts): no frame, no visit recorded.
  if (FOLDED.has(pathname)) return false;
  return showsMenu(pathname);
});

/** Pages that only redirect to where their list was folded (app/sources/page.tsx, app/decisions/page.tsx). */
const FOLDED = new Set(['/sources', '/decisions']);

/**
 * The one frame call of this request; null on a page without the menu, which records no visit. Never throws and never
 * redirects: a navigation error is passed on, any other failure is the problem (lib/me sends a 401 to sign in).
 */
export const frameCall = cache(async (): Promise<Result<FrameResponse> | null> => {
  if (!(await pageHasMenu())) return null;
  try {
    // On a page that shows one item it names it, for the person's list of what they opened last (lib/opened.ts).
    const opened = openedItemOf((await headers()).get(PATH_HEADER));
    return { ok: true, data: await apiJson<FrameResponse>('/v1/frame', { method: 'POST', body: opened ? { opened } : {} }) };
  } catch (error) {
    const { unstable_rethrow } = await import('next/navigation');
    unstable_rethrow(error);
    return { ok: false, problem: toProblem(error) };
  }
});
