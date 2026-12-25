// What the menu shows besides its fixed items (ADR-0023 §2 and §4): how many records wait for review, the person's
// projects, what the person opened last, and what AI cost today. Read on the server, once per request, from the frame
// call (lib/frame, POST /v1/frame); the menu is left without them when it fails, and it never sends anyone to sign in
// (the page itself does that). The words and the figures' rules are in ./navigation, which the browser also loads.
import { cache } from 'react';
import type { RecordCountResponse } from '@poii/contracts';
import { apiJson } from './api';
import { MENU_PROJECTS, MENU_RECENT, type MenuLink } from './navigation';
import { menuLine } from './menu-line';
import { projectHref } from './project-page';
import { recentHref } from './recent';
import { frameCall } from './frame';

export type MenuData = {
  /** Records awaiting review, as the API counts them; null when the API did not say. */
  waiting: number | null;
  /** The first projects in use, as the API lists them; "All projects" leads to the rest. */
  projects: MenuLink[];
  /**
   * What the person opened last, newest first (GET /v1/me/recent, ADR-0023 §9 item 2): sources, records and chats,
   * each leading back to where they were. Their own list: nobody else's opening shows here.
   */
  recent: MenuLink[];
  /** What AI cost today (UTC), over every provider; null when not asked for or not known. */
  spentTodayUsd: number | null;
  /** Today's limits (UTC) of every provider added up; null when not asked for or not known. */
  capTodayUsd: number | null;
};

async function quietly<T>(path: string): Promise<T | null> {
  try {
    return await apiJson<T>(path);
  } catch (error) {
    const { unstable_rethrow } = await import('next/navigation');
    unstable_rethrow(error);
    return null;
  }
}

/**
 * How many records wait for review: the API counts them, exactly and whatever the number (the frame's
 * `waitingForReview`, or GET /v1/records/count with the filter of the review queue on a page without the frame), so the
 * menu never reads the queue itself to count it. This function is the one place the count is read.
 */
export const waitingCount = cache(async (): Promise<number | null> => {
  const frame = await frameCall();
  if (frame?.ok) return frame.data.waitingForReview;
  const counted = await quietly<RecordCountResponse>('/v1/records/count?reviewState=candidate');
  return counted && Number.isInteger(counted.total) && counted.total >= 0 ? counted.total : null;
});

/** The menu's data for this request. `withSpending`: only for someone the menu offers "AI spending today". */
export const menuData = cache(async (withSpending: boolean): Promise<MenuData> => {
  const frame = await frameCall();
  const data = frame?.ok ? frame.data : null;
  // The frame answers AI spending only to whoever may spend, the same people the menu offers it to.
  const usage = withSpending ? data?.aiUsage ?? null : null;
  return {
    waiting: data ? data.waitingForReview : null,
    projects: (data?.projects.items ?? []).slice(0, MENU_PROJECTS).map(p => ({ href: projectHref(p.id), label: p.name, shown: menuLine(p.name) })),
    recent: (data?.recent?.items ?? []).slice(0, MENU_RECENT).map(item => ({ href: recentHref(item), label: item.title, shown: menuLine(item.title) })),
    spentTodayUsd: usage ? usage.providers.reduce((sum, p) => sum + p.daily.spentUsd, 0) : null,
    capTodayUsd: usage ? usage.providers.reduce((sum, p) => sum + p.daily.capUsd, 0) : null,
  };
});
