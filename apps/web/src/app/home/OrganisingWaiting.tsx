import type { SuggestionsResponse } from '@poii/contracts';
import { apiTry, type Result } from '@/lib/api';
import { organisingWaitingWords } from '@/lib/home-organising';
import { suggestionsApiPath } from '@/lib/suggestions';
import s from './OrganisingWaiting.module.css';

// Home's line for the organising suggestions that wait (ADR-0021 §10, ADR-0014 §2): their own fact, apart from
// "Waiting for review", which counts records. Dashed, as every suggestion is, and said in words, never by the dash or a
// colour alone; it leads to All suggestions, whose count it is (GET /v1/suggestions, `total`). Nothing when none wait,
// or when the count could not be read: never a guess. A server component: a plain link, no script.
//
// HomeScreen starts the read with its own and hands it in, so the page waits for no extra round trip.

/** The count All suggestions shows: every suggestion waiting for a person (one item read; `total` counts them all). */
export const readOrganisingWaiting = (): Promise<Result<SuggestionsResponse>> => apiTry<SuggestionsResponse>(suggestionsApiPath({ limit: 1 }));

export async function OrganisingWaiting({ waiting }: { waiting: Promise<Result<SuggestionsResponse>> }) {
  const result = await waiting;
  const n = result.ok ? result.data.total : 0;
  if (!n) return null;
  return (
    <div className={s.organising} data-testid="home-organising" data-count={n}>
      <p>
        <strong>{organisingWaitingWords(n)}</strong>{' '}
        <span className={s.hint}>Suggested by AI when someone asked, or by an agent. Nothing is labelled or filed until a person confirms it.</span>
      </p>
      <a className="button secondary" href="/suggestions" data-testid="home-organising-link">
        See all suggestions
      </a>
    </div>
  );
}
