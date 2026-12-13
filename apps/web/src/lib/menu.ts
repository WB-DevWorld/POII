// What the menu shows besides its fixed items (ADR-0023 §2 and §4): how many records wait for review, the person's
// projects, what was brought in last, and what AI cost today. Read on the server, once per request, with calls the
// API already has; each is left out of the menu when it fails, and none ever sends anyone to sign in (the page
// itself does that). The words and the figures' rules are in ./navigation, which the browser also loads.
import { cache } from 'react';
import type { AiUsageResponse, ProjectView, RecordSummary, SourceView } from '@poii/contracts';
import { apiJson } from './api';
import { sourceOrigin } from './format';
import { MENU_PROJECTS, MENU_RECENT, WAITING_LIMIT, type MenuLink } from './navigation';

export type MenuData = {
  /** Records awaiting review, counted up to WAITING_LIMIT; null when the API did not say. */
  waiting: number | null;
  /** The first projects in use, as the API lists them; "All projects" leads to the rest. */
  projects: MenuLink[];
  /** What was brought in last, newest first, as Start's "Continue reading" lists it. */
  recent: MenuLink[];
  /** What AI cost today (UTC), over every provider; null when not asked for or not known. */
  spentTodayUsd: number | null;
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
 * How many records wait for review. No call of the API counts them, so this reads the review queue itself, as Start
 * and the current picture do, up to the most the API gives at once (WAITING_LIMIT): beyond that the menu says "200+".
 * This function is the one place the count is read: when the API can count the queue itself, it asks there instead
 * and the cap goes (WAITING_LIMIT in ./navigation, and the "200+" wording with it).
 */
export const waitingCount = cache(async (): Promise<number | null> => {
  const waiting = await quietly<RecordSummary[]>(`/v1/records?reviewState=candidate&limit=${WAITING_LIMIT}`);
  return waiting ? waiting.length : null;
});

/** The menu's data for this request. `withSpending`: only for someone the menu offers "AI spending today". */
export const menuData = cache(async (withSpending: boolean): Promise<MenuData> => {
  const [waiting, projects, recent, usage] = await Promise.all([
    waitingCount(),
    quietly<ProjectView[]>('/v1/projects'),
    quietly<SourceView[]>(`/v1/sources?limit=${MENU_RECENT}`),
    withSpending ? quietly<AiUsageResponse>('/v1/ai/usage') : null,
  ]);
  const inUse = (projects ?? []).filter(p => !p.archivedAt);
  return {
    waiting,
    projects: inUse.slice(0, MENU_PROJECTS).map(p => ({ href: `/files?project=${p.id}`, label: p.name })),
    recent: (recent ?? []).slice(0, MENU_RECENT).map(s => ({ href: `/sources/${s.id}/read`, label: sourceOrigin(s, '').title })),
    spentTodayUsd: usage ? usage.providers.reduce((sum, p) => sum + p.daily.spentUsd, 0) : null,
  };
});
