import type { ChangeView, CurrentDecision, HealthReady, MeResponse, RecordSummary, SourceView } from '@poii/contracts';
import { createSampleAction } from '@/app/actions';
import { startChatAction } from '@/app/ask/actions';
import a from '@/app/ask/ask.module.css';
import { DraftForm } from '@/app/offline/DraftForm';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AskHowFields } from '@/components/ai/AskHowFields';
import { AskMessageField } from '@/components/ai/AskMessageField';
import { Greeting } from '@/components/Greeting';
import { Icon } from '@/components/Icon';
import { greetingName } from '@/lib/greeting';
import { PageNotice } from '@/components/PageNotice';
import { ReplacedBy } from '@/components/ReplacedBy';
import { ASK_MESSAGE_MAX, type AskHow } from '@/lib/ai-ask';
import { apiTry } from '@/lib/api';
import { actorName, countLabel, formatDay, latestPerRecord, sinceWords, sourceOrigin } from '@/lib/format';
import { changeKindTerms, codeTitle, labelOf, sourceKindTerms } from '@/lib/labels';
import { type SearchParams } from '@/lib/notices';
import { draftSpec } from '@/lib/offline-drafts-forms';
import { offlinePerson } from '@/lib/offline-person';
import { type Replacement, replacementIn } from '@/lib/picture';
import { recordVisit } from '@/lib/visit';
import s from './start.module.css';

// Start (ADR-0015 §3), after the reading-first sketches: what waits for review first, then three ways in, in plain
// words (bring something in; continue reading; see what is decided), then what changed since the person's last visit
// (this week, on a first visit). An empty workspace shows what to do first and offers a made-up sample conversation
// to try things on.
//
// Shown at /start always, and at / when the person opens POII on Start (app/page.tsx, the opening screen).

const LIMIT = 200;
const RECENT = 6;
const CHANGES = 5;
/** Changes read to count what changed since the last visit (the list shows CHANGES records). */
const SINCE_CHANGES = 100;
/** Sources read to count those brought in since the last visit (the list shows RECENT). */
const SINCE_SOURCES = 50;
/** Decisions not seen working for a while, named under "since your last visit" as things to check. */
const CHECKS = 2;
const DAY = 24 * 60 * 60 * 1000;

