import type { CurrentDecision, HealthReady, RecordSummary, SourceView } from '@poii/contracts';
import { createSampleAction } from '@/app/actions';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { PageNotice } from '@/components/PageNotice';
import { apiTry } from '@/lib/api';
import { countLabel, formatTime } from '@/lib/format';
import { type SearchParams } from '@/lib/notices';
import s from './start.module.css';

// Start (ADR-0015 §3): three ways in, in plain words. Bring something in; continue reading; see what is decided.
// An empty workspace shows what to do first and offers a made-up sample conversation to try things on.

const LIMIT = 200;
const RECENT = 6;

export default async function StartPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const [ready, recent, waiting, decisions] = await Promise.all([
    apiTry<HealthReady>('/health/ready'),
    apiTry<SourceView[]>(`/v1/sources?limit=${RECENT}`),
    apiTry<RecordSummary[]>(`/v1/records?reviewState=candidate&limit=${LIMIT}`),
    apiTry<CurrentDecision[]>('/v1/decisions/current'),
  ]);
  const empty = recent.ok && recent.data.length === 0;
  const waitingCount = waiting.ok ? waiting.data.length : null;
  const decided = decisions.ok ? decisions.data : null;

  return (
    <section className={s.start}>
      <h1>Start</h1>
      <PageNotice notice={sp.notice} />
      <p className={s.lede}>
        POII keeps what was decided, and where it was said. Bring in a conversation or document, read it, and confirm the
        decisions in it. Everything works with AI switched off.
      </p>

      <div className={s.ways}>
        <section className={s.way} aria-labelledby="way-bring" data-testid="start-bring">
          <h2 id="way-bring">Bring in a conversation or document</h2>
          <p>A chat you had with an assistant or a colleague, meeting notes, a plan. Its text is kept exactly as it is.</p>
          <ul className={s.links}>
            <li>
              <a className="button" href="/sources/new">Paste or upload</a>
            </li>
            <li>
              <a className="button secondary" href="/imports">From a ChatGPT or Claude export</a>
            </li>
          </ul>
        </section>

        {empty ? (
          <section className={s.way} aria-labelledby="way-first" data-testid="start-first">
            <h2 id="way-first">What to do first</h2>
            <ol className={s.steps}>
              <li>Bring in a conversation or document where something was decided.</li>
              <li>Read it. POII shows it as a chat or an article.</li>
              <li>Select the sentence where something was decided, and mark it as a decision.</li>
              <li>Confirm it. It now counts as decided, with your name and the time.</li>
            </ol>
            <ActionForm action={createSampleAction} aria-label="Try POII on a sample conversation" testId="start-sample">
              <p className={s.hint}>Not ready with your own? Try it on a short, made-up conversation first.</p>
              <SubmitButton className="secondary">Try a sample conversation</SubmitButton>
            </ActionForm>
          </section>
        ) : (
          <section className={s.way} aria-labelledby="way-continue" data-testid="start-continue">
            <h2 id="way-continue">Continue reading</h2>
            {recent.ok ? (
              <ul className={s.recent}>
                {recent.data.map(source => (
                  <li key={source.id}>
                    <a href={`/sources/${source.id}/read`} className={s.recentTitle}>{source.title}</a>
                    <span className={s.recentMeta}>
                      {formatTime(source.createdAt)}
                      {source.candidateCount
                        ? ` · ${source.candidateCount} ${source.candidateCount === 1 ? 'suggestion waits' : 'suggestions wait'}`
                        : ''}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={s.hint}>The sources could not be loaded.</p>
            )}
            <p>
              <a href="/sources">All sources</a>
            </p>
          </section>
        )}

        <section className={s.way} aria-labelledby="way-decided" data-testid="start-decided">
          <h2 id="way-decided">What&apos;s decided now</h2>
          {decided ? (
            decided.length ? (
              <>
                <p>
                  {decided.length === 1 ? 'One decision is current.' : `${countLabel(decided.length, LIMIT)} decisions are current.`}
                </p>
                <ul className={s.decided}>
                  {decided.slice(0, 3).map(d => (
                    <li key={d.record.id}>
                      <a href={`/records/${d.record.id}`}>{d.record.title}</a>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p>Nothing is confirmed as decided yet.</p>
            )
          ) : (
            <p className={s.hint}>The current decisions could not be loaded.</p>
          )}
          {waitingCount ? (
            <p>
              <a href="/records?reviewState=candidate" data-testid="start-waiting">
                {countLabel(waitingCount, LIMIT)} {waitingCount === 1 ? 'suggestion waits' : 'suggestions wait'} for review
              </a>
            </p>
          ) : null}
          <p>
            <a className="button secondary" href="/picture">The current picture</a>
          </p>
        </section>
      </div>

      <p className={s.status}>
        Server: <span data-testid="api-status">{ready.ok ? `${ready.data.status} (${ready.data.version.slice(0, 12)})` : 'disconnected'}</span>
        {' · '}AI assistance {ready.ok && ready.data.aiEnabled ? 'on' : 'off'} · <a href="/glossary">What the words mean</a>
      </p>
    </section>
  );
}
