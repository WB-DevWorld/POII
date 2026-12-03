// What a share link's item is called, for the owner's list of links (ShareLinkView targetTitle, targetMadeAt and
// targetGone): a source's or record's title, a project's name, or when a context pack was made. Read when the links are
// listed, so a renamed item shows its new name, and a deleted one shows as gone (deletion is final in POII).
import type { ShareLinkView } from '@poii/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { iso } from '../../common/util.js';
import { exportRun, project, record, source, type ShareLinkRow } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import type { LoadedTarget } from './shared-item.js';

export type ShareTargetName = Pick<ShareLinkView, 'targetTitle' | 'targetMadeAt' | 'targetGone'>;

const named = (targetTitle: string | null, targetMadeAt: string | null = null): ShareTargetName => ({ targetTitle, targetMadeAt, targetGone: false });
const GONE: ShareTargetName = { targetTitle: null, targetMadeAt: null, targetGone: true };

/** The name of a target just loaded (a link being made). */
export function loadedTargetName(loaded: LoadedTarget): ShareTargetName {
  switch (loaded.kind) {
    case 'conversation':
      return named(loaded.source.title);
    case 'story':
      return named(loaded.record.title);
    case 'picture':
      return named(loaded.projectName);
    case 'context_pack':
      return named(null, iso(loaded.run.createdAt));
  }
}

/**
 * The names of many links' items, by link id: at most four queries, one per kind of item, each limited to the
 * workspace. An item missing from its table is gone. A pack whose stored file is missing shows as gone only when the
 * link is opened, which reads the file.
 */
export async function targetNames(exec: Exec, workspaceId: string, links: readonly ShareLinkRow[]): Promise<Map<string, ShareTargetName>> {
  const ids = (pick: (link: ShareLinkRow) => string | null) => [...new Set(links.map(pick).filter((id): id is string => id !== null))];
  const of = (kind: ShareLinkRow['kind']) => ids(link => (link.kind === kind ? link.targetId : null));
  const lookup = async <T>(wanted: string[], query: (wanted: string[]) => Promise<Array<{ id: string; value: T }>>) =>
    new Map(wanted.length ? (await query(wanted)).map(row => [row.id, row.value] as const) : []);

  const [sources, records, projects, runs] = await Promise.all([
    lookup(of('conversation'), wanted => exec.select({ id: source.id, value: source.title }).from(source)
      .where(and(eq(source.workspaceId, workspaceId), inArray(source.id, wanted)))),
    lookup(of('story'), wanted => exec.select({ id: record.id, value: record.title }).from(record)
      .where(and(eq(record.workspaceId, workspaceId), inArray(record.id, wanted)))),
    lookup(ids(link => (link.kind === 'picture' ? link.projectId : null)), wanted => exec.select({ id: project.id, value: project.name }).from(project)
      .where(and(eq(project.workspaceId, workspaceId), inArray(project.id, wanted)))),
    lookup(of('context_pack'), wanted => exec.select({ id: exportRun.id, value: exportRun.createdAt }).from(exportRun)
      .where(and(eq(exportRun.workspaceId, workspaceId), inArray(exportRun.id, wanted)))),
  ]);

  const nameOf = (link: ShareLinkRow): ShareTargetName => {
    const found = <T>(map: Map<string, T>, id: string | null): T | undefined => (id === null ? undefined : map.get(id));
    switch (link.kind) {
      case 'conversation': {
        const title = found(sources, link.targetId);
        return title === undefined ? GONE : named(title);
      }
      case 'story': {
        const title = found(records, link.targetId);
        return title === undefined ? GONE : named(title);
      }
      case 'picture': {
        if (link.projectId === null) return named(null);
        const name = found(projects, link.projectId);
        return name === undefined ? GONE : named(name);
      }
      case 'context_pack': {
        const made = found(runs, link.targetId);
        return made === undefined ? GONE : named(null, iso(made));
      }
    }
  };
  return new Map(links.map(link => [link.id, nameOf(link)]));
}
