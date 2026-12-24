import type { Metadata } from 'next';
import Link from 'next/link';
import type { DueReviewsResponse } from '@poii/contracts';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { apiTry, query } from '@/lib/api';
import { formatDay } from '@/lib/format';
import { codeTitle, labelOf, recordKindTerms, reviewDueReasonTerms, reviewOutcomeTerms } from '@/lib/labels';
import { meTry } from '@/lib/me';
import { type SearchParams } from '@/lib/notices';
import { NEXT_CHECK_CHOICES, REVIEW_PROBLEMS, REVIEWS_PAGE, reviewsHref } from '@/lib/reviews';
import { reviewAction } from './actions';

// Due for a check (owner request 2026-12-23): records that count now and that nobody has checked for a while, or
// whose check date has come, the longest overdue first, 50 to a page. A person with authority says how each held up
// and when to look again; the record itself never changes. Two calls in one round: the list and who is signed in.
// Off unless the API runs with POII_REVIEWS_ENABLED=true: the list then answers 404 and the page says so.

export const metadata: Metadata = { title: 'Due for a check' };

export default async function ReviewsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const offset = Math.max(0, Number(typeof sp.offset === 'string' ? sp.offset : 0) || 0);
  const problem = typeof sp.problem === 'string' ? sp.problem : null;
  const [listResult, meResult] = await Promise.all([
    apiTry<DueReviewsResponse>(`/v1/reviews/due${query({ limit: REVIEWS_PAGE, offset })}`),
    meTry(),
  ]);
  const canConfirm = meResult.ok ? meResult.data.capabilities.canConfirm : false;
  const off = !listResult.ok && listResult.problem.status === 404;

  return (
    <section>
      <h1>Due for a check</h1>
      <p className="lede" data-testid="page-purpose">
        Decisions and other records that count now but nobody has looked at for a while. Say whether each still holds, so the record
        stays true.
      </p>
      <PageNotice notice={sp.notice} />
      {problem ? (
        <p className="notice warn" role="alert" data-code={problem}>
          {REVIEW_PROBLEMS[problem] ?? `The check was not saved (${problem}).`}
        </p>
      ) : null}
      {off ? (
        <div className="notice" data-testid="reviews-off">
          <p>Checking records again is switched off on this server. The owner can turn it on in the server's settings.</p>
          <TechnicalDetails rows={[['Setting', <span className="mono">POII_REVIEWS_ENABLED=true</span>]]} />
        </div>
      ) : !listResult.ok ? (
        <ProblemNotice problem={listResult.problem} />
      ) : listResult.data.items.length === 0 ? (
        <p className="hint" data-testid="reviews-empty">
          Nothing is due. A record falls due {listResult.data.staleDays} days after it was confirmed or last checked, or on the date set
          for its next check.
        </p>
      ) : (
        <>
          <p className="hint">
            {listResult.data.total} due. Showing {offset + 1} to {offset + listResult.data.items.length}.
          </p>
          <ul className="plain" data-testid="reviews-list">
            {listResult.data.items.map(item => (
              <li key={item.record.id} data-testid="review-item">
                <h2 className="h3">
                  <Link href={`/records/${item.record.id}`}>{item.record.title}</Link>
                </h2>
                <p className="hint">
                  <span data-code={item.record.kind} title={codeTitle(recordKindTerms, item.record.kind)}>
                    {labelOf(recordKindTerms, item.record.kind)}
                  </span>
                  {' · '}
                  <span data-code={item.reason} title={codeTitle(reviewDueReasonTerms, item.reason)}>
                    {labelOf(reviewDueReasonTerms, item.reason)}
                  </span>
                  {' · '}confirmed {formatDay(item.confirmedAt)}
                  {item.lastReviewedAt ? <> · last checked {formatDay(item.lastReviewedAt)}</> : null}
                  {item.lastOutcome ? (
                    <>
                      {' · '}
                      <span data-code={item.lastOutcome} title={codeTitle(reviewOutcomeTerms, item.lastOutcome)}>
                        {labelOf(reviewOutcomeTerms, item.lastOutcome)}
                      </span>
                    </>
                  ) : null}
                </p>
                {canConfirm ? (
                  <form action={reviewAction} className="stack">
                    <input type="hidden" name="record" value={item.record.id} />
                    <input type="hidden" name="offset" value={offset} />
                    <label>
                      Note (optional)
                      <input name="note" maxLength={2000} />
                    </label>
                    <label>
                      Checked against: a link (optional)
                      <input name="link" type="url" maxLength={2000} placeholder="https://" />
                    </label>
                    <label>
                      What you saw: which version and where (optional)
                      <input name="seen" maxLength={500} placeholder="Production, build 2eb1984" />
                    </label>
                    <label>
                      Check again
                      <select name="next" defaultValue="6">
                        {NEXT_CHECK_CHOICES.map(c => (
                          <option key={c.value} value={c.value}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="row actions">
                      <button type="submit" name="do" value="still_holds">
                        {reviewOutcomeTerms.still_holds.label}
                      </button>
                      <button type="submit" name="do" value="partly_holds">
                        {reviewOutcomeTerms.partly_holds.label}
                      </button>
                      <button type="submit" name="do" value="did_not_hold">
                        {reviewOutcomeTerms.did_not_hold.label}
                      </button>
                      <button type="submit" name="do" value="could_not_tell" className="secondary">
                        {reviewOutcomeTerms.could_not_tell.label}
                      </button>
                      <button type="submit" name="do" value="later" className="secondary">
                        Only set the date
                      </button>
                    </div>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
          <nav aria-label="Pages" className="row">
            {offset > 0 ? <Link href={reviewsHref({ offset: Math.max(0, offset - REVIEWS_PAGE) })}>Earlier page</Link> : null}
            {offset + listResult.data.items.length < listResult.data.total ? (
              <Link href={reviewsHref({ offset: offset + REVIEWS_PAGE })}>Next page</Link>
            ) : null}
          </nav>
        </>
      )}
    </section>
  );
}
