import type { Metadata } from 'next';
import Link from 'next/link';
import type { PollsResponse, RecordDetail } from '@poii/contracts';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { apiTry, query } from '@/lib/api';
import { formatDay } from '@/lib/format';
import { codeTitle, labelOf, voteChoiceTerms } from '@/lib/labels';
import { meTry } from '@/lib/me';
import { type SearchParams } from '@/lib/notices';
import { VOTE_PROBLEMS, VOTES_PAGE, votesHref } from '@/lib/votes';
import { castVoteAction, closeVoteAction, openVoteAction } from './actions';

// Votes (owner request 2026-12-23): records waiting for review that were put to the people who can confirm them, open
// or closed, newest first, 20 to a page, each with its tally, every vote and its reason. A person with authority votes,
// changes their vote, or closes it. `?record=<id>` shows the form that puts that record to a vote. A vote never
// confirms or rejects the record: that stays on the record's page. At most three calls in one round: the votes, who is
// signed in, and the record being put to a vote. Off unless the API runs with POII_VOTES_ENABLED=true.

export const metadata: Metadata = { title: 'Votes' };

export default async function VotesPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const state = sp.state === 'closed' ? 'closed' : 'open';
  const offset = Math.max(0, Number(typeof sp.offset === 'string' ? sp.offset : 0) || 0);
  const problem = typeof sp.problem === 'string' ? sp.problem : null;
  const recordId = typeof sp.record === 'string' && /^[0-9a-f-]{36}$/i.test(sp.record) ? sp.record : null;
  const [listResult, meResult, recordResult] = await Promise.all([
    apiTry<PollsResponse>(`/v1/polls${query({ state, limit: VOTES_PAGE, offset })}`),
    meTry(),
    recordId ? apiTry<RecordDetail>(`/v1/records/${recordId}`) : null,
  ]);
  const canVote = meResult.ok ? meResult.data.capabilities.canConfirm : false;
  const off = !listResult.ok && listResult.problem.status === 404;
  const toOpen = recordResult?.ok ? recordResult.data : null;

  return (
    <section>
      <h1>Votes</h1>
      <p className="lede" data-testid="page-purpose">
        Proposals put to the people who can confirm them. Everyone says whether they agree and why; one person still confirms the record.
      </p>
      <PageNotice notice={sp.notice} />
      {problem ? (
        <p className="notice warn" role="alert" data-code={problem}>
          {VOTE_PROBLEMS[problem] ?? `That did not work (${problem}).`}
        </p>
      ) : null}
      {off ? (
        <div className="notice" data-testid="votes-off">
          <p>Votes are switched off on this server. The owner can turn them on in the server's settings.</p>
          <TechnicalDetails rows={[['Setting', <span className="mono">POII_VOTES_ENABLED=true</span>]]} />
        </div>
      ) : (
        <>
          {toOpen && canVote ? (
            <form action={openVoteAction} className="stack" data-testid="open-vote">
              <h2>Put to a vote</h2>
              <p>
                <Link href={`/records/${toOpen.id}`}>{toOpen.title}</Link>
              </p>
              <input type="hidden" name="record" value={toOpen.id} />
              <label>
                Question (optional)
                <input name="question" maxLength={500} placeholder="Should this be confirmed?" />
              </label>
              <label>
                Closes
                <select name="days" defaultValue="7">
                  <option value="3">In 3 days</option>
                  <option value="7">In a week</option>
                  <option value="14">In two weeks</option>
                  <option value="none">When someone closes it</option>
                </select>
              </label>
              <div className="row actions">
                <button type="submit">Put to a vote</button>
              </div>
            </form>
          ) : null}
          <nav aria-label="Open or closed" className="row">
            {state === 'open' ? <strong>Open</strong> : <Link href={votesHref({})}>Open</Link>}
            {state === 'closed' ? <strong>Closed</strong> : <Link href={votesHref({ state: 'closed' })}>Closed</Link>}
          </nav>
          {!listResult.ok ? (
            <ProblemNotice problem={listResult.problem} />
          ) : listResult.data.items.length === 0 ? (
            <p className="hint" data-testid="votes-empty">
              {state === 'open' ? 'No vote is open.' : 'No vote has closed yet.'}
            </p>
          ) : (
            <ul className="plain" data-testid="votes-list">
              {listResult.data.items.map(poll => (
                <li key={poll.id} data-testid="vote-item">
                  <h2 className="h3">
                    <Link href={`/records/${poll.record.id}`}>{poll.record.title}</Link>
                  </h2>
                  {poll.question ? <p>{poll.question}</p> : null}
                  <p className="hint">
                    Put to a vote by {poll.openedByDisplayName} on {formatDay(poll.openedAt)}
                    {poll.open ? (poll.closesAt ? `, closes ${formatDay(poll.closesAt)}` : '') : `, closed ${formatDay(poll.closedAt)}`}
                    {' · '}
                    {(['agree', 'disagree', 'abstain'] as const).map(c => `${poll.tally[c]} ${labelOf(voteChoiceTerms, c).toLowerCase()}`).join(', ')}
                  </p>
                  {poll.votes.length ? (
                    <ul className="plain">
                      {poll.votes.map(v => (
                        <li key={v.actorId}>
                          {v.displayName}:{' '}
                          <span data-code={v.choice} title={codeTitle(voteChoiceTerms, v.choice)}>
                            {labelOf(voteChoiceTerms, v.choice)}
                          </span>
                          {v.reason ? <> · {v.reason}</> : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {poll.open && canVote ? (
                    <>
                      <form action={castVoteAction} className="stack">
                        <input type="hidden" name="poll" value={poll.id} />
                        <input type="hidden" name="offset" value={offset} />
                        <label>
                          Reason (optional)
                          <input name="reason" maxLength={2000} />
                        </label>
                        <div className="row actions">
                          {(['agree', 'disagree', 'abstain'] as const).map(c => (
                            <button key={c} type="submit" name="do" value={c} aria-pressed={poll.myChoice === c}>
                              {labelOf(voteChoiceTerms, c)}
                            </button>
                          ))}
                        </div>
                      </form>
                      <form action={closeVoteAction}>
                        <input type="hidden" name="poll" value={poll.id} />
                        <input type="hidden" name="offset" value={offset} />
                        <button type="submit" className="secondary">
                          Close the vote
                        </button>
                      </form>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {listResult.ok ? (
            <nav aria-label="Pages" className="row">
              {offset > 0 ? <Link href={votesHref({ state, offset: Math.max(0, offset - VOTES_PAGE) })}>Earlier page</Link> : null}
              {offset + listResult.data.items.length < listResult.data.total ? (
                <Link href={votesHref({ state, offset: offset + VOTES_PAGE })}>Next page</Link>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </section>
  );
}
