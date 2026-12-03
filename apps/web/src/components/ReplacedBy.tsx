import type { Replacement } from '@/lib/picture';

/** The sketch's sentence for a replacement: “X” was replaced by “Y”, both leading to their stories. */
export function ReplacedBy({ replacement: r }: { replacement: Replacement }) {
  return (
    <span data-testid="replaced-by">
      “<a href={`/records/${r.earlier.id}`}>{r.earlier.title}</a>”
      {r.more ? ` and ${r.more === 1 ? 'one earlier decision' : `${r.more} earlier decisions`}` : ''}
      {r.more ? ' were' : ' was'} replaced by “<a href={`/records/${r.later.record.id}`}>{r.later.record.title}</a>”
    </span>
  );
}
