import type { Replacement } from '@/lib/picture';

/**
 * The sketch's sentence for a replacement: “X” was replaced by “Y”, both leading to their stories. `plain`: the same
 * sentence without links, where the row leads on by its own link (Home's "Since your last visit").
 */
export function ReplacedBy({ replacement: r, plain = false }: { replacement: Replacement; plain?: boolean }) {
  const title = (id: string, words: string) => (plain ? words : <a href={`/records/${id}`}>{words}</a>);
  return (
    <span data-testid="replaced-by">
      “{title(r.earlier.id, r.earlier.title)}”
      {r.more ? ` and ${r.more === 1 ? 'one earlier decision' : `${r.more} earlier decisions`}` : ''}
      {r.more ? ' were' : ' was'} replaced by “{title(r.later.record.id, r.later.record.title)}”
    </span>
  );
}
