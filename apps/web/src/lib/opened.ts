import type { OpenedItem, OpenedPosition } from '@poii/contracts';

// The item a page shows, for the person's own list of what they opened last (ADR-0023 §9 item 2: Home's "Where you
// stopped" and the menu's Recent). Read from the page's path and query as the proxy passes them on (PATH_HEADER), so
// the visit call that every page with the menu already makes (lib/visit.ts) can name it: no page needs code of its own.

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** As the contract allows (OpenedPosition): a source's text is at most this long, and a reading has at most so many pages. */
const MAX_CHAR = 20_000_000;
const MAX_PAGE = 100_000;

function whole(value: string | null, min: number, max: number): number | undefined {
  if (value === null || !/^\d{1,9}$/.test(value)) return undefined;
  const n = Number(value);
  return n >= min && n <= max ? n : undefined;
}

/** A passage by characters, `start` before `end`; a lone or reversed one is no passage. */
function passage(start: number | undefined, end: number | undefined): Pick<OpenedPosition, 'startChar' | 'endChar'> {
  return start !== undefined && end !== undefined && end > start ? { startChar: start, endChar: end } : {};
}

/**
 * Where in a source the page is: on the source page a passage `?start=&end=`; in the Reader a picked passage
 * `?select=<start>-<end>`, a passage `?start=&end=`, a page `?page=` (the first page is the top, so it is left out) and
 * the open mark `?mark=`. Nothing when the page shows an earlier version (`?revision=`), whose places are not those of
 * the text the list leads back to.
 */
function positionOf(query: URLSearchParams, reader: boolean): OpenedPosition | undefined {
  if (query.has('revision')) return undefined;
  const span = passage(whole(query.get('start'), 0, MAX_CHAR), whole(query.get('end'), 1, MAX_CHAR));
  const out: OpenedPosition = { ...span };
  if (reader) {
    const picked = /^(\d{1,9})-(\d{1,9})$/.exec(query.get('select') ?? '');
    if (picked && out.startChar === undefined) Object.assign(out, passage(whole(picked[1]!, 0, MAX_CHAR), whole(picked[2]!, 1, MAX_CHAR)));
    const page = whole(query.get('page'), 2, MAX_PAGE);
    if (page !== undefined) out.page = page;
    const mark = query.get('mark');
    if (mark && ID.test(mark)) out.markId = mark.toLowerCase();
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The item the page at `path` (with its query) shows: a source on its page or in the Reader, a record, or an Ask POII
 * chat. Null for every other page, and for anything that is not plainly one of those (a malformed id, a deeper page
 * such as a record's "Write a replacement" or a chat turn's "What was sent").
 */
export function openedItemOf(path: string | null | undefined): OpenedItem | null {
  if (!path || !path.startsWith('/') || path.startsWith('//')) return null;
  let url: URL;
  try {
    url = new URL(path, 'http://poii.invalid');
  } catch {
    return null;
  }
  const parts = url.pathname.split('/').filter(Boolean);
  const [area, id, rest, ...more] = parts;
  if (!id || !ID.test(id) || more.length) return null;
  const lower = id.toLowerCase();
  if (area === 'sources' && (rest === undefined || rest === 'read')) {
    const position = positionOf(url.searchParams, rest === 'read');
    return position ? { kind: 'source', id: lower, position } : { kind: 'source', id: lower };
  }
  if (rest !== undefined) return null;
  if (area === 'records') return { kind: 'record', id: lower };
  if (area === 'ask') return { kind: 'chat', id: lower };
  return null;
}
