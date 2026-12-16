// Where an item a person opened leads back to (ADR-0023 §9 item 2): Home's "Where you stopped" and the menu's Recent
// list what `GET /v1/me/recent` answers, and each line leads where the person was. Only types come from
// @poii/contracts. Unit-tested in test/recent.test.ts.
import type { RecentItem } from '@poii/contracts';

/**
 * The page an item the person opened is read on again: a source in the Reader, at the mark it had open (`?mark=`),
 * else at the passage (`?start=&end=`, with the page it was on), else at its page (`?page=`); a record on its page; a
 * chat in Ask POII. A point with no end (`startChar` alone) is not a passage, so the source opens at its page or top.
 */
export function recentHref(item: Pick<RecentItem, 'kind' | 'id' | 'position'>): string {
  const id = encodeURIComponent(item.id);
  if (item.kind === 'record') return `/records/${id}`;
  if (item.kind === 'chat') return `/ask/${id}`;
  const at = item.position ?? {};
  const query = new URLSearchParams();
  let hash = '';
  if (at.markId) {
    query.set('mark', at.markId);
    hash = `#mark-${at.markId}`;
  } else {
    if (at.startChar !== undefined && at.endChar !== undefined && at.endChar > at.startChar) {
      query.set('start', String(at.startChar));
      query.set('end', String(at.endChar));
      hash = '#span';
    }
    if (at.page !== undefined && at.page > 1) query.set('page', String(at.page));
  }
  const text = query.toString();
  return `/sources/${id}/read${text ? `?${text}` : ''}${hash}`;
}
