import type { Metadata } from 'next';
import type { ChangeView, CurrentDecision, ProjectView, RecordSummary } from '@poii/contracts';
import { ChangeRow } from '@/components/ChangeRow';
import { ProblemNotice } from '@/components/ProblemNotice';
import { RecordRow } from '@/components/RecordRow';
import { apiTry } from '@/lib/api';
import { formatDay, formatTime, weekdayDay } from '@/lib/format';
import { codeTitle, labelOf, questionStateTerms, stalenessTerms } from '@/lib/labels';
import { waitingCount } from '@/lib/menu';
import { first, type SearchParams } from '@/lib/notices';
import { dayOf, endOfDay, groupDecisions, onParam, pastDayOffered, replacedByIndex, replacementIn } from '@/lib/picture';
import { currentMe } from '@/lib/me';
import { rowQuote } from '@/lib/rows';
import { sharingHref } from '@/lib/share-links';
import { recordVisit } from '@/lib/visit';
import s from './picture.module.css';

// The current picture (ADR-0015 §3): a readable brief of what is decided now, what is still open, what waits for
// review, and what changed since a date. Every item leads back to where it was said or to its story. As in the
// reading-first sketches, what is decided takes the wide column; the rest sits beside it when there is room.
//
// The sketch's view: one area (a project, `?area=`) or all of them, and today or as it was on a past day (`?on=`,
// rebuilt from the record history by the API). Decisions are grouped by where the sources they quote are filed.
//
// Rows by the rules of ADR-0023 §6 (components/RecordRow.tsx, components/ChangeRow.tsx): a decision is its sentence,
// the quote it came from and the way back to where it was said; a change is what changed, in words. A decision's
// project is the heading of its group, so the row does not repeat it. Open questions, suggestions and changes come
// from the API as `RecordSummary`, which carries no quote and no project, so those rows show neither.

export const metadata: Metadata = { title: 'The current picture' };

const LIMIT = 200;
const DAY = 24 * 60 * 60 * 1000;

/**
 * `?since=YYYY-MM-DD`, or `?since=visit` for the moment the last visit ended (Start's "All changes since your last
 * visit", so both count the same changes). When absent or neither: the day shown "as it was on", else a week ago.
 */
function sinceParam(
  value: string | undefined,
  on: string | null,
  previousVisitAt: string | null,
  now = new Date(),
): { date: string; iso: string; visit: boolean } {
  if (value === 'visit' && previousVisitAt) return { date: previousVisitAt.slice(0, 10), iso: previousVisitAt, visit: true };
  const match = /^\d{4}-\d{2}-\d{2}$/.exec(value ?? on ?? '');
  const parsed = match ? new Date(`${match[0]}T00:00:00.000Z`) : null;
  const at = parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 7 * DAY);
  return { date: at.toISOString().slice(0, 10), iso: at.toISOString(), visit: false };
}

/** A query string from the values that are set. */
function query(values: Record<string, string | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value) q.set(key, value);
  const text = q.toString();
  return text ? `?${text}` : '';
}

