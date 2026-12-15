import type {
  AiStatusResponse, BrowseResponse, ChangeView, ChatView, CurrentDecision, HealthReady, ImportBatchView, MeResponse, RecentResponse, RecordSummary,
} from '@poii/contracts';
import { createSampleAction } from '@/app/actions';
import { startChatAction } from '@/app/ask/actions';
import a from '@/app/ask/ask.module.css';
import { DraftForm } from '@/app/offline/DraftForm';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AskHowFields } from '@/components/ai/AskHowFields';
import { AskMessageField } from '@/components/ai/AskMessageField';
import { PageNotice } from '@/components/PageNotice';
import { ReplacedBy } from '@/components/ReplacedBy';
import { ASK_DEFAULT_TIER, ASK_MESSAGE_MAX, howChoice, modelChoices, modelValue, type AskHow } from '@/lib/ai-ask';
import { apiTry } from '@/lib/api';
import { actorName, countLabel, fullDayWords, latestPerRecord, shortWhen, sourceOrigin } from '@/lib/format';
import { broughtInWords, HOME_DESCRIPTION, LOOK_IN_ALL, lookInFiles, sinceCountWords } from '@/lib/home';
import { exportsSince, filedInProject, filedInWords } from '@/lib/home-lists';
import { changeKindTerms, codeTitle, labelOf, reviewStateTerms } from '@/lib/labels';
import { type SearchParams } from '@/lib/notices';
import { draftSpec } from '@/lib/offline-drafts-forms';
import { offlinePerson } from '@/lib/offline-person';
import { type Replacement, replacementIn } from '@/lib/picture';
import { recordVisit } from '@/lib/visit';
import { OrganisingWaiting, readOrganisingWaiting } from './OrganisingWaiting';
import { HomeDock } from './HomeDock';
import { ExportNewsRow, StoppedList } from './HomeLists';
import s from './home.module.css';

// Home (ADR-0023 §4), which replaces Start (ADR-0015 §3). In this order: the sentence saying what POII is for (§9), as
// the page's one large title (owner decision 21; the window's title stays "Home"): Home greets no one, by name or
// otherwise; the message box, with "Look in" and how POII answers, for people who may ask; "Where you stopped"; "Since
// your last visit", whose first row is what waits for review (owner decision 23); then, quieter and one line each
// (owner decision 22), bringing something in, the organising suggestions that wait (OrganisingWaiting), what is decided
// now, the sample, the way to folders and the status line. While nothing is in POII yet, bringing something in is the
// page's main action and comes first, in full. Everything Start did is here (ADR-0023 §5, "no fold loses a function"):
// the PR that made this page lists each function and where it went.
//
// Every list row leads with the title or the words, then where and when, then its kind or state as a plain-word tag
// with the code in `data-code` (ADR-0023 §6, ADR-0014 §1). No row shows an id.
//
// A server page: plain forms and links, so it works without JavaScript. On a phone, with scripting on, the stylesheet
// docks the message box at the foot of the screen (home.module.css) and HomeDock keeps it above the keyboard.
//
// Shown at /home always, and at / when the person opens POII on Home (app/page.tsx, the opening screen). /start leads
// to /home.

const LIMIT = 200;
/**
 * Items read on a first visit: for the files "Look in" may offer, and for what POII knows of a file the person opened
 * under "Where you stopped" (how it came in, where it is filed, what waits in it; lib/home-lists).
 */
const RECENT_READ = 24;
/** How many files "Look in" offers beside the whole workspace. */
const LOOK_IN_FILES = 12;
const CHANGES = 5;
/** Changes read to count what changed since the last visit (the list shows CHANGES records). */
const SINCE_CHANGES = 100;
/** Items read to count those brought in since the last visit (and for "Where you stopped", as above). */
const SINCE_SOURCES = 50;
/** Decisions not seen working for a while, named under "since your last visit" as things to check. */
const CHECKS = 2;
/** What the person opened last, read for "Where you stopped" (GET /v1/me/recent keeps ten), with how far they got in each. */
const OPENED_READ = 10;
/**
 * The person's own chats read for "Where you stopped", last used first (`order=last_used`): twice the most the list
 * shows, as a chat without a question is left out.
 */
const CHATS_READ = 6;
/** How far back "Where you stopped" looks for the records the person worked on, and how many changes it reads for them. */
const WORK_DAYS = 30;
const WORK_READ = 20;
/** Exports "Since your last visit" names at most. */
const EXPORT_NEWS = 3;
const DAY = 24 * 60 * 60 * 1000;
const OPTIONS_ID = 'home-ask-options';

