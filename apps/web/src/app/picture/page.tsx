import type { Metadata } from 'next';
import type { ChangeView, CurrentDecision, ProjectView, RecordSummary } from '@poii/contracts';
import { StatusBadge } from '@/components/Badges';
import { ProblemNotice } from '@/components/ProblemNotice';
import { ReplacedBy } from '@/components/ReplacedBy';
import { apiTry } from '@/lib/api';
import { actorName, formatDay, formatTime, weekdayDay } from '@/lib/format';
import { changeKindTerms, codeTitle, labelOf, markStateTerms, recordKindTerms, shapeOf, stalenessTerms } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { dayOf, endOfDay, groupDecisions, onParam, pastDayOffered, replacedByIndex, replacementIn } from '@/lib/picture';
import { currentMe } from '@/lib/me';
import { markStateOf } from '@/lib/reading';
import { sharingHref } from '@/lib/share-links';
import { recordVisit } from '@/lib/visit';
import s from './picture.module.css';

// The current picture (ADR-0015 §3): a readable brief of what is decided now, what is still open, what waits for
// review, and what changed since a date. Every item leads back to where it was said or to its story. As in the
// reading-first sketches, what is decided takes the wide column; the rest sits beside it when there is room.
//
// The sketch's view: one area (a project, `?area=`) or all of them, and today or as it was on a past day (`?on=`,
// rebuilt from the record history by the API). Decisions are grouped by where the sources they quote are filed.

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

