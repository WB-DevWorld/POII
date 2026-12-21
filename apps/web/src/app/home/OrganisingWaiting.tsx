import { organisingWaitingWords } from '@/lib/home-organising';
import s from './OrganisingWaiting.module.css';

// Home's line for the organising suggestions that wait (ADR-0021 §10, ADR-0014 §2): their own fact, apart from
// "Waiting for review", which counts records. Dashed, as every suggestion is, and said in words, never by the dash or a
// colour alone; it leads to All suggestions, whose count it is (GET /v1/suggestions, `total`). Nothing when none wait,
// or when the count could not be read: never a guess. A server component: a plain link, no script.
//
// HomeScreen hands in the count from its one read (GET /v1/home `suggestionsWaiting`, the total of GET /v1/suggestions);
// 0 when it could not be read.

export function OrganisingWaiting({ waiting }: { waiting: number }) {
  const n = waiting;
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
