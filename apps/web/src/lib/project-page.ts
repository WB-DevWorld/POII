// A project's page (ADR-0023 §4): Overview, Chats, Files and folders, Records, Timeline, Connections. Timeline is
// part of the launch (the owner's decision of 2026-12-25, in place of "after launch" of 2026-12-15). Plain functions,
// shared by the page and its unit tests. The page keeps its state in the address: the section (`?section=`) and, in
// Files and folders and in Timeline, the page of the list (`?offset=`). Only known words and numbers are read.
import type { ProjectActivityDay, ProjectTimeline, SourceView } from '@poii/contracts';
import { formatDay } from './format';

export const PROJECT_SECTIONS = ['overview', 'chats', 'files', 'records', 'timeline', 'connections'] as const;
export type ProjectSection = (typeof PROJECT_SECTIONS)[number];

export const PROJECT_SECTION_LABELS: Record<ProjectSection, string> = {
  overview: 'Overview',
  chats: 'Chats',
  files: 'Files and folders',
  records: 'Records',
  timeline: 'Timeline',
  connections: 'Connections',
};

/** How many sources the project's lists read at once. */
export const PROJECT_LIST = 50;

export function sectionOf(value: string | undefined): ProjectSection {
  return value && (PROJECT_SECTIONS as readonly string[]).includes(value) ? (value as ProjectSection) : 'overview';
}

/** The address of a section of a project's page. Overview is the page itself. */
export function projectHref(projectId: string, section: ProjectSection = 'overview', offset = 0): string {
  const query = new URLSearchParams();
  if (section !== 'overview') query.set('section', section);
  if (offset > 0) query.set('offset', String(offset));
  const text = query.toString();
  return `/projects/${projectId}${text ? `?${text}` : ''}`;
}

/** A chat: a conversation brought in, or an Ask POII chat. Every other source is a file. */
export function isChat(source: Pick<SourceView, 'kind'>): boolean {
  return source.kind === 'import' || source.kind === 'chat';
}

/**
 * Where a row of the page opens: an Ask POII chat opens as the chat, where it can be read and continued; every other
 * source, a conversation brought in included, opens in the Reader.
 */
export function sourceRowHref(source: Pick<SourceView, 'id' | 'kind'>): string {
  const id = encodeURIComponent(source.id);
  return source.kind === 'chat' ? `/ask/${id}` : `/sources/${id}/read`;
}

/** The entries of a page of the Timeline by day, in the order they came: `day` is the date part of `at` (UTC, as every date on screen). */
export function timelineDays(items: ProjectTimeline['items']): { day: string; items: ProjectTimeline['items'] }[] {
  const days: { day: string; items: ProjectTimeline['items'] }[] = [];
  for (const item of items) {
    const day = item.at.slice(0, 10);
    const last = days[days.length - 1];
    if (last?.day === day) last.items.push(item);
    else days.push({ day, items: [item] });
  }
  return days;
}

// ----- the Overview's chart, "Five weeks of this project" -----------------------------------------------------------

/** The tallest day's bars, in px; the others in proportion. */
const TALLEST = 72;
/** The shortest bar, in px: one file on a day beside a day of hundreds still shows. */
const SHORTEST = 4;

/** "2 Nov": a day of the chart (UTC), which never reaches back a whole year. */
export function chartDay(day: string): string {
  return formatDay(day).replace(/ \d{4}$/, '');
}

const some = (n: number, one: string) => (n ? [`${n} ${one}${n === 1 ? '' : 's'}`] : []);

/** "2 chats, 1 file and 1 decision": what a day holds, in words. */
export function dayWords(d: Pick<ProjectActivityDay, 'chats' | 'files' | 'decisions'>): string {
  const parts = [...some(d.chats, 'chat'), ...some(d.files, 'file'), ...some(d.decisions, 'decision')];
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] ?? 'nothing';
}

export type ChartDay = ProjectActivityDay & { chatsPx: number; filesPx: number };
export type ActivityChart = {
  days: ChartDay[];
  /** The first day of each week, for the words under the chart. */
  weeks: string[];
  /** The days that hold something, newest first, for the list in words. */
  filled: ProjectActivityDay[];
  /** The day with the most chats, files and decisions; the latest of equals. */
  busiest: ProjectActivityDay;
};

/** What the chart draws, or null when nothing came in and nothing was decided on any of its days. */
export function activityChart(activity: ProjectActivityDay[]): ActivityChart | null {
  const filled = activity.filter(d => d.chats + d.files + d.decisions > 0).reverse();
  if (!filled.length) return null;
  const tallest = Math.max(1, ...activity.map(d => d.chats + d.files));
  const px = (n: number) => (n ? Math.max(SHORTEST, Math.round((n / tallest) * TALLEST)) : 0);
  const size = (d: ProjectActivityDay) => d.chats + d.files + d.decisions;
  return {
    days: activity.map(d => ({ ...d, chatsPx: px(d.chats), filesPx: px(d.files) })),
    weeks: activity.filter((_, i) => i % 7 === 0).map(d => d.day),
    filled,
    busiest: filled.reduce((best, d) => (size(d) > size(best) ? d : best)),
  };
}
