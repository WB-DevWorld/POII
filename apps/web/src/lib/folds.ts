// The routes that fold into others (ADR-0023 §5). An old link keeps working: it is redirected to its new place, and
// the query it carried goes along (the part after `#` stays with the browser, which keeps it across a redirect).
// Plain functions, so the pages and the unit tests use the same ones.
import type { SearchParams } from './notices';

type Params = Awaited<SearchParams>;

/**
 * The new address: `path` with the parameters the fold sets, then every parameter of the old address that the fold
 * does not set itself, in their order. Only the old address's own query is carried; nothing else is added.
 */
export function foldHref(path: string, fixed: Record<string, string>, old: Params = {}): string {
  const query = new URLSearchParams(fixed);
  for (const [key, value] of Object.entries(old)) {
    if (key in fixed || value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) query.append(key, v);
  }
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

/** `/decisions` became the Records list filtered to the decisions that count now (`kind=decision&current=true`). */
export function decisionsFold(old: Params = {}): string {
  return foldHref('/records', { kind: 'decision', current: 'true' }, old);
}

/** The Reader at a source: `/sources/<id>/read`. */
export const readerHref = (sourceId: string): string => `/sources/${encodeURIComponent(sourceId)}/read`;

/** The folds of the Reader's Details an address can open by name (`?fold=`), so no browser depends on the `#` part for it. */
export const DETAILS_FOLDS = ['labels', 'links', 'recognition', 'write'] as const;
export type DetailsFold = (typeof DETAILS_FOLDS)[number];

/** The anchor each fold is known by, as on the old details page. */
const FOLD_ANCHORS: Record<DetailsFold, string> = { labels: 'labels', links: 'links', recognition: 'recognition', write: 'candidate' };

/**
 * The Reader with its Details open at one fold (`?panel=details&fold=labels#labels`), and what else the address carries.
 * `anchor` is a place inside the fold when it is not the fold itself (`suggested`, `add-link`).
 */
export function readerFoldHref(sourceId: string, fold: DetailsFold, query: Record<string, string | undefined> = {}, anchor: string = FOLD_ANCHORS[fold]): string {
  const search = new URLSearchParams({ panel: 'details', fold });
  for (const [key, value] of Object.entries(query)) if (value) search.set(key, value);
  return `${readerHref(sourceId)}?${search.toString()}#${anchor}`;
}

/** `?fold=`: a known fold, or null. */
export function detailsFoldParam(value: string | string[] | undefined): DetailsFold | null {
  const v = Array.isArray(value) ? value[0] : value;
  return (DETAILS_FOLDS as readonly string[]).includes(v ?? '') ? (v as DetailsFold) : null;
}

/**
 * `/sources/<id>`, the details page, became the Reader (`/sources/<id>/read`) with its Details open: what the page was
 * for. An address that names a passage (`start` and `end`) opens the Reader at the passage instead, and one that adds
 * a passage to a record (`addTo`) opens "This passage", unless a link is being made (`linkq`, `linkTo`, `linked`),
 * which is in Details. The query goes along (the version, the notice), and the browser keeps the part after `#`.
 */
export function sourceFold(sourceId: string, old: Params = {}): string {
  const linking = ['linkq', 'linkTo', 'linked'].some(key => old[key] !== undefined);
  const elsewhere = !linking && (old.addTo !== undefined || (old.start !== undefined && old.end !== undefined));
  return foldHref(readerHref(sourceId), elsewhere || old.panel !== undefined ? {} : { panel: 'details' }, old);
}

/**
 * `/sources`, the flat list, became All files and folders (`/files`), which shows archived sources apart as the list did:
 * its default, active sources, is `archived=active` there (the Files default too, since the owner's decision 28);
 * `archived=true` is `archived`; `all` is `all`, both. The picking mode (`addTo`) and a notice go along. Paging does
 * not: the two lists are ordered alike but count folders too, so an old page number would land somewhere else; the
 * list starts at its first page.
 */
export function sourcesFold(old: Params = {}): string {
  const one = (key: string) => {
    const v = old[key];
    return Array.isArray(v) ? v[0] : v;
  };
  const archived = one('archived');
  const fixed: Record<string, string> = {};
  if (archived === 'true') fixed.archived = 'archived';
  else if (archived === 'all') fixed.archived = 'all';
  else fixed.archived = 'active';
  const rest: Params = { ...old };
  delete rest.archived;
  delete rest.offset;
  return foldHref('/files', fixed, rest);
}
