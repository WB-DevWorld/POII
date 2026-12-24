import { cache } from 'react';
import type { VisitResponse } from '@poii/contracts';
import { frameCall } from './frame';

/**
 * Notes this page as part of the person's visit (ADR-0015 §3, "what changed since your last visit"), once per
 * request: the frame call records it (lib/frame), for every page with the menu, and Start reads the same answer. On a
 * page that shows one item (a source on its page or in the Reader, a record, a chat) it also names that item, with
 * where in a source the person is when the address says so (lib/opened.ts), for their own list of what they opened last
 * (ADR-0023 §9 item 2). Never throws and never sends anyone to sign in: signed out, on a page without the menu, or with
 * the API away, it is simply null.
 */
export const recordVisit = cache(async (): Promise<VisitResponse | null> => {
  const frame = await frameCall();
  return frame?.ok ? frame.data.visit : null;
});