function readHref(e: NonNullable<CurrentDecision['primaryEvidence']>): string | null {
  if (!e.available || !e.sourceId) return null;
  const revision = e.revisionId ?? e.locator.revisionId;
  return `/sources/${e.sourceId}/read?revision=${revision}&mark=${e.id}#mark-${e.id}`;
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
  const [decisions, questions, waiting, changes, currentNow] = await Promise.all([
    apiTry<CurrentDecision[]>(`/v1/decisions/current${view}`),
    apiTry<RecordSummary[]>(`/v1/questions/open${view}`),
    apiTry<RecordSummary[]>(`/v1/records?reviewState=candidate&limit=${LIMIT}`),
    apiTry<ChangeView[]>(`/v1/changes?since=${encodeURIComponent(since.iso)}&limit=100`),
    // The whole picture as it is now, to name replacements (which may be outside the area, or after the day shown).
    on || area ? apiTry<CurrentDecision[]>('/v1/decisions/current') : null,
  ]);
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
      <h1>The current picture</h1>
      <p className={s.lede}>
        What is decided now, what is still open, and what waits for review. Each item leads back to where it was said.
      </p>

      {/* The view (sketch): which area, and today or as it was on a day. A plain form, so it works without scripts. */}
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
          <label>
            <input type="radio" name="when" value="today" defaultChecked={!on} /> As of today
          </label>
          <label>
            <input type="radio" name="when" value="past" defaultChecked={Boolean(on)} /> As it was on
          </label>
          <input type="date" name="on" aria-label="The day" defaultValue={offered} max={dayOf(new Date(now.getTime() - DAY))} />
        </fieldset>
        {sinceGiven ? <input type="hidden" name="since" value={sinceGiven} /> : null}
        <button type="submit" className="secondary">Show</button>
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
        {me?.allowed?.includes('share') ? (
          <>
            {' · '}
            <a href={sharingHref({ kind: 'picture', projectId: area?.id ?? null })} data-testid="share-item">
              Share {area ? 'this area’s' : 'the'} picture by link
            </a>
          </>
        ) : null}
      </p>

      <div className={s.columns}>
      <section aria-labelledby="decided" className={`${s.part} ${s.main}`} data-testid="picture-decided">
        <h2 id="decided">{on ? `Decided on ${weekdayDay(on, now)}` : 'Decided now'}</h2>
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
                  : 'Nothing is confirmed as decided yet. Read a source and confirm a decision in it.'}
            </p>
          )
        ) : (
          <ProblemNotice problem={decisions.problem} title="The current decisions could not be loaded." />
        )}
      </section>

      <div className={s.side}>
      <section aria-labelledby="open" className={s.part} data-testid="picture-open">
        <h2 id="open">{on ? 'Open then' : 'Still open'}</h2>
        {questions.ok ? (
          open.length ? (
            <ul className={s.items}>
              {open.map(q => (
                <li key={q.id}>
                  <span className={s.question}>
                    <span className={s.shape} aria-hidden="true">{shapeOf('question')}</span>
                    <a href={`/records/${q.id}`} className={s.title}>{q.title}</a>
                  </span>
                  <span className={s.meta} data-code={markStateOf(q)}>{labelOf(markStateTerms, markStateOf(q))}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={s.empty}>{on ? 'No questions were open then.' : 'No open questions.'}</p>
          )
        ) : (
          <ProblemNotice problem={questions.problem} title="The open questions could not be loaded." />
        )}
      </section>

      <section aria-labelledby="waiting" className={`${s.part} ${waiting.ok && waiting.data.length ? s.waiting : ''}`} data-testid="picture-waiting">
        <h2 id="waiting">{on ? 'Waiting for review now' : 'Waiting for review'}</h2>
        {waiting.ok ? (
          waiting.data.length ? (
            <>
              <p>
                {waiting.data.length === 1 ? 'One suggestion waits' : `${waiting.data.length >= LIMIT ? `${LIMIT}+` : waiting.data.length} suggestions wait`}{' '}
                for someone with authority to confirm or reject. Until then, they are not part of this picture.
              </p>
              <p>
                <a className="button" href="/records?reviewState=candidate">Review them</a>
              </p>
              <ul className={s.items}>
                {waiting.data.slice(0, 10).map(r => (
                  <li key={r.id}>
                    <a href={`/records/${r.id}`} className={s.title}>{r.title}</a>
                    <span className={s.meta}>{labelOf(recordKindTerms, r.kind)} · suggested {formatTime(r.recordedAt)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className={s.empty}>Nothing waits for review.</p>
          )
        ) : (
          <ProblemNotice problem={waiting.problem} title="The suggestions could not be loaded." />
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
                <li key={`${c.record.id}-${c.versionNo}-${i}`}>
                  <span className={s.meta}>{formatTime(c.changedAt)}</span>
                  <span>
                    <strong className={s.change} data-code={c.changeKind} title={codeTitle(changeKindTerms, c.changeKind)}>
                      {labelOf(changeKindTerms, c.changeKind)}
                    </strong>
                    {' · '}
                    <ChangedRecord change={c} current={currentById} />
                    {' · '}
                    {actorName(c.changedByDisplayName)}
                  </span>
                  {c.note ? <span className={s.meta}>“{c.note}”</span> : null}
                </li>
              ))}
            </ol>
          ) : (
            <p className={s.empty}>Nothing changed since {since.visit ? 'your last visit' : weekdayDay(since.iso, now)}.</p>
          )
        ) : (
          <ProblemNotice problem={changes.problem} title="The changes could not be loaded." />
        )}
      </section>
      </div>
      </div>
    </section>
  );
}

/** A changed record by its title, or the sketch's "“X” was replaced by “Y”" when the change confirmed a replacement. */
function ChangedRecord({ change, current }: { change: ChangeView; current: Map<string, CurrentDecision> }) {
  const replacement = replacementIn(change, current);
  return replacement ? <ReplacedBy replacement={replacement} /> : <a href={`/records/${change.record.id}`}>{change.record.title}</a>;
}

/**
 * One decision in the picture: its title, stage and day; who confirmed it and when; what it replaced and, as it was on
 * a day, what has replaced it since (the sketch's notes); the way back to where it was said.
 */
function DecisionItem({ d, replacedBy }: { d: CurrentDecision; replacedBy: CurrentDecision | null }) {
  const read = d.primaryEvidence ? readHref(d.primaryEvidence) : null;
  const [earlier, ...before] = d.replaced;
  return (
    <li>
      <span className={s.decisionHead}>
        <a href={`/records/${d.record.id}`} className={s.title}>{d.record.title}</a>
        <StatusBadge status={d.record.lifecycleStatus} />
        <span className={s.date}>{formatDay(d.approval.approvedAt)}</span>
      </span>
      <span className={s.meta}>
        Confirmed by {d.approval.approvedByDisplayName}, {formatTime(d.approval.approvedAt)}
        {' · '}
        <span data-code={d.staleness.label} title={codeTitle(stalenessTerms, d.staleness.label)}>
          {labelOf(stalenessTerms, d.staleness.label)}
        </span>
      </span>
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
      {read ? (
        <a href={read} className={s.back}>Read where it was said</a>
      ) : (
        <span className={s.meta}>Where it was said is no longer available.</span>
      )}
    </li>
  );
}