export async function HomeScreen({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const weekAgo = new Date(Date.now() - 7 * DAY).toISOString();
  const workSince = new Date(Date.now() - WORK_DAYS * DAY).toISOString();
  // The root layout has already noted this request as part of a visit; this is the same answer (lib/visit).
  const visit = await recordVisit();
  const since = visit?.previousVisitAt ?? null;
  const organising = readOrganisingWaiting();
  const asking = apiTry<MeResponse>('/v1/me');
  const [ready, browse, waiting, decisions, changes, me, person, status, opened, chats, batches, work] = await Promise.all([
    apiTry<HealthReady>('/health/ready'),
    // Files and folders' own list (newest first), because it says where each item is filed.
    apiTry<BrowseResponse>(`/v1/browse?limit=${since ? SINCE_SOURCES : RECENT_READ}`),
    apiTry<RecordSummary[]>(`/v1/records?reviewState=candidate&limit=${LIMIT}`),
    apiTry<CurrentDecision[]>('/v1/decisions/current'),
    // Enough to fill the list with different records: several changes to one record show once.
    apiTry<ChangeView[]>(`/v1/changes?since=${encodeURIComponent(since ?? weekAgo)}&limit=${since ? SINCE_CHANGES : CHANGES * 6}`),
    asking,
    offlinePerson(),
    // The models to choose from, only for someone who may ask with AI (as /ask does).
    asking.then(who => (who.ok && who.data.capabilities.canPropose && who.data.aiEnabled && (who.data.allowed?.includes('ai_execute') ?? false)
      ? apiTry<AiStatusResponse>('/v1/ai/status')
      : null)),
    // "Where you stopped" (lib/home-lists): what the person opened last (this page, Home, names no item, so the visit
    // noted above changes nothing in it), their own chats by last use, and, for someone who may propose and bring
    // things in, the exports they are going through and the records they worked on.
    apiTry<RecentResponse>(`/v1/me/recent?limit=${OPENED_READ}&extent=true`),
    apiTry<ChatView[]>(`/v1/chats?mine=1&order=last_used&limit=${CHATS_READ}`),
    asking.then(who => (who.ok && who.data.capabilities.canPropose ? apiTry<ImportBatchView[]>('/v1/import-batches') : null)),
    asking.then(who => (who.ok && who.data.capabilities.canPropose
      ? apiTry<ChangeView[]>(`/v1/changes?since=${encodeURIComponent(workSince)}&mine=1&limit=${WORK_READ}`)
      : null)),
  ]);
  const items = browse.ok ? browse.data.items.filter(item => !item.source.archivedAt) : [];
  const empty = browse.ok && browse.data.total === 0;
  const waitingCount = waiting.ok ? waiting.data.length : null;
  const decided = decisions.ok ? decisions.data : null;
  const perRecord = changes.ok ? latestPerRecord(changes.data) : [];
  const changed = perRecord.slice(0, CHANGES);
  const canPropose = me.ok && me.data.capabilities.canPropose;

  // The message box (ADR-0020 §9, ADR-0023 §4), for people who may ask (`propose`). With AI on and `ai_execute`, "Ask
  // every time" opens the question's preview first and sends nothing until Send; /ask offers every way, the approval
  // included. The models are /ask's: every tier of every provider that is set up, the usual one chosen.
  const aiOn = me.ok && me.data.aiEnabled;
  const mayUseAi = me.ok && (me.data.allowed?.includes('ai_execute') ?? false);
  const providers = status?.ok ? status.data.providers.filter(p => p.configured) : [];
  const askTier = (status?.ok ? status.data.tasks.find(t => t.task === 'ask')?.tier : undefined) ?? ASK_DEFAULT_TIER;
  const options = modelChoices(providers, askTier, me.ok ? me.data.allowed : undefined);
  const defaultProvider = status?.ok ? status.data.defaultProvider ?? providers[0]?.provider ?? null : null;
  const selected = options.find(o => !o.disabled && o.value === (defaultProvider ? modelValue(defaultProvider, askTier) : ''))?.value
    ?? options.find(o => !o.disabled)?.value ?? '';
  // Could the models not be read, the box still asks every time, with the model POII's settings name (as Start did).
  const askWithAi = aiOn && mayUseAi && (status?.ok ? options.some(o => !o.disabled) : true);
  const askChoices: AskHow[] = askWithAi ? ['every_request', 'without_ai'] : ['without_ai'];
  const lookIn = lookInFiles(items, LOOK_IN_FILES);
  // One main action on the page: sending a question, or, where nothing is in POII yet or the person may not ask, bringing something in.
  const bringFirst = empty || !canPropose;

  // Since the last visit: what changed, what was brought in, the exports read, and decisions to check.
  const newItems = since ? items.filter(x => x.source.createdAt >= since) : [];
  const newSources = newItems.map(x => x.source);
  const broughtIn = newSources.length;
  // "brought in from ChatGPT" when every new source came from the same assistant or platform; nothing when unknown.
  const origins = new Set(newSources.map(x => sourceOrigin(x, '').label));
  const [onlyOrigin] = origins.size === 1 ? [...origins] : [''];
  const broughtInFrom = onlyOrigin && onlyOrigin !== 'Sample' ? ` from ${onlyOrigin}` : '';
  // ", filed in Garden" when everything brought in is filed in one place (the sketch's "filed in POII").
  // Only when every one of them was read for the page (fewer came than were asked for, or the oldest read is older):
  // otherwise the rest could be filed elsewhere.
  const allNewRead = since !== null && browse.ok
    && (browse.data.items.length < SINCE_SOURCES || browse.data.items.some(x => x.source.createdAt < since));
  const broughtInFiled = allNewRead ? filedInWords(newItems) : '';
  // The row opens the project everything came into, or else every file and folder.
  const broughtInProject = allNewRead ? filedInProject(newItems) : null;
  const exportNews = since && batches?.ok ? exportsSince(batches.data, since) : [];
  const checks = since && decided ? decided.filter(d => d.staleness.label === 'stale').slice(0, CHECKS) : [];
  const decisionsChanged = since ? perRecord.filter(c => c.record.kind === 'decision').length : 0;
  const currentById = new Map((decided ?? []).map(d => [d.record.id, d]));
  const sinceCount = since
    ? sinceCountWords({
      changed: perRecord.length, changedLimit: SINCE_CHANGES, broughtIn, broughtInLimit: SINCE_SOURCES, checks: checks.length,
      exportsRead: exportNews.filter(n => n.tag.code === 'ready').length, exportsFailed: exportNews.filter(n => n.tag.code === 'failed').length,
    })
    : null;

  // What waits for review: the first row of "Since your last visit" (owner decision 23), on a first visit too.
  const reviewRow = waitingCount ? (
    <li className={s.plainRow} data-testid="start-waiting">
      <span className={s.rowTitle}>
        {countLabel(waitingCount, LIMIT)} {waitingCount === 1 ? 'suggestion is' : 'suggestions are'} waiting for your review.
      </span>
      <span className={s.rowMeta}>Confirm what was really decided; reject the rest.</span>
      <span className={s.tags}>
        <span className={`${s.tag} ${s.tagWaiting}`} data-code="candidate" title={codeTitle(reviewStateTerms, 'candidate')}>
          {labelOf(reviewStateTerms, 'candidate')}
        </span>
      </span>
      <a className={s.action} href="/records?reviewState=candidate">Start reviewing</a>
    </li>
  ) : null;

  const actions = empty ? (
    <div className={s.actions}>
      <section className={s.bring} aria-labelledby="way-bring" data-testid="start-bring">
        <h2 id="way-bring">Bring in a conversation or document</h2>
        <ul className={s.links}>
          <li>
            <a className={bringFirst ? 'button' : 'button secondary'} href="/sources/new#src-content">Paste a chat</a>
          </li>
          <li>
            <a className="button secondary" href="/sources/new#src-file">Upload a file</a>
          </li>
          <li>
            <a className="button secondary" href="/imports">Open an export</a>
          </li>
        </ul>
        <p className={s.hint}>
          Paste a chat, or upload a text or Markdown file. &ldquo;Open an export&rdquo; takes the data export from ChatGPT or Claude: the
          ZIP file, or the conversations.json inside it (a newer ChatGPT export splits that into conversations-000.json,
          conversations-001.json and so on). The original is kept exactly as it was.
        </p>
      </section>
      <OrganisingWaiting waiting={organising} />
    </div>
  ) : (
    // Once there is something to read, a quiet line (owner decision 22): the three ways in, as links.
    <div className={s.actions}>
      <section className={s.quietLine} aria-labelledby="way-bring" data-testid="start-bring">
        <h2 id="way-bring" className={s.quietTitle}>Bring in</h2>
        <ul className={s.quietLinks}>
          <li>
            <a href="/sources/new#src-content">Paste a chat</a>
          </li>
          <li>
            <a href="/sources/new#src-file">Upload a file</a>
          </li>
          <li>
            <a href="/imports">Open an export</a>
          </li>
        </ul>
      </section>
      <OrganisingWaiting waiting={organising} />
    </div>
  );

  return (
    <section className={s.home} data-testid="home">
      <div className={s.head}>
        {/* What POII is for, as the page's one large title on every screen (owner decision 21): no greeting, no name. */}
        <h1 className={s.title} data-testid="home-purpose">{HOME_DESCRIPTION}</h1>
        <PageNotice notice={sp.notice} />
      </div>

      {canPropose ? (
        <section className={s.box} aria-labelledby="way-ask" data-testid="start-ask-poii">
          <h2 id="way-ask" className={s.boxTitle}>Ask POII</h2>
          <p className={`${s.hint} ${s.boxLede}`}>
            Ask about what you decided. POII answers from confirmed records first and shows what each statement rests on.
          </p>
          <DraftForm action={startChatAction} aria-label="Ask POII a question" testId="start-ask-form" draft={draftSpec(person, 'ask-message', [], null, false)}>
            <input type="hidden" name="formKey" value={crypto.randomUUID()} />
            <label htmlFor="start-ask-message">Your question</label>
            <AskMessageField id="start-ask-message" maxLength={ASK_MESSAGE_MAX} describedBy="start-ask-message-hint" className={`${a.messageField} ${s.message}`} rows={3} />
            <p className={`${s.hint} ${s.messageHint}`} id="start-ask-message-hint">
              At most {ASK_MESSAGE_MAX.toLocaleString('en-US')} characters. Send, or press Ctrl+Enter.
            </p>
            <div id={OPTIONS_ID} popover="auto" role="group" aria-label="Where POII looks and how it answers" className={s.options} data-testid="home-ask-options">
              <div className={s.lookIn}>
                <label htmlFor="home-look-in">Look in</label>
                <select id="home-look-in" name="scopeSourceId" defaultValue="" aria-describedby="home-look-in-hint" data-testid="home-look-in">
                  <option value="" data-code="workspace">{LOOK_IN_ALL}</option>
                  {lookIn.length ? (
                    <optgroup label="One file" data-code="source">
                      {lookIn.map(file => (
                        <option key={file.value} value={file.value}>
                          {file.label}
                        </option>
                      ))}
                    </optgroup>
                  ) : null}
                </select>
                <p className={s.hint} id="home-look-in-hint" data-testid="home-look-in-hint">
                  The whole workspace, or one of the files you brought in lately. For another file, open it and choose &ldquo;Ask POII about this
                  source&rdquo;. A project or a folder cannot be chosen yet. Nothing marked never send to AI is ever sent.
                </p>
              </div>
              <AskHowFields
                idPrefix="start-ask"
                choices={askChoices}
                checked={askChoices[0]!}
                consent={null}
                models={askWithAi && options.length ? { options, selected } : null}
                approval={null}
              />
              {!aiOn ? (
                <p className={s.hint} data-testid="home-ai-off">AI is off on this POII, so POII answers with what it finds, labelled, at no cost.</p>
              ) : !mayUseAi ? (
                <p className={s.hint} data-testid="home-no-spend">
                  Only someone who may spend on AI asks with AI. POII answers you with what it finds, labelled, at no cost.
                </p>
              ) : null}
              <p className={s.moreWays}>
                <a href="/ask">More ways to ask, and your chats</a>
              </p>
              <button type="button" className={`secondary ${s.optionsDone}`} popoverTarget={OPTIONS_ID} popoverTargetAction="hide">
                Done
              </button>
            </div>
            <div className={`${a.send} ${s.send}`}>
              {/* Only drawn while the box is docked on a phone: there "Look in" and "How POII answers" open as a sheet (a
                  native popover, no script). Everywhere else, and without JavaScript, both are in view under the box. */}
              <button type="button" className={`secondary ${s.optionsButton}`} popoverTarget={OPTIONS_ID} data-testid="home-ask-options-button">
                Look in: <span data-summary="scope">{LOOK_IN_ALL}</span>
                {' · '}
                <span data-summary="how">{howChoice(askChoices[0]!).label}</span>
              </button>
              <SubmitButton className={bringFirst ? 'secondary' : undefined}>Send</SubmitButton>
            </div>
          </DraftForm>
          <HomeDock optionsId={OPTIONS_ID} />
        </section>
      ) : null}

      {/* Bringing in and what waits: first while nothing is in POII yet (bringing in is then the main action), and
          otherwise under the two lists, so that on a phone "Where you stopped" is on the first screen (the New look). */}
      {empty ? actions : null}
      <div className={s.lists}>
        {empty ? (
          <section className={s.list} aria-labelledby="way-first" data-testid="start-first">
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
          // What the person opened, their chats, records and exports, newest first (HomeLists, lib/home-lists).
          <StoppedList
            items={items}
            opened={opened}
            chats={chats}
            batches={batches}
            work={work}
            decided={decided}
            waiting={waiting.ok ? waiting.data : null}
            canPropose={canPropose}
          />
        )}

        {since ? (
          // Since the last visit: when it was and how much changed, then what changed, what came in and what to check.
          <section className={s.list} aria-labelledby="start-changed" data-testid="start-changed" data-since="visit">
            <div className={s.listHead}>
              <h2 id="start-changed">Since your last visit</h2>
              <span className={s.since} data-testid="start-since">
                {fullDayWords(since)}
              </span>
            </div>
            {sinceCount ? (
              <>
                <p className={s.hint} data-testid="home-since-count">{sinceCount}</p>
                <ul className={s.rows}>
                  {reviewRow}
                  {changed.map((c, i) => (
                    <ChangeRow key={`${c.record.id}-${c.versionNo}-${i}`} change={c} replacement={replacementIn(c, currentById)} project={currentById.get(c.record.id)?.filedIn?.[0]?.projectName ?? null} pictureHref="/picture?since=visit" />
                  ))}
                  {broughtIn ? (
                    <li data-testid="start-brought-in" className={s.plainRow}>
                      <span className={s.rowTitle}>
                        {broughtInWords(newSources.map(x => x.kind), SINCE_SOURCES)} brought in{broughtInFrom}{broughtInFiled}.
                      </span>
                      <span className={s.tags}>
                        <span className={`${s.tag} ${s.tagSource}`} data-code="new">New</span>
                      </span>
                      {broughtInProject ? (
                        <a className={s.action} href={`/projects/${encodeURIComponent(broughtInProject.id)}`} data-testid="start-brought-in-open">
                          Open {broughtInProject.name}
                        </a>
                      ) : (
                        <a className={s.action} href="/files" data-testid="start-brought-in-open">All files and folders</a>
                      )}
                    </li>
                  ) : null}
                  {exportNews.slice(0, EXPORT_NEWS).map(news => (
                    <ExportNewsRow key={`export-${news.id}`} news={news} />
                  ))}
                  {checks.map(d => (
                    <li key={`check-${d.record.id}`} data-testid="start-check" className={s.plainRow}>
                      <span className={s.rowTitle}>
                        “{d.record.title}” was last seen working on {shortWhen(d.staleness.lastObservedAt)}.
                      </span>
                      <span className={s.tags}>
                        <span className={`${s.tag} ${s.tagWaiting}`} data-code="check" title="Not seen working for more than 30 days">
                          Check
                        </span>
                      </span>
                      <a className={s.action} href={`/records/${d.record.id}`}>Check it</a>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <p className={s.hint} data-testid="start-nothing-since">Nothing has changed since then.</p>
                {reviewRow ? <ul className={s.rows}>{reviewRow}</ul> : null}
              </>
            )}
            {/* The picture's list from the same moment (?since=visit), so it shows what this one counted, no more. */}
            <a className={s.more} href="/picture?since=visit">All changes since your last visit</a>
          </section>
        ) : (
          // A first visit: there is no earlier one to compare with, and the page says so. What changed this week stays.
          <section className={s.list} aria-labelledby="start-changed" data-testid="start-changed">
            <div className={s.listHead}>
              <h2 id="start-changed">Since your last visit</h2>
            </div>
            <p className={s.hint} data-testid="home-first-visit">
              {visit
                ? 'This is your first visit, so there is no earlier one to compare with.'
                : 'POII could not tell when you were last here.'}
              {changed.length ? ' This changed in the last seven days:' : ' Nothing changed in the last seven days.'}
            </p>
            {changed.length || reviewRow ? (
              <>
                <ul className={s.rows}>
                  {reviewRow}
                  {changed.map((c, i) => (
                    <ChangeRow key={`${c.record.id}-${c.versionNo}-${i}`} change={c} replacement={replacementIn(c, currentById)} project={currentById.get(c.record.id)?.filedIn?.[0]?.projectName ?? null} pictureHref="/picture" />
                  ))}
                </ul>
                {changed.length ? <a className={s.more} href="/picture">All changes this week</a> : null}
              </>
            ) : null}
          </section>
        )}
      </div>

      {empty ? null : actions}

      {/* What is decided now, in one quiet line (owner decision 22): how many, how many changed, and the picture. */}
      <section className={s.quietLine} aria-labelledby="way-decided" data-testid="start-decided">
        <h2 id="way-decided" className={s.quietTitle}>What&apos;s decided now</h2>
        <p data-testid="start-decided-count">
          {decided
            ? decided.length
              ? decisionsChanged
                ? (
                  <>
                    {decided.length === 1 ? 'One decision' : `${countLabel(decided.length, LIMIT)} decisions`}
                    <span data-testid="start-decided-since">
                      {' · '}
                      {countLabel(decisionsChanged, SINCE_CHANGES)} changed since your last visit
                    </span>
                  </>
                )
                : decided.length === 1 ? 'One decision is current.' : `${countLabel(decided.length, LIMIT)} decisions are current.`
              : 'Nothing is confirmed as decided yet.'
            : 'The current decisions could not be loaded.'}
        </p>
        <a href="/picture">See the whole picture</a>
      </section>

      <div className={s.foot}>
        {!empty && canPropose ? (
          // Not only for an empty workspace: the sample stays in reach at the foot of Home.
          <ActionForm action={createSampleAction} aria-label="Try POII on a sample conversation" className={s.newHere} testId="start-new-here">
            <span>New here?</span>
            <SubmitButton className={`secondary ${s.quietButton}`}>Try the two-minute sample conversation</SubmitButton>
            <span>The originals never change.</span>
          </ActionForm>
        ) : null}

        <p className={s.otherWays} data-testid="start-other-ways">
          Prefer folders? Open <a href="/files">All files and folders</a>, or choose what POII opens on in <a href="/account">your account</a>.
        </p>

        <p className={s.status}>
          Server: <span data-testid="api-status">{ready.ok ? `${ready.data.status} (${ready.data.version.slice(0, 12)})` : 'disconnected'}</span>
          {' · '}AI assistance {ready.ok && ready.data.aiEnabled ? 'on' : 'off'} · <a href="/glossary">What the words mean</a>
        </p>
      </div>
    </section>
  );
}

/**
 * One change in "Since your last visit": the record first (or the sentence "“X” was replaced by “Y”"), then its project
 * where POII knows it (only a current decision carries one), who and when, then what kind of change it was as a tag,
 * and "Awaiting review" while the record still waits. The words are plain text, as the New look's rows are; the row
 * leads on by one link at its right: a replacement to the picture ("See the picture"), a record that waits to its
 * review ("Review it"), any other to the record ("Open the record").
 */
function ChangeRow({ change: c, replacement, project, pictureHref }: { change: ChangeView; replacement: Replacement | null; project: string | null; pictureHref: string }) {
  return (
    <li className={s.plainRow} data-testid="home-row">
      <span className={s.rowTitle}>
        {replacement ? <ReplacedBy replacement={replacement} plain /> : c.record.title}
      </span>
      <span className={s.rowMeta}>
        {project ? `${project} · ` : ''}
        {actorName(c.changedByDisplayName)} · {shortWhen(c.changedAt)}
      </span>
      <span className={s.tags}>
        <span className={`${s.tag} ${c.changeKind === 'confirm' ? s.tagConfirmed : c.changeKind === 'supersede' ? s.tagOpen : s.tagSource}`} data-code={c.changeKind} title={codeTitle(changeKindTerms, c.changeKind)}>
          {labelOf(changeKindTerms, c.changeKind)}
        </span>
        {c.record.reviewState === 'candidate' ? (
          <span className={`${s.tag} ${s.tagWaiting}`} data-code="candidate" title={codeTitle(reviewStateTerms, 'candidate')}>
            {labelOf(reviewStateTerms, 'candidate')}
          </span>
        ) : null}
      </span>
      {replacement ? (
        <a className={s.action} href={pictureHref}>
          See the picture
        </a>
      ) : (
        <a className={s.action} href={`/records/${c.record.id}`}>
          {c.record.reviewState === 'candidate' ? 'Review it' : 'Open the record'}
        </a>
      )}
    </li>
  );
}
