// A project's Connections section (ADR-0023 §4, the owner's decision of 2026-12-15: two parts). "Where it comes from":
// the ways its chats and files reached POII (an export, the import library, a connected assistant, the Claude Code
// hook), each with what that way saves. Then the typed links between its items (ADR-0015 §6, level 7).
//
// Both parts are read from what the API already offers: the project's sources (their origin and who created them),
// the import batches (the names of export projects), the actors (which assistant came through the connector), and
// each source's links. There is no read of a project's origins or links as such, so the page reads the newest sources
// and says so when it did not read them all. Pure: no API calls, so it runs on the server and in unit tests alike.
import type { ActorView, ImportBatchView, LinkView, SourceView } from '@poii/contracts';

/** How many of the project's sources the origins are read from (the most `/v1/browse` gives at once). */
export const ORIGINS_READ = 200;
/** How many of the newest sources have their links read, one call each. */
export const LINKS_READ = 50;

/** The ways in, in the order the section lists them (the owner's prototype: export, connector, hook). */
export const ORIGIN_WAYS = ['export', 'library', 'connector', 'hook'] as const;
export type OriginWay = (typeof ORIGIN_WAYS)[number];

/** What each way saves, after when it happened: "Export of 6 Dec. A snapshot, not live". */
export const ORIGIN_WAY_WORDS: Record<OriginWay, string> = {
  export: 'A snapshot, not live',
  library: 'Copies of the files, not live',
  connector: 'Saves what the assistant is asked to save',
  hook: 'Your prompts and the final answers, word for word',
};

export type Origin = {
  way: OriginWay;
  /** Tells origins apart (and keys their rows). */
  key: string;
  /** "ChatGPT project “POII”", "Claude Code", the assistant's name. */
  title: string;
  /** The line under the title: what the way saves, when, and how much of the project came that way. */
  meta: string;
  /** How many of the sources read came this way. */
  count: number;
};

