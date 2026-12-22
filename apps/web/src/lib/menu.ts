// What the menu shows besides its fixed items (ADR-0023 §2 and §4): how many records wait for review, the person's
// projects, what the person opened last, and what AI cost today. Read on the server, once per request, with calls
// the API already has; each is left out of the menu when it fails, and none ever sends anyone to sign in (the page
// itself does that). The words and the figures' rules are in ./navigation, which the browser also loads.
import { cache } from 'react';
import type { AiUsageResponse, ProjectView, RecentResponse, RecordCountResponse } from '@poii/contracts';
import { apiJson } from './api';
import { MENU_PROJECTS, MENU_RECENT, type MenuLink } from './navigation';
import { projectHref } from './project-page';
import { recentHref } from './recent';
import { recordVisit } from './visit';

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
 * How many records wait for review: the API counts them, exactly and whatever the number (GET /v1/records/count,
 * with the filter of the review queue), so the menu never reads the queue itself to count it. This function is the
 * one place the count is read.
 */
export const waitingCount = cache(async (): Promise<number | null> => {
  const counted = await quietly<RecordCountResponse>('/v1/records/count?reviewState=candidate');
  return counted && Number.isInteger(counted.total) && counted.total >= 0 ? counted.total : null;
});

/** The menu's data for this request. `withSpending`: only for someone the menu offers "AI spending today". */
export const menuData = cache(async (withSpending: boolean): Promise<MenuData> => {
  const [waiting, projects, recent, usage] = await Promise.all([
    waitingCount(),
    quietly<ProjectView[]>('/v1/projects'),
    // The visit call first, so the page being shown is already in the list. The root layout makes the same call for
    // this request, and recordVisit answers both from one call (lib/visit); it never throws.
    recordVisit().then(() => quietly<RecentResponse>(`/v1/me/recent?limit=${MENU_RECENT}`)),
    withSpending ? quietly<AiUsageResponse>('/v1/ai/usage') : null,
  ]);
  const inUse = (projects ?? []).filter(p => !p.archivedAt);
  return {
    waiting,
    projects: inUse.slice(0, MENU_PROJECTS).map(p => ({ href: projectHref(p.id), label: p.name })),
    recent: (recent?.items ?? []).slice(0, MENU_RECENT).map(item => ({ href: recentHref(item), label: item.title })),
    spentTodayUsd: usage ? usage.providers.reduce((sum, p) => sum + p.daily.spentUsd, 0) : null,
    capTodayUsd: usage ? usage.providers.reduce((sum, p) => sum + p.daily.capUsd, 0) : null,
  };
});
