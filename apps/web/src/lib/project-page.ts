// A project's page (ADR-0023 §4): Overview, Chats, Files and folders, Records, Timeline, Connections. Timeline is
// part of the launch (the owner's decision of 2026-12-25, in place of "after launch" of 2026-12-15). Plain functions,
// shared by the page and its unit tests. The page keeps its state in the address: the section (`?section=`) and, in
// Files and folders and in Timeline, the page of the list (`?offset=`). Only known words and numbers are read.
import type { ProjectTimeline, SourceView } from '@poii/contracts';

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