export default async function PicturePage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const now = new Date();
  // "As it was on": a past day, unless the person chose today.
  const on = first(sp.when) === 'today' ? null : onParam(first(sp.on), now);
  const sinceGiven = first(sp.since);
  const [projects, visit, me] = await Promise.all([apiTry<ProjectView[]>('/v1/projects'), recordVisit(), currentMe()]);
  const since = sinceParam(sinceGiven, on, visit?.previousVisitAt ?? null, now);
  const areas = projects.ok ? projects.data : [];
  const area = areas.find(p => p.id === first(sp.area)) ?? null;
  const view = query({ asOf: on ? endOfDay(on) : null, projectId: area?.id });
  const [decisions, questions, waiting, changes, currentNow, waitingExactly] = await Promise.all([
    apiTry<CurrentDecision[]>(`/v1/decisions/current${view}`),
    apiTry<RecordSummary[]>(`/v1/questions/open${view}`),
    apiTry<RecordSummary[]>(`/v1/records?reviewState=candidate&limit=${LIMIT}`),
    apiTry<ChangeView[]>(`/v1/changes?since=${encodeURIComponent(since.iso)}&limit=100`),
    // The whole picture as it is now, to name replacements (which may be outside the area, or after the day shown).
    on || area ? apiTry<CurrentDecision[]>('/v1/decisions/current') : null,
    // How many wait, exactly (the count the menu shows, lib/menu.ts): the list below reads at most LIMIT of them.
    waitingCount(),
  ]);
  const waitingN = waitingExactly ?? (waiting.ok ? waiting.data.length : null);
  // Not counted exactly (the API did not say): the list's own length, which stops at LIMIT, so "200+".
  const waitingWords = waitingExactly === null && waitingN !== null && waitingN >= LIMIT ? `${LIMIT}+` : String(waitingN ?? '');
  const open = questions.ok ? questions.data : [];
  const groups = decisions.ok ? groupDecisions(decisions.data, area?.id ?? null) : null;
  const current = currentNow ? (currentNow.ok ? currentNow.data : []) : decisions.ok ? decisions.data : [];
  const currentById = new Map(current.map(d => [d.record.id, d]));
  // As it was on a day: which of the decisions then have been replaced since, and by what.
  const replacedSince = on ? replacedByIndex(current) : null;
  const decisionItem = (d: CurrentDecision) => (
    <DecisionItem key={d.record.id} d={d} replacedBy={replacedSince?.get(d.record.id) ?? null} />
  );
  const offered = on ?? pastDayOffered(visit?.previousVisitAt ?? null, now);
  const todayHref = `/picture${query({ area: area?.id, since: sinceGiven })}`;

  return (
    <section className={s.picture}>
      <div className={s.head}>
        <div className={s.headWords}>
          <h1>The current picture</h1>
          <p className={s.lede} data-testid="page-purpose">
            What is decided now, what is still open and what waits for review, each leading back to where it was said.
          </p>
        </div>
        {/* The one main action (ADR-0023 §6): to what waits, with how many; none when nothing waits. */}
        {waitingN ? (
          <a className="button" href="/records?reviewState=candidate" data-testid="main-action">
            {waitingN === 1 ? 'Review the one waiting' : `Review the ${waitingWords} waiting`}
          </a>
        ) : null}
      </div>

      {/* The view (sketch): which area, and today or as it was on a day. A plain form, so it works without scripts: the
          area is a list drawn as a chip, "As of today / As it was on" two radio buttons drawn as a segmented switch. */}
      <form method="get" action="/picture" className={s.view} data-testid="picture-view" aria-label="What the picture shows">
        <span className={s.field}>
          <label htmlFor="area">Area</label>
          <select id="area" name="area" defaultValue={area?.id ?? ''}>
            <option value="">All projects</option>
            {areas.map(p => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </span>
        <fieldset className={s.when}>
          <legend className="visually-hidden">When</legend>
          <span className={s.seg}>
            <label>
              <input type="radio" name="when" value="today" defaultChecked={!on} /> As of today
            </label>
            <label>
              <input type="radio" name="when" value="past" defaultChecked={Boolean(on)} /> As it was on
            </label>
          </span>
          <input type="date" name="on" aria-label="The day" defaultValue={offered} max={dayOf(new Date(now.getTime() - DAY))} />
        </fieldset>
        {sinceGiven ? <input type="hidden" name="since" value={sinceGiven} /> : null}
        <span className={s.go}>
          <button type="submit" className="secondary">Show</button>
          {me?.allowed?.includes('share') ? (
            <a className={`button secondary ${s.quiet}`} href={sharingHref({ kind: 'picture', projectId: area?.id ?? null })} data-testid="share-item">
              Share {area ? 'this area’s' : 'the'} picture by link
            </a>
          ) : null}
        </span>
      </form>
      <p className={s.showing} data-testid="picture-when">
        {area ? (
          <>
            Area: <strong>{area.name}</strong>
            {' · '}
          </>
        ) : null}
        {on ? (
          <>
            As it was on <strong>{weekdayDay(on, now)}</strong> · <a href={todayHref}>Back to today</a>
          </>
        ) : (
          <>As of today, {weekdayDay(now.toISOString(), now)}</>
        )}
      </p>

      <div className={s.columns}>
      <section aria-labelledby="decided" className={`${s.part} ${s.main}`} data-testid="picture-decided">
        <h2 id="decided">
          {on ? `Decided on ${weekdayDay(on, now)}` : 'Decided now'}
          {decisions.ok ? <Count n={decisions.data.length} /> : null}
        </h2>
        <p className={s.intro}>
          {on
            ? 'As it stood at the end of that day (UTC): confirmed decisions that nothing had replaced by then, with their titles and stages as they were.'
            : 'Only confirmed decisions that nothing has replaced. Each one opens its story and the place it was said.'}
          {area ? ` Only those quoting a source filed in ${area.name}.` : ''}
        </p>
        {decisions.ok ? (
          decisions.data.length ? (
            groups ? (
              groups.map(g => (
                <section key={g.key || 'nowhere'} className={s.group} aria-label={g.label} data-testid="picture-group">
                  <h3>
                    {g.label} <span className={s.count}>{g.decisions.length}</span>
                  </h3>
                  <ul className={s.items}>{g.decisions.map(decisionItem)}</ul>
                </section>
              ))
            ) : (
              <ul className={s.items}>{decisions.data.map(decisionItem)}</ul>
            )
          ) : (
            <p className={s.empty}>
              {on
                ? 'Nothing was confirmed as decided by then.'
                : area
                  ? `Nothing filed in ${area.name} is confirmed as decided yet.`
                  : 'Nothing is confirmed as decided yet. '}
              {!on && !area ? (
                <>
                  First <a href="/sources">open a source</a>, select the words of a decision, save them for review and confirm them.
                </>
              ) : null}
            </p>
          )
        ) : (
          <ProblemNotice problem={decisions.problem} title="The current decisions could not be shown." />
        )}
      </section>

      <div className={s.side}>
      <section aria-labelledby="open" className={s.part} data-testid="picture-open">
        <h2 id="open">
          {on ? 'Open then' : 'Still open'}
          {questions.ok ? <Count n={open.length} /> : null}
        </h2>
        {questions.ok ? (
          open.length ? (
            <ul className={s.items}>
              {open.map(q => (
                // Every row here is an open question, so the kind is not repeated. Its tag says where it stands: "Open" on
                // the blue pair once confirmed (ADR-0023 open point 5), "Awaiting review" on the amber one before that.
                <RecordRow
                  key={q.id}
                  record={q}
                  tags={q.reviewState === 'candidate' ? ['review'] : []}
                  moreTags={
                    q.reviewState === 'candidate' ? null : (
                      <span className={`tag ${s.open}`} data-code="open" data-testid="question-state" title={codeTitle(questionStateTerms, 'open')}>
                        {labelOf(questionStateTerms, 'open')}
                      </span>
                    )
                  }
                  testId="picture-question"
                />
              ))}
            </ul>
          ) : (
            <p className={s.empty}>
              {on
                ? 'No questions were open then.'
                : 'No open questions. To keep one, select the words that ask it in a source and save them as an open question.'}
            </p>
          )
        ) : (
          <ProblemNotice problem={questions.problem} title="The open questions could not be shown." />
        )}
      </section>

      <section aria-labelledby="waiting" className={s.part} data-testid="picture-waiting">
        <h2 id="waiting">
          {on ? 'Waiting for review now' : 'Waiting for review'}
          {waiting.ok && waitingN !== null ? <Count n={waitingN} words={waitingWords} /> : null}
        </h2>
        {waiting.ok ? (
          waiting.data.length ? (
            <>
              <p>
                {waitingN === 1 ? 'One suggestion waits' : `${waitingWords} suggestions wait`}{' '}
                for someone with authority to confirm or reject. Until then, they are not part of this picture.
              </p>
              <p>
                {/* Quiet: the page's main action, "Review the N waiting", is in its head. */}
                <a className="button secondary" href="/records?reviewState=candidate">Review them</a>
              </p>
              <ul className={s.items}>
                {waiting.data.slice(0, 10).map(r => (
                  // All of them await review, so the state is not repeated; the kind is the tag.
                  <RecordRow key={r.id} record={r} when={{ words: 'Suggested on', at: r.recordedAt }} tags={['kind']} testId="picture-suggestion" />
                ))}
              </ul>
            </>
          ) : (
            <p className={s.empty}>Nothing waits for review. Suggestions appear here when someone saves a passage of a source for review.</p>
          )
        ) : (
          <ProblemNotice problem={waiting.problem} title="The suggestions could not be shown." />
        )}
      </section>

      <section aria-labelledby="changed" className={s.part} data-testid="picture-changed">
        <h2 id="changed">
          {since.visit
            ? 'What changed since your last visit'
            : on && !sinceGiven
              ? `Changed since ${weekdayDay(on, now)}`
              : `What changed since ${weekdayDay(since.iso, now)}`}
        </h2>
        {since.visit ? (
          <p className={s.intro} data-testid="picture-since-visit">
            Since {formatTime(since.iso)}, when your last visit ended.
          </p>
        ) : null}
        <form method="get" action="/picture" className={s.since}>
          {area ? <input type="hidden" name="area" value={area.id} /> : null}
          {on ? <input type="hidden" name="on" value={on} /> : null}
          <label htmlFor="since">Since</label>
          <input id="since" name="since" type="date" defaultValue={since.date} />
          <button type="submit" className="secondary">Show</button>
        </form>
        {changes.ok ? (
          changes.data.length ? (
            <ol className={s.items}>
              {changes.data.map((c, i) => (
                <ChangeRow key={`${c.record.id}-${c.versionNo}-${i}`} change={c} replacement={replacementIn(c, currentById)} />
              ))}
            </ol>
          ) : (
            <p className={s.empty}>
              Nothing changed since {since.visit ? 'your last visit' : weekdayDay(since.iso, now)}. Choose an earlier day above to look
              further back.
            </p>
          )
        ) : (
          <ProblemNotice problem={changes.problem} title="The changes could not be shown." />
        )}
      </section>
      </div>
      </div>
    </section>
  );
}

/** The number beside a card's heading, as a small pill (the New look's `.count`). */
function Count({ n, words }: { n: number; words?: string }) {
  return <span className={s.count}>{words ?? n}</span>;
}

/**
 * One decision in the picture: its sentence, the quote it came from and the way back to where it was said; who said and
 * who confirmed it, and when; its stage and whether it was seen working, as tags; what it replaced and, as it was on a
 * day, what has replaced it since (the sketch's notes).
 */
function DecisionItem({ d, replacedBy }: { d: CurrentDecision; replacedBy: CurrentDecision | null }) {
  const [earlier, ...before] = d.replaced;
  return (
    <RecordRow
      record={d.record}
      quote={rowQuote(d.primaryEvidence)}
      when={{ words: `Confirmed by ${d.approval.approvedByDisplayName} on`, at: d.approval.approvedAt }}
      // Every row here is a confirmed decision: its stage says something, its kind and state would not.
      tags={['stage']}
      moreTags={
        <span className="tag" data-code={d.staleness.label} data-testid="staleness" title={codeTitle(stalenessTerms, d.staleness.label)}>
          {labelOf(stalenessTerms, d.staleness.label)}
        </span>
      }
      testId="picture-decision"
    >
      {d.primaryEvidence ? null : <span className={s.meta}>It quotes no passage that is still available.</span>}
      {earlier ? (
        <span className={s.meta} data-testid="picture-replaced">
          Replaced “<a href={`/records/${earlier.id}`}>{earlier.title}</a>”{earlier.approvedAt ? ` (${formatDay(earlier.approvedAt)})` : ''}
          {before.length ? ` and ${before.length === 1 ? 'one earlier decision' : `${before.length} earlier decisions`}` : ''}.
        </span>
      ) : null}
      {replacedBy ? (
        <span className={s.meta} data-testid="picture-replaced-since">
          Since replaced by “<a href={`/records/${replacedBy.record.id}`}>{replacedBy.record.title}</a>” ({formatDay(replacedBy.approval.approvedAt)}).
        </span>
      ) : null}
    </RecordRow>
  );
}