const PROVIDERS: Record<string, string> = { chatgpt: 'ChatGPT', claude: 'Claude' };
const EXPORTED_FROM: Record<string, string> = { 'chatgpt-export': 'chatgpt', 'claude-export': 'claude' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "6 Dec", as the prototype writes it; the year only when it is not the year of `now`. */
export function shortDay(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const day = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
  return date.getUTCFullYear() === now.getUTCFullYear() ? day : `${day} ${date.getUTCFullYear()}`;
}

/** The assistant a connector actor speaks for: the client's name, else its display name without ", through the connector". */
function connectorName(actor: ActorView): string {
  return str(actor.details.clientName) ?? actor.displayName.replace(/, through the connector$/, '');
}

type Group = { way: OriginWay; key: string; title: string; sources: SourceView[]; date: string | null; exportedAt: string | null; extra: string | null };

const newest = (sources: SourceView[]) => sources.reduce<string | null>((at, s) => (!at || s.createdAt > at ? s.createdAt : at), null);

/**
 * Where a project's sources came from, one row per way in: each export project (named from the import batches when
 * one of them names it), each import library batch of documents, each assistant through the connector, each folder
 * the Claude Code hook saved from. Sources pasted, uploaded or asked here are not a way in; `others` counts them.
 * `batches` and `actors` may be null when they could not be read (a viewer may not list import batches): the rows
 * are then less named, never missing.
 */
export function projectOrigins(
  projectId: string,
  sources: SourceView[],
  batches: ImportBatchView[] | null,
  actors: ActorView[] | null,
  now: Date = new Date(),
): { origins: Origin[]; others: number } {
  const groups = new Map<string, Group>();
  const connectors = new Map((actors ?? []).filter(a => a.details.via === 'connector').map(a => [a.id, a]));
  const exportNames = new Map<string, string>();
  const batchDays = new Map<string, string>();
  for (const batch of batches ?? []) {
    batchDays.set(batch.id, batch.createdAt);
    for (const p of batch.projects) if (p.name && !exportNames.has(`${p.provider}:${p.id}`)) exportNames.set(`${p.provider}:${p.id}`, p.name);
  }
  const exportTitle = (provider: string, exportProjectId: string | null) => {
    const app = PROVIDERS[provider] ?? 'Chat';
    if (!exportProjectId) return `${app} export`;
    const name = exportNames.get(`${provider}:${exportProjectId}`);
    return name ? `${app} project “${name}”` : `A ${app} project`;
  };
  const add = (group: Omit<Group, 'sources'>, source: SourceView | null) => {
    const found = groups.get(group.key) ?? { ...group, sources: [] };
    if (source) found.sources.push(source);
    if (!found.exportedAt && group.exportedAt) found.exportedAt = group.exportedAt;
    groups.set(group.key, found);
  };
  let others = 0;
  for (const source of sources) {
    const origin = (source.origin ?? {}) as Record<string, unknown>;
    const importedFrom = str(origin.importedFrom);
    const provider = (importedFrom && EXPORTED_FROM[importedFrom]) ?? (source.kind === 'import' ? str(origin.provider) : null);
    const connector = connectors.get(source.createdByActorId);
    if (provider) {
      const exportProjectId = str(origin.exportProjectId);
      const key = `export:${provider}:${exportProjectId ?? ''}`;
      add({ way: 'export', key, title: exportTitle(provider, exportProjectId), date: null, exportedAt: str(origin.exportedAt), extra: null }, source);
    } else if (importedFrom === 'claude-code-hook') {
      const folder = str(origin.cwd);
      add({ way: 'hook', key: `hook:${folder ?? ''}`, title: 'Claude Code', date: null, exportedAt: null, extra: folder ? `folder “${folder}”` : null }, source);
    } else if (str(origin.importBatchId)) {
      const batchId = str(origin.importBatchId)!;
      add({ way: 'library', key: `library:${batchId}`, title: 'Documents from the import library', date: batchDays.get(batchId) ?? null, exportedAt: null, extra: null }, source);
    } else if (connector) {
      const extra = connector.revokedAt ? 'no longer connected' : null;
      add({ way: 'connector', key: `connector:${connector.id}`, title: connectorName(connector), date: null, exportedAt: null, extra }, source);
    } else {
      others++;
    }
  }
  // An export project that stands for this project (ADR-0015 §5) is a way in even before anything of it was brought in.
  for (const batch of batches ?? []) {
    for (const p of batch.projects) {
      if (p.poiiProject?.id !== projectId) continue;
      const key = `export:${p.provider}:${p.id}`;
      if (!groups.has(key)) add({ way: 'export', key, title: exportTitle(p.provider, p.id), date: batch.createdAt, exportedAt: null, extra: null }, null);
    }
  }

  const origins = [...groups.values()].map((g): Origin => {
    const last = newest(g.sources) ?? g.date;
    const count = g.sources.length;
    const words = ORIGIN_WAY_WORDS[g.way];
    let meta: string;
    switch (g.way) {
      case 'export':
        meta = `${g.exportedAt ? `Export of ${shortDay(g.exportedAt, now)}` : `Export brought in ${shortDay(last, now)}`}. ${words} · ${
          count ? plural(count, 'conversation', 'conversations') : 'none brought in yet'
        }`;
        break;
      case 'library':
        meta = `Import library, brought in ${shortDay(g.date ?? last, now)}. ${words} · ${plural(count, 'document', 'documents')}`;
        break;
      case 'connector':
        meta = `Connector. ${words} · ${count} saved, the last on ${shortDay(last, now)}`;
        break;
      case 'hook':
        meta = `Hook. ${words} · ${plural(count, 'session', 'sessions')}, the last on ${shortDay(last, now)}`;
        break;
    }
    return { way: g.way, key: g.key, title: g.title, meta: g.extra ? `${meta}, ${g.extra}` : meta, count };
  });
  origins.sort((a, b) => ORIGIN_WAYS.indexOf(a.way) - ORIGIN_WAYS.indexOf(b.way) || b.count - a.count || a.title.localeCompare(b.title));
  return { origins, others };
}

export type ProjectLink = {
  link: LinkView;
  /** When it was made, or decided if a person decided it. */
  at: string;
  /** Whether each end is filed in this project; null when the page did not read all of its sources, so cannot say. */
  fromHere: boolean | null;
  toHere: boolean | null;
};

/**
 * The typed links of a project's items, from the links read source by source: each once (a link between two of its
 * sources is read twice), rejected ones left out, confirmed first, then the suggestions waiting, newest first in each.
 * `here`: the ids of every source filed in the project, or null when the page read only some of them.
 */
export function projectLinks(lists: LinkView[][], here: Set<string> | null): { confirmed: ProjectLink[]; suggested: ProjectLink[] } {
  const seen = new Map<string, LinkView>();
  for (const list of lists) for (const link of list) if (link.state !== 'rejected' && !seen.has(link.id)) seen.set(link.id, link);
  const rows = [...seen.values()]
    .map((link): ProjectLink => ({
      link,
      at: link.decidedAt ?? link.createdAt,
      fromHere: here ? here.has(link.fromSource.id) : null,
      toHere: here ? here.has(link.toSource.id) : null,
    }))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.link.id.localeCompare(b.link.id)));
  return { confirmed: rows.filter(r => r.link.state === 'confirmed'), suggested: rows.filter(r => r.link.state === 'suggested') };
}
