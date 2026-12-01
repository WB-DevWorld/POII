import type { Metadata } from 'next';
import type { ChangeView, CurrentDecision, RecordSummary } from '@poii/contracts';
import { StatusBadge } from '@/components/Badges';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry } from '@/lib/api';
import { actorName, formatDay, formatTime } from '@/lib/format';
import { changeKindTerms, codeTitle, labelOf, markStateTerms, recordKindTerms, shapeOf, stalenessTerms } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { markStateOf } from '@/lib/reading';
import s from './picture.module.css';

// The current picture (ADR-0015 §3): a readable brief of what is decided now, what is still open, what waits for
// review, and what changed since a date. Every item leads back to where it was said or to its story. As in the
// reading-first sketches, what is decided takes the wide column; the rest sits beside it when there is room.

export const metadata: Metadata = { title: 'The current picture' };

const LIMIT = 200;
const DAY = 24 * 60 * 60 * 1000;

/** `?since=YYYY-MM-DD`; a week ago when absent or not a date. */
function sinceParam(value: string | undefined, now = new Date()): { date: string; iso: string } {
  const match = /^\d{4}-\d{2}-\d{2}$/.exec(value ?? '');
  const parsed = match ? new Date(`${value}T00:00:00.000Z`) : null;
  const at = parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 7 * DAY);
  return { date: at.toISOString().slice(0, 10), iso: at.toISOString() };
}

function readHref(e: NonNullable<CurrentDecision['primaryEvidence']>): string | null {
  if (!e.available || !e.sourceId) return null;
  const revision = e.revisionId ?? e.locator.revisionId;
  return `/sources/${e.sourceId}/read?revision=${revision}&mark=${e.id}#mark-${e.id}`;
}

export default async function PicturePage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const since = sinceParam(first(sp.since));
  const [decisions, questions, waiting, changes] = await Promise.all([
    apiTry<CurrentDecision[]>('/v1/decisions/current'),
    apiTry<RecordSummary[]>(`/v1/records?kind=question&limit=${LIMIT}`),
    apiTry<RecordSummary[]>(`/v1/records?reviewState=candidate&limit=${LIMIT}`),
    apiTry<ChangeView[]>(`/v1/changes?since=${encodeURIComponent(since.iso)}&limit=100`),
  ]);
  const open = questions.ok ? questions.data.filter(q => q.reviewState !== 'rejected' && markStateOf(q) !== 'replaced') : [];

  return (
    <section className={s.picture}>
      <h1>The current picture</h1>
      <p className={s.lede}>
        What is decided now, what is still open, and what waits for review. Each item leads back to where it was said.
      </p>

      <div className={s.columns}>
      <section aria-labelledby="decided" className={`${s.part} ${s.main}`} data-testid="picture-decided">
        <h2 id="decided">Decided now</h2>
        <p className={s.intro}>Only confirmed decisions that nothing has replaced. Each one opens its story and the place it was said.</p>
        {decisions.ok ? (
          decisions.data.length ? (
            <ul className={s.items}>
              {decisions.data.map(d => {
                const read = d.primaryEvidence ? readHref(d.primaryEvidence) : null;
                return (
                  <li key={d.record.id}>
                    <span className={s.decisionHead}>
                      <a href={`/records/${d.record.id}`} className={s.title}>{d.record.title}</a>
                      <StatusBadge status={d.record.lifecycleStatus} />
                      <span className={s.date}>{formatDay(d.approval.approvedAt)}</span>
                    </span>
                    <span className={s.meta}>
                      Confirmed by {d.approval.approvedByDisplayName}, {formatTime(d.approval.approvedAt)}
                      {d.replaced.length ? ` · replaces ${d.replaced.length === 1 ? 'an earlier decision' : `${d.replaced.length} earlier decisions`}` : ''}
                      {' · '}
                      <span data-code={d.staleness.label} title={codeTitle(stalenessTerms, d.staleness.label)}>
                        {labelOf(stalenessTerms, d.staleness.label)}
                      </span>
                    </span>
                    {read ? (
                      <a href={read} className={s.back}>Read where it was said</a>
                    ) : (
                      <span className={s.meta}>Where it was said is no longer available.</span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className={s.empty}>Nothing is confirmed as decided yet. Read a source and confirm a decision in it.</p>
          )
        ) : (
          <ProblemNotice problem={decisions.problem} title="The current decisions could not be loaded." />
        )}
      </section>

      <div className={s.side}>
      <section aria-labelledby="open" className={s.part} data-testid="picture-open">
        <h2 id="open">Still open</h2>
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
            <p className={s.empty}>No open questions.</p>
          )
        ) : (
          <ProblemNotice problem={questions.problem} title="The open questions could not be loaded." />
        )}
      </section>

      <section aria-labelledby="waiting" className={`${s.part} ${waiting.ok && waiting.data.length ? s.waiting : ''}`} data-testid="picture-waiting">
        <h2 id="waiting">Waiting for review</h2>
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
        <h2 id="changed">What changed since {since.date}</h2>
        <form method="get" action="/picture" className={s.since}>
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
                    <a href={`/records/${c.record.id}`}>{c.record.title}</a>
                    {' · '}
                    {actorName(c.changedByDisplayName)}
                  </span>
                  {c.note ? <span className={s.meta}>“{c.note}”</span> : null}
                </li>
              ))}
            </ol>
          ) : (
            <p className={s.empty}>Nothing changed since {since.date}.</p>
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
