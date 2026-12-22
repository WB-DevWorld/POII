import { headers } from 'next/headers';
import { cache } from 'react';
import type { VisitResponse } from '@poii/contracts';
import { apiJson } from './api';
import { openedItemOf } from './opened';
import { PATH_HEADER } from './session';

/**
 * Notes this page as part of the person's visit (ADR-0015 §3, "what changed since your last visit"), once per
 * request: the root layout calls it for every page, and Start reads the same answer. On a page that shows one item (a
 * source on its page or in the Reader, a record, a chat) it also names that item, with where in a source the person is
 * when the address says so (lib/opened.ts), for their own list of what they opened last (ADR-0023 §9 item 2). Never
 * throws and never sends anyone to sign in: signed out, on the sign-in page itself, or with the API away, it is simply
 * null.
 */
export const recordVisit = cache(async (): Promise<VisitResponse | null> => {
  try {
    const opened = openedItemOf((await headers()).get(PATH_HEADER));
    return await apiJson<VisitResponse>('/v1/me/visit', { method: 'POST', body: opened ? { opened } : {} });
  } catch (error) {
    const { unstable_rethrow } = await import('next/navigation');
    unstable_rethrow(error);
    return null;
  }
});