export async function StartScreen({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const weekAgo = new Date(Date.now() - 7 * DAY).toISOString();
  // The root layout has already noted this request as part of a visit; this is the same answer (lib/visit).
  const visit = await recordVisit();
  const since = visit?.previousVisitAt ?? null;
  const [ready, recent, waiting, decisions, changes, me, person] = await Promise.all([
    apiTry<HealthReady>('/health/ready'),
    apiTry<SourceView[]>(`/v1/sources?limit=${since ? SINCE_SOURCES : RECENT}`),
    apiTry<RecordSummary[]>(`/v1/records?reviewState=candidate&limit=${LIMIT}`),
    apiTry<CurrentDecision[]>('/v1/decisions/current'),
    // Enough to fill the list with different records: several changes to one record show once.
    apiTry<ChangeView[]>(`/v1/changes?since=${encodeURIComponent(since ?? weekAgo)}&limit=${since ? SINCE_CHANGES : CHANGES * 6}`),
    apiTry<MeResponse>('/v1/me'),
    offlinePerson(),
  ]);
  const empty = recent.ok && recent.data.length === 0;
  const waitingCount = waiting.ok ? waiting.data.length : null;
  const decided = decisions.ok ? decisions.data : null;
  const perRecord = changes.ok ? latestPerRecord(changes.data) : [];
  const changed = perRecord.slice(0, CHANGES);
  const canPropose = me.ok && me.data.capabilities.canPropose;
  // ADR-0020 §9: the Ask POII box, for people who may ask (`propose`). With AI on and `ai_execute`, "Ask every time" opens
  // the question's preview first and sends nothing until Send; /ask offers every way, the approval included.
  const askWithAi = me.ok && me.data.aiEnabled && (me.data.allowed?.includes('ai_execute') ?? false);
  const askChoices: AskHow[] = askWithAi ? ['every_request', 'without_ai'] : ['without_ai'];
  // Since the last visit (sketch "Start"): what changed, what was brought in, and decisions to check.
  const newSources = since && recent.ok ? recent.data.filter(x => x.createdAt >= since) : [];
  const broughtIn = newSources.length;
  // "brought in from ChatGPT" when every new source came from the same assistant or platform; nothing when unknown.
  const origins = new Set(newSources.map(x => sourceOrigin(x, '').label));
  const [onlyOrigin] = origins.size === 1 ? [...origins] : [''];
  const broughtInFrom = onlyOrigin && onlyOrigin !== 'Sample' ? ` from ${onlyOrigin}` : '';
  const checks = since && decided ? decided.filter(d => d.staleness.label === 'stale').slice(0, CHECKS) : [];
  const decisionsChanged = since ? perRecord.filter(c => c.record.kind === 'decision').length : 0;
  const currentById = new Map((decided ?? []).map(d => [d.record.id, d]));

  return (
    <section className={s.start}>
      {/* On a phone the title asks instead, as the sketch "Phone start" has it. Only one of the two is ever drawn or
          read out (display: none), so the page always has exactly one main heading. */}
      <h1 className={s.titleWide}>Start</h1>
      <h1 className={s.titlePhone} data-testid="start-ask">
        Where would you like to start?
      </h1>
      <Greeting name={me.ok ? greetingName(me.data.actor.displayName) : null} className={s.greeting} />
      <PageNotice notice={sp.notice} />
      <p className={s.lede}>What you decided, where it came from, and what is still open. Everything works with AI switched off.</p>
      <p className={s.otherWays} data-testid="start-other-ways">
        Prefer folders? Open <a href="/files">Files and folders</a>. Both show the same records, and you choose which one POII opens on in{' '}
        <a href="/account">your account</a>.
      </p>

      {waitingCount ? (
        <div className={s.waiting} data-testid="start-waiting">
          <Icon name="review" />
          <p>
            <strong>
              {countLabel(waitingCount, LIMIT)} {waitingCount === 1 ? 'suggestion is' : 'suggestions are'} waiting for your review.
            </strong>{' '}
            <span className={s.hint}>Confirm what was really decided; reject the rest.</span>
          </p>
          <a className="button secondary" href="/records?reviewState=candidate">Start reviewing</a>
        </div>
      ) : null}

      <div className={s.ways}>
        <section className={s.way} aria-labelledby="way-bring" data-testid="start-bring">
          <span className={s.icon}><Icon name="import" /></span>
          <h2 id="way-bring">Bring in a conversation or document</h2>
          <p className={s.hint}>
            Paste a chat, or upload a text or Markdown file. &ldquo;Open an export&rdquo; takes the data export from ChatGPT or Claude: the
            ZIP file, or the conversations.json inside it (a newer ChatGPT export splits that into conversations-000.json,
            conversations-001.json and so on). The original is kept exactly as it was.
          </p>
          <ul className={s.links}>
            <li>
              <a className="button" href="/sources/new#src-content">Paste a chat</a>
            </li>
            <li>
              <a className="button secondary" href="/sources/new#src-file">Upload a file</a>
            </li>
            <li>
              <a className="button secondary" href="/imports">Open an export</a>
            </li>
          </ul>
        </section>

        {canPropose ? (
          <section className={s.way} aria-labelledby="way-ask" data-testid="start-ask-poii">
            <span className={s.icon}><Icon name="chat" /></span>
            <h2 id="way-ask">Ask POII</h2>
            <p className={s.hint}>Ask about what you decided. POII answers from confirmed records first and shows what each statement rests on.</p>
            <DraftForm action={startChatAction} aria-label="Ask POII a question" testId="start-ask-form" draft={draftSpec(person, 'ask-message', [], null, false)}>
              <input type="hidden" name="formKey" value={crypto.randomUUID()} />
              <label htmlFor="start-ask-message">Your question</label>
              <AskMessageField id="start-ask-message" maxLength={ASK_MESSAGE_MAX} describedBy="start-ask-message-hint" className={a.messageField} rows={3} />
              <p className={s.hint} id="start-ask-message-hint">At most {ASK_MESSAGE_MAX.toLocaleString('en-US')} characters. Send, or press Ctrl+Enter.</p>
              <AskHowFields idPrefix="start-ask" choices={askChoices} checked={askChoices[0]!} consent={null} models={null} approval={null} />
              <div className={a.send}>
                <SubmitButton>Send</SubmitButton>
                <a href="/ask">More ways to ask, and your chats</a>
              </div>
            </DraftForm>
          </section>
        ) : null}

        {empty ? (
          <section className={s.way} aria-labelledby="way-first" data-testid="start-first">
            <span className={s.icon}><Icon name="sources" /></span>
            <h2 id="way-first">What to do first</h2>
            <ol className={s.steps}>
              <li>Bring in a conversation or document where something was decided.</li>
              <li>Read it. POII shows it as a chat or an article.</li>
              <li>Select the sentence where something was decided, and mark it as a decision.</li>
              <li>Confirm it. It now counts as decided, with your name and the time.</li>
            </ol>
            <ActionForm action={createSampleAction} aria-label="Try POII on a sample conversation" testId="start-sample">
              <p className={s.hint}>Not ready with your own? Try it on a short, made-up conversation first. The originals never change.</p>
              <SubmitButton className="secondary">Try a sample conversation</SubmitButton>
            </ActionForm>
          </section>
        ) : (
          <section className={s.way} aria-labelledby="way-continue" data-testid="start-continue">
            <span className={s.icon}><Icon name="sources" /></span>
            <h2 id="way-continue">Continue reading</h2>
            {recent.ok ? (
              <ul className={s.rows}>
                {recent.data.slice(0, RECENT).map(source => {
                  // Where it came from first ("ChatGPT · 30 Nov 2026 · 4 waiting"), as the sketch has it.
                  const origin = sourceOrigin(source, labelOf(sourceKindTerms, source.kind));
                  return (
                    <li key={source.id}>
                      <a href={`/sources/${source.id}/read`} className={s.row}>
                        <span className={s.rowTitle}>{origin.title}</span>
                        <span className={s.rowMeta} data-testid="start-row-meta">
                          {origin.label} · {formatDay(source.createdAt)}
                          {source.candidateCount ? (
                            <>
                              {' · '}
                              <span className={s.waitingCount}>{source.candidateCount} waiting</span>
                            </>
                          ) : null}
                        </span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className={s.hint}>The sources could not be loaded.</p>
            )}
            <a className={s.more} href="/sources">All sources</a>
          </section>
        )}

        <section className={s.way} aria-labelledby="way-decided" data-testid="start-decided">
          <span className={`${s.icon} ${s.iconAccent}`}><Icon name="decisions" /></span>
          <h2 id="way-decided">What&apos;s decided now</h2>
          {decided ? (
            decided.length ? (
              <>
                {decisionsChanged ? (
                  // The phone sketch: "64 decisions · 2 changed since your last visit".
                  <p className={s.hint}>
                    {decided.length === 1 ? 'One decision' : `${countLabel(decided.length, LIMIT)} decisions`}
                    <span data-testid="start-decided-since">
                      {' · '}
                      {countLabel(decisionsChanged, SINCE_CHANGES)} changed since your last visit
                    </span>
                  </p>
                ) : (
                  <p className={s.hint}>
                    {decided.length === 1 ? 'One decision is current.' : `${countLabel(decided.length, LIMIT)} decisions are current.`}
                  </p>
                )}
                <ul className={s.rows}>
                  {decided.slice(0, 3).map(d => (
                    <li key={d.record.id}>
                      <a href={`/records/${d.record.id}`} className={s.row}>
                        <span className={s.rowTitle}>{d.record.title}</span>
                        <span className={s.rowMeta}>
                          Decided · {formatDay(d.approval.approvedAt)}
                          {d.replaced.length ? ` · replaced ${d.replaced.length === 1 ? 'an earlier decision' : `${d.replaced.length} earlier decisions`}` : ''}
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className={s.hint}>Nothing is confirmed as decided yet.</p>
            )
          ) : (
            <p className={s.hint}>The current decisions could not be loaded.</p>
          )}
          <a className={s.more} href="/picture">See the whole picture</a>
        </section>
      </div>

      {since ? (
        // Since the last visit (sketch "Start"): when it was, then what changed, what came in and what to check.
        <section className={s.changed} aria-labelledby="start-changed" data-testid="start-changed" data-since="visit">
          {/* As the sketch has it: the heading, and when the last visit was on the right. */}
          <div className={s.changedHead}>
            <h2 id="start-changed">What changed since your last visit</h2>
            <span className={s.since} data-testid="start-since">
              {sinceWords(since)}
            </span>
          </div>
          {changed.length || broughtIn || checks.length ? (
            <ul>
              {changed.map((c, i) => (
                <ChangeRow key={`${c.record.id}-${c.versionNo}-${i}`} change={c} replacement={replacementIn(c, currentById)} />
              ))}
              {broughtIn ? (
                <li data-testid="start-brought-in">
                  <span className={s.changeKind} data-code="new">New</span>
                  <span>
                    <a href="/sources">
                      {broughtIn === 1 ? 'One source' : `${countLabel(broughtIn, SINCE_SOURCES)} sources`} brought in{broughtInFrom}
                    </a>
                    {waitingCount ? (
                      <span className={s.hint}>
                        {' · '}
                        {countLabel(waitingCount, LIMIT)} {waitingCount === 1 ? 'suggestion' : 'suggestions'} waiting
                      </span>
                    ) : null}
                  </span>
                </li>
              ) : null}
              {checks.map(d => (
                <li key={`check-${d.record.id}`} data-testid="start-check">
                  <span className={s.changeKind} data-code="check" title="Not seen working for more than 30 days">
                    Check
                  </span>
                  <span>
                    “<a href={`/records/${d.record.id}`}>{d.record.title}</a>” was last seen working on {formatDay(d.staleness.lastObservedAt)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={s.hint} data-testid="start-nothing-since">Nothing has changed since then.</p>
          )}
          {/* The picture's list from the same moment (?since=visit), so it shows what this one counted, no more. */}
          <a className={s.more} href="/picture?since=visit">All changes since your last visit</a>
        </section>
      ) : changed.length ? (
        <section className={s.changed} aria-labelledby="start-changed" data-testid="start-changed">
          <div className={s.changedHead}>
            <h2 id="start-changed">What changed this week</h2>
          </div>
          <ul>
            {changed.map((c, i) => (
              <ChangeRow key={`${c.record.id}-${c.versionNo}-${i}`} change={c} replacement={replacementIn(c, currentById)} />
            ))}
          </ul>
          <a className={s.more} href="/picture">All changes this week</a>
        </section>
      ) : null}

      {!empty && canPropose ? (
        // Not only for an empty workspace: the sketch keeps the sample in reach at the foot of Start.
        <ActionForm action={createSampleAction} aria-label="Try POII on a sample conversation" className={s.newHere} testId="start-new-here">
          <span>New here?</span>
          <SubmitButton className="secondary">Try the two-minute sample conversation</SubmitButton>
          <span className={s.hint}>You can’t break anything: the originals never change.</span>
        </ActionForm>
      ) : null}

      <p className={s.status}>
        Server: <span data-testid="api-status">{ready.ok ? `${ready.data.status} (${ready.data.version.slice(0, 12)})` : 'disconnected'}</span>
        {' · '}AI assistance {ready.ok && ready.data.aiEnabled ? 'on' : 'off'} · <a href="/glossary">What the words mean</a>
      </p>
    </section>
  );
}

/** One change in "what changed": its kind, the record (or the sketch's "“X” was replaced by “Y”"), who and when. */
function ChangeRow({ change: c, replacement }: { change: ChangeView; replacement: Replacement | null }) {
  return (
    <li>
      <span className={s.changeKind} data-code={c.changeKind} title={codeTitle(changeKindTerms, c.changeKind)}>
        {labelOf(changeKindTerms, c.changeKind)}
      </span>
      <span>
        {replacement ? <ReplacedBy replacement={replacement} /> : <a href={`/records/${c.record.id}`}>{c.record.title}</a>}
        <span className={s.hint}> · {actorName(c.changedByDisplayName)}, {formatDay(c.changedAt)}</span>
      </span>
    </li>
  );
}
