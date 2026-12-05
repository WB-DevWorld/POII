import { searchCutSentence } from '@/lib/format';

/**
 * ADR-0015 §8, search at size: the one plain sentence a list built from `/v1/search` shows when the API looked only at
 * the first `rankLimit` passages holding the words (`truncated: true`; `searchCutAt` in lib/format.ts). The same words
 * and code wherever a person sees such a list: the search page, the reading view's "Find the record" and "Add a link"
 * on a source. `found`: whether the list shows anything. Works without JavaScript.
 */
export function SearchCutNotice({ cutAt, found }: { cutAt: number; found: boolean }) {
  return (
    <p
      className="notice"
      data-testid="search-truncated"
      data-code="truncated"
      title={`More passages hold these words than one search looks at (truncated: true, rankLimit: ${cutAt})`}
    >
      {searchCutSentence(cutAt, found)}
    </p>
  );
}
