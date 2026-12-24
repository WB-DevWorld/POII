// ADR-0021 §10, the organising page (/ai/organise): an AI reads one source and suggests how to organise it. Every
// suggestion waits for a person to confirm or reject it; an approval lets POII send and spend, never confirm.
//
// `?source=` and "How POII asks" (ADR-0019 §1): "Ask every time" prepares the preview of one part (exactly the text,
// the provider, the model, the passages and names it holds, the estimate and what is left of the limits), and nothing
// is sent until Send (OrganiseSendForm); the reply names the next part when the source has more. "Ask once" approves
// one run of this source (`approval=run`, the usual), or this source for organising (`approval=source`, ADR-0021 §8: an
// approval to ask once naming organising, which later runs of this source use until it ends): the provider, the model and
// what to send (a GET form), the run's estimate (`POST /v1/ai/organise/estimate`, nothing created), then the approval's
// spending limit and end, and the button that approves and starts. With an approval of this source in force that names
// organising, the page starts with its line and "Start organising" under it. "Standing approval" shows only while one in
// force names organising; the run then starts under it. An approval of the person's that does not name organising is
// offered "Approve again with organising added" (on the approval's own page; ADR-0021 §8).
//
// `?from=` (ADR-0021 §9): a run over a list the API fixes when the run starts: a folder and every folder below it, a
// project, a saved view ("Not in a folder yet") or the items an import batch brought in. It is approved like a run of one
// source ("Ask once") or started under a standing approval; asking every time is for one source at a time.
//
// `?run=`: the run, read from `GET /v1/jobs/:id`: its state (JobWatcher refreshes the page when it ends; without
// JavaScript "Check again"), Stop while it waits or goes, what it sent and cost, each source's outcome with "What was
// sent" for each request, and how many suggestions wait for a person. Never-send sources are never shown as sent.
//
// ADR-0022: an approver the owner allowed AI may spend (`ai_execute`): they prepare and send, and approve and start a run,
// within their own daily limit (shown with the limits) and the workspace's; Most capable only with `ai_top_tier`.
// ADR-0023 §3 and §6: the New look's tokens and shared parts only; a row leads with its title, a state is a word in a
// tag, and ids, hashes and codes sit under "Technical details".
import type { Metadata } from 'next';
import {
  AI_CONSENT_DEFAULT_CEILING_USD, AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, ORGANISE_RUN_JOB_KIND, type AiConsentsResponse,
  type AiConsentView, type AiOrganiseScope,
  type AiPreviewResponse, type AiStatusResponse, type AiTier, type AiUsageResponse, type FolderView, type ImportBatchView, type JobView,
  type MeResponse, type MyAiAllowanceResponse, type OrganiseRunEstimate, type OrganiseRunFrom, type OrganiseRunResult, type ProjectView,
  type SourceDetail, type SourceView, type SuggestionsResponse,
} from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { JobWatcher } from '@/components/JobWatcher';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { allowanceLine } from '@/lib/ai-allowance';
import {
  consentModelsWords, consentsCovering, consentTimeWords, consentUseWords, expiryChoices, organiseAgainHref, organiseAgainOffers, pickConsent,
  startingMode, type AskMode,
} from '@/lib/ai-consent';
import { AI_TIERS, capWarning, comparedWords, formatUsd, leftOf, pricesAsOf, providerLabel, tierLabel } from '@/lib/ai-spending';
import { apiTry, query, type Problem } from '@/lib/api';
import { filesHref, folderLine, pathText } from '@/lib/files';
import { formatTime } from '@/lib/format';
import { meTry } from '@/lib/me';
import {
  aiConsentModeTerms, aiConsentRenewalTerms, aiConsentSubjectTerms, aiOrganiseScopeTerms, aiTaskTerms, aiTierTerms, browseViewTerms, codeTitle,
  labelOf, organiseRunOutcomeTerms,
} from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { withdrawConsentAction } from '../../settings/ai/actions';
import { previewOrganiseAction, startRunAction, stopRunAction } from './actions';
import {
  approvalOf, choiceOf, explainOrganiseCode, fromParam, isId, listWords, mayStop, modelWords, organiseHref, ORGANISE_SCOPES, outcomeTone, parseFrom,
  passagesWords, requestWords, RUN_TITLES_READ, runPhase, runProgressWords, runResultOf, runSourceName, runStateWords, scopeLabel, sentHref,
  stopWords, vocabularyWords, type OnceApproval,
} from './logic';
import styles from './organise.module.css';
import { OrganiseSendForm } from './OrganiseSendForm';

export const metadata: Metadata = { title: 'Organise with AI' };

const TASK = 'organise' as const;
/** ADR-0021 §8: the vocabulary goes with the passages; never-send withholds names whatever an approval says. */
const VOCABULARY_NOTE =
  'Up to 500 labels and 200 projects and folders of this workspace go with the passages, the most used first; never a name withheld as never send to AI.';
/** The known providers' names, for a provider named in the page's address (the preview action puts it there). */
const providerNamed = (value: string | undefined): string => (value === 'anthropic' || value === 'openai' ? providerLabel(value) : '');

export default async function OrganisePage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const run = first(sp.run);
  const sourceParam = first(sp.source);
  const from = isId(sourceParam) ? null : parseFrom(first(sp.from));
  if (run !== undefined) return <RunPage runId={run} sourceParam={sourceParam} from={from} stopped={!!first(sp.stopped)} />;
  if (from) return <ListPage from={from} sp={sp} />;
  if (!isId(sourceParam)) return <NoSource />;

  const [detail, me] = await Promise.all([apiTry<SourceDetail>(`/v1/sources/${encodeURIComponent(sourceParam)}`), meTry()]);
  if (!detail.ok) {
    return (
      <section>
        <h1>Organise with AI</h1>
        <ProblemNotice problem={detail.problem} title="The source could not be loaded." />
        <p>
          <a href="/files">Back to Files and folders</a>
        </p>
      </section>
    );
  }
  const source = detail.data;
  const back = `/sources/${encodeURIComponent(source.id)}`;
  const header = (
    <>
      <p className="crumbs">
        <a href="/files">Files and folders</a> / <a href={back}>{source.title}</a>
      </p>
      <h1>Organise with AI</h1>
      <p className="lede">
        An AI reads this source and suggests how to organise it: a project and a folder, topics, tags and mentions, each quoting
        the passage it rests on. Every suggestion waits for a person to confirm or reject it: nothing is labelled, created or filed
        until then. You see what may be sent, and what it may cost, before anything is sent.
      </p>
    </>
  );

  if (!source.aiAllowed) {
    return (
      <section>
        {header}
        <div className="notice warn" role="status" data-testid="organise-unavailable" data-reason="never_send">
          <strong>AI is unavailable for this source.</strong> It is marked <em>Never send to AI</em>, so nothing from it is ever sent to
          an AI provider, whatever an approval says. POII refuses it on the server, whatever any page offers.
          <div className="hint">Labelling and filing by hand work as usual.</div>
        </div>
        <p>
          <a href={back}>Back to the source</a>
        </p>
      </section>
    );
  }
  if (!me.ok || !me.data.aiEnabled) {
    return (
      <section>
        {header}
        <div className="notice" role="status" data-testid="organise-unavailable" data-reason="off">
          <strong>AI is off on this POII instance.</strong> Labelling and filing by hand work without it. The person who runs POII can
          switch it on, with an Anthropic or OpenAI key.
        </div>
        {/* The setting's name is for the person who runs POII, under "Technical details" (ADR-0023 §6), as on Check before it is sent. */}
        <TechnicalDetails rows={[['The setting that switches AI on', 'POII_AI_ENABLED=true']]} testId="organise-off-technical" />
        {!me.ok ? <ProblemNotice problem={me.problem} title="Whether AI is on could not be checked." /> : null}
        <p>
          <a href={back}>Back to the source</a>
        </p>
      </section>
    );
  }

  const previewId = first(sp.preview);
  const [status, usage, consents, preview] = await Promise.all([
    apiTry<AiStatusResponse>('/v1/ai/status'),
    apiTry<AiUsageResponse>('/v1/ai/usage'),
    apiTry<AiConsentsResponse>('/v1/ai/consents'),
    isId(previewId) ? apiTry<AiPreviewResponse>(`/v1/ai/previews/${encodeURIComponent(previewId)}`) : Promise.resolve(null),
  ]);
  const ctx: Context = {
    source,
    status: status.ok ? status.data : null,
    usage: usage.ok ? usage.data : null,
    taskTier: (status.ok ? status.data.tasks.find(t => t.task === TASK)?.tier : undefined) ?? 'small',
    maySpend: me.data.allowed?.includes('ai_execute') ?? false,
    mayTop: me.data.allowed?.includes('ai_top_tier') ?? false,
    allowance: await allowanceOf(me.data),
  };
  const target: Target = { sourceId: source.id, title: source.title };
  // ADR-0019 §1, ADR-0021 §8: the approvals of this person in force that name organising, an approval of this source first
  // and then a standing one; the page starts with it. `approval=` asks for the form of "Ask once" instead.
  const actorId = me.data.actor.id;
  const list = consents.ok ? consents.data.consents : [];
  const covering = consentsCovering(list, actorId, source.id, TASK);
  const once = pickConsent(covering.once, ctx.status?.defaultProvider ?? null);
  const standing = pickConsent(covering.standing, ctx.status?.defaultProvider ?? null);
  const approval = approvalOf(first(sp.approval));
  const mode: AskMode = startingMode(first(sp.mode), { once: approval ? null : once, standing }, !!preview);
  const under = mode === 'once' && !approval ? once : mode === 'standing' ? standing : null;
  const modes: Array<{ mode: AskMode; meaning: string }> = [
    { mode: 'every_request', meaning: 'POII shows exactly what it would send for one part of this source, and sends nothing until you press Send.' },
    {
      mode: 'once',
      meaning: once
        ? 'Your approval for this source names organising: start a run under it. Or approve one run with its own limit and end.'
        : 'You approve one run of this source, or this source for a while, with its own spending limit and end. POII then sends every part without asking again.',
    },
    ...(standing ? [{ mode: 'standing' as const, meaning: 'Your standing approval for the whole workspace names organising: start a run under it.' }] : []),
  ];
  const query = choiceOf({ provider: first(sp.provider), tier: first(sp.tier), scope: first(sp.scope) });

  return (
    <section>
      {header}
      <UsageTable ctx={ctx} problem={usage.ok ? null : usage.problem} />
      {!status.ok ? <ProblemNotice problem={status.problem} title="The models and their prices could not be loaded." /> : null}

      <AskModes modes={modes} mode={mode} target={target} />
      <Notices sp={sp} offers={organiseAgainOffers(list, actorId, source.id)} back={organiseHref({ source: source.id })} />

      {mode === 'every_request' ? (
        <EveryRequest ctx={ctx} previewId={previewId} preview={preview} query={query} />
      ) : under ? (
        <UnderApproval ctx={ctx} target={target} consent={under} />
      ) : (
        <AskOnce
          ctx={ctx}
          target={target}
          canGrant={consents.ok && consents.data.canGrant}
          consentsProblem={consents.ok ? null : consents.problem}
          query={query}
          approval={approval ?? 'run'}
          replaceable={list.filter(c => c.state === 'in_force' && c.grantedByActorId === actorId && c.mode === 'once'
            && c.subject.kind === 'source' && c.subject.id === source.id)}
        />
      )}

      <p className="hint">
        Prefer to do it yourself? <a href={back}>Label and file the source by hand</a>. <a href={organiseHref({ source: source.id })}>Start over</a>.
      </p>
    </section>
  );
}

/** The models, prices and limits a choice is made with: the same for one source and for a list. */
type Limits = {
  status: AiStatusResponse | null;
  usage: AiUsageResponse | null;
  /** Organising's own tier (ADR-0018: Quick unless the owner set another). */
  taskTier: AiTier;
  /** May spend on AI (`ai_execute`: the owner, or an approver the owner allowed AI, ADR-0022): every send and run needs it. */
  maySpend: boolean;
  /** May choose Most capable (`ai_top_tier`, ADR-0022 §4). */
  mayTop: boolean;
  /** An approver's own AI allowance (ADR-0022), with their daily limits; null for anyone else. */
  allowance: MyAiAllowanceResponse['allowance'];
};

type Context = Limits & { source: SourceDetail };

/** ADR-0022: an approver's own daily limit applies too; the API answers null for anyone else, so only they ask. */
async function allowanceOf(me: MeResponse): Promise<MyAiAllowanceResponse['allowance']> {
  if (me.role !== 'approver') return null;
  const mine = await apiTry<MyAiAllowanceResponse>('/v1/ai/allowance');
  return mine.ok ? mine.data.allowance : null;
}

/** What a run organises: one source (`?source=`), or a list the API fixes when the run starts (`?from=`). */
type Target = { sourceId: string; from?: undefined; title: string } | { sourceId?: undefined; from: OrganiseRunFrom; title: string };

/** The page's query for what it organises. */
const targetQuery = (target: Target) => (target.from ? { from: fromParam(target.from) } : { source: target.sourceId });

/** The hidden field that names what a form organises: `source` in the page's own address (`get`), else `sourceId`. */
function TargetField({ target, get = false }: { target: Target; get?: boolean }) {
  return target.from ? (
    <input type="hidden" name="from" value={fromParam(target.from)} />
  ) : (
    <input type="hidden" name={get ? 'source' : 'sourceId'} value={target.sourceId} />
  );
}

/** "How POII asks": one link per mode offered, the one in use marked. */
function AskModes({ modes, mode, target }: { modes: Array<{ mode: AskMode; meaning: string }>; mode: AskMode; target: Target }) {
  return (
    <section aria-labelledby="organise-ask-heading" data-testid="organise-ask" data-mode={mode}>
      <h2 id="organise-ask-heading">How POII asks</h2>
      <ul className={styles.modes}>
        {modes.map(m => (
          <li key={m.mode}>
            <a
              className={styles.mode}
              href={organiseHref({ ...targetQuery(target), mode: m.mode })}
              aria-current={m.mode === mode ? 'true' : undefined}
              data-mode={m.mode}
              data-testid="organise-ask-mode"
              title={codeTitle(aiConsentModeTerms, m.mode)}
            >
              <span className={styles.modeName}>{labelOf(aiConsentModeTerms, m.mode)}</span>
              <span className={styles.modeMeaning}>{m.meaning}</span>
            </a>
          </li>
        ))}
      </ul>
      {target.from ? (
        <p className="hint" data-testid="organise-list-every-request">
          Asking every time is for one source at a time: open a source and choose &ldquo;Suggest labels and folders&rdquo; there to see
          exactly what one request would send before it goes.
        </p>
      ) : null}
      <p className="hint">
        An approval lets POII send and spend within its scope. It confirms nothing: every suggestion waits for a person to confirm or
        reject it. Material marked never send to AI is never sent, whatever an approval says. <a href="/settings/ai#approvals">Your AI approvals</a>.
      </p>
    </section>
  );
}

/**
 * After approving again with organising added, and after a withdrawal; and each approval of this person in force that
 * does not name organising, with "Approve again with organising added" (ADR-0021 §8: an approval covers only the tasks
 * it names, and never one added after it was given).
 */
function Notices({ sp, offers, back }: { sp: Awaited<SearchParams>; offers: AiConsentView[]; back: string }) {
  return (
    <>
      {first(sp.approved) === 'again' ? (
        <p className="notice ok" role="status" id="approved-again" data-testid="organise-approved-again">
          Approved again with organising added. The earlier approval is replaced and stays listed with what it spent. Organising still
          starts only when you ask for it, and every suggestion waits for a person.
        </p>
      ) : null}
      {first(sp.withdrawn) ? (
        <p className="notice ok" role="status" data-testid="organise-withdrawn">
          Your approval is withdrawn. POII asks again from the next request; a request already on its way finishes and is counted.
        </p>
      ) : null}
      {offers.length ? (
        <ul className="plain" data-testid="organise-again-offers">
          {offers.map(c => (
            <li key={c.id} className="notice" data-testid="organise-again-offer" data-consent={c.id} data-mode={c.mode}>
              Your approval ({labelOf(aiConsentModeTerms, c.mode)}, {c.mode === 'standing' ? 'whole workspace' : 'this source'},{' '}
              {providerLabel(c.provider)}) names {consentModelsWords(c.tasks)}, not organising, so it does not cover organising.{' '}
              <a href={organiseAgainHref(c.id, back)}>Approve again with organising added</a>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** Where a list comes from, named for people: its name, what it holds, and the page that shows it. */
type Place = { name: string; holds: string; href: string; up: { text: string; href: string } };

const FILES_UP = { text: 'Files and folders', href: '/files' };

/** Names the list of `?from=` from the API; a list that cannot be read is still named by its kind. */
async function placeOf(from: OrganiseRunFrom): Promise<Place> {
  if (from.kind === 'view') {
    return { name: labelOf(browseViewTerms, from.view), holds: 'the sources this saved view shows', href: filesHref({ view: from.view }), up: FILES_UP };
  }
  if (from.kind === 'import_batch') {
    const batch = await apiTry<ImportBatchView>(`/v1/import-batches/${encodeURIComponent(from.id)}`);
    return {
      name: batch.ok && batch.data.uploads.length ? batch.data.uploads.map(u => u.fileName).join(', ') : 'An import batch',
      holds: 'the sources this import brought in',
      href: `/imports/library/${encodeURIComponent(from.id)}`,
      up: { text: 'Import library', href: '/imports/library' },
    };
  }
  const projects = await apiTry<ProjectView[]>('/v1/projects');
  const list = projects.ok ? projects.data : [];
  if (from.kind === 'project') {
    return {
      name: list.find(p => p.id === from.id)?.name ?? 'A project',
      holds: 'everything filed in this project, its folders included',
      href: filesHref({ project: from.id }),
      up: FILES_UP,
    };
  }
  const folders = await Promise.all(list.map(p => apiTry<FolderView[]>(`/v1/projects/${encodeURIComponent(p.id)}/folders`)));
  const at = list.findIndex((_, i) => folders[i]?.ok && folders[i].data.some(f => f.id === from.id));
  const inProject = at >= 0 && folders[at]?.ok ? folders[at].data : [];
  return {
    name: at >= 0 ? pathText([list[at]!.name, ...folderLine(inProject, from.id).map(f => f.name)]) : 'A folder',
    holds: 'everything filed in this folder and in the folders inside it',
    href: at >= 0 ? filesHref({ project: list[at]!.id, folder: from.id }) : '/files',
    up: FILES_UP,
  };
}

/**
 * ADR-0021 §8, §9: a run over a list (`?from=`): "Ask once" approves this run, with the list fixed when it starts; a
 * standing approval in force that names organising starts it instead. The API fixes the list, leaves out never-send
 * sources and says so, and takes at most 200 sources a run.
 */
async function ListPage({ from, sp }: { from: OrganiseRunFrom; sp: Awaited<SearchParams> }) {
  const [place, me] = await Promise.all([placeOf(from), meTry()]);
  const target: Target = { from, title: place.name };
  const header = (
    <>
      <p className="crumbs">
        <a href={place.up.href}>{place.up.text}</a> / <a href={place.href}>{place.name}</a>
      </p>
      <h1>Organise with AI</h1>
      <p className="lede">
        An AI reads each source on this list and suggests how to organise it: a project and a folder, topics, tags and mentions, each
        quoting the passage it rests on. Every suggestion waits for a person to confirm or reject it: nothing is labelled, created or
        filed until then. You see what the run may send, and what it may cost, before anything is sent.
      </p>
      <p data-testid="organise-list" data-from={fromParam(from)}>
        The list: <a href={place.href}>{place.name}</a>, {place.holds}. It is fixed when the run starts; sources marked never send to
        AI are left out.
      </p>
    </>
  );
  if (!me.ok || !me.data.aiEnabled) {
    return (
      <section>
        {header}
        <div className="notice" role="status" data-testid="organise-unavailable" data-reason="off">
          <strong>AI is off on this POII instance.</strong> Labelling and filing by hand work without it. To switch it on, the person who
          runs POII sets <span className="mono">POII_AI_ENABLED=true</span> and an Anthropic or OpenAI key.
        </div>
        {!me.ok ? <ProblemNotice problem={me.problem} title="Whether AI is on could not be checked." /> : null}
        <p>
          <a href={place.href}>Back to {place.name}</a>
        </p>
      </section>
    );
  }

  const [status, usage, consents, allowance] = await Promise.all([
    apiTry<AiStatusResponse>('/v1/ai/status'),
    apiTry<AiUsageResponse>('/v1/ai/usage'),
    apiTry<AiConsentsResponse>('/v1/ai/consents'),
    allowanceOf(me.data),
  ]);
  const ctx: Limits = {
    status: status.ok ? status.data : null,
    usage: usage.ok ? usage.data : null,
    taskTier: (status.ok ? status.data.tasks.find(t => t.task === TASK)?.tier : undefined) ?? 'small',
    maySpend: me.data.allowed?.includes('ai_execute') ?? false,
    mayTop: me.data.allowed?.includes('ai_top_tier') ?? false,
    allowance,
  };
  // Only a standing approval covers a list (ADR-0021 §8); a `once` approval of one source never does.
  const covering = consents.ok ? consentsCovering(consents.data.consents, me.data.actor.id, '', TASK) : { once: [], standing: [] };
  const standing = pickConsent(covering.standing, ctx.status?.defaultProvider ?? null);
  const asked = first(sp.mode);
  const mode: AskMode = standing && asked !== 'once' ? 'standing' : 'once';
  const offers = consents.ok ? organiseAgainOffers(consents.data.consents, me.data.actor.id, null) : [];
  const modes: Array<{ mode: AskMode; meaning: string }> = [
    { mode: 'once', meaning: 'You approve one run for these sources, with its own spending limit and end. POII then sends every part of each source without asking again.' },
    ...(standing ? [{ mode: 'standing' as const, meaning: 'Your standing approval for the whole workspace names organising: start a run under it.' }] : []),
  ];

  return (
    <section>
      {header}
      <UsageTable ctx={ctx} problem={usage.ok ? null : usage.problem} />
      {!status.ok ? <ProblemNotice problem={status.problem} title="The models and their prices could not be loaded." /> : null}
      <AskModes modes={modes} mode={mode} target={target} />
      <Notices sp={sp} offers={offers} back={organiseHref({ from: fromParam(from) })} />
      {mode === 'standing' && standing ? (
        <UnderApproval ctx={ctx} target={target} consent={standing} />
      ) : (
        <AskOnce
          ctx={ctx}
          target={target}
          canGrant={consents.ok && consents.data.canGrant}
          consentsProblem={consents.ok ? null : consents.problem}
          query={choiceOf({ provider: first(sp.provider), tier: first(sp.tier), scope: first(sp.scope) })}
          approval="run"
          replaceable={[]}
        />
      )}
      <p className="hint">
        Prefer to do it yourself? <a href={place.href}>Label and file them by hand</a>. <a href={organiseHref(targetQuery(target))}>Start over</a>.
      </p>
    </section>
  );
}

type Choice = ReturnType<typeof choiceOf>;

/** Without a source: where to start. */
function NoSource() {
  return (
    <section>
      <h1>Organise with AI</h1>
      <p className="lede">
        An AI reads one source and suggests how to organise it: a project and a folder, topics, tags and mentions. Every suggestion waits
        for a person to confirm or reject it.
      </p>
      <p className="notice" role="status" data-testid="organise-no-source">
        Choose the source to organise first: open it from <a href="/files">Files and folders</a>.
      </p>
    </section>
  );
}

/** What is left today and this month with one provider: "$1.98 of $2.00 today, $19.50 of $20.00 this month". */
function leftWords(usage: AiUsageResponse | null, provider: string): string | null {
  const used = usage?.providers.find(u => u.provider === provider);
  return used ? `${leftOf(used.daily.remainingUsd, used.daily.capUsd)} today, ${leftOf(used.remainingUsd, used.capUsd)} this month` : null;
}

/** The provider to use: the one asked for when it is set up, else the default, else the first set up. */
function providerOf(ctx: Limits, asked: string | undefined) {
  const providers = ctx.status?.providers.filter(p => p.configured) ?? [];
  return providers.find(p => p.provider === asked) ?? providers.find(p => p.provider === ctx.status?.defaultProvider) ?? providers[0] ?? null;
}

/** The spending limits of each provider, today and this month (ADR-0015 §11). */
function UsageTable({ ctx, problem }: { ctx: Limits; problem: Problem | null }) {
  if (!ctx.usage) return problem ? <ProblemNotice problem={problem} title="Usage could not be loaded." /> : null;
  return (
    <>
      <h2 id="organise-usage-heading">Spending limits (today and {ctx.usage.month}, UTC)</h2>
      <div className="table-wrap" role="region" aria-labelledby="organise-usage-heading" tabIndex={0}>
        <table data-testid="organise-usage">
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col">Left today</th>
              <th scope="col">Left this month</th>
            </tr>
          </thead>
          <tbody>
            {ctx.usage.providers.map(u => (
              <tr key={u.provider} data-provider={u.provider}>
                <th scope="row">{providerLabel(u.provider)}</th>
                <td data-period="daily">{leftOf(u.daily.remainingUsd, u.daily.capUsd)}</td>
                <td data-period="monthly">{leftOf(u.remainingUsd, u.capUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {ctx.allowance ? (
        <p data-testid="organise-own-limit" data-code={ctx.allowance.state}>
          Your AI allowance: {allowanceLine(ctx.allowance)}. Your own daily limit and the limits above both apply: the first one reached stops.
        </p>
      ) : null}
      <p className="hint">
        Today starts again at {formatTime(ctx.usage.dayResetsAt)}. <a href="/settings/ai">AI spending</a> shows every limit, the models
        and their prices, and what organising cost per 100 conversations.
      </p>
    </>
  );
}

/** The model choices for organising: the usual one named; Most capable only for someone allowed it (ADR-0022 §4). */
function TierOptions({ ctx, usable }: { ctx: Limits; usable: (tier: AiTier) => boolean }) {
  return (
    <>
      {AI_TIERS.map(tier => (
        <option key={tier} value={tier} disabled={!usable(tier) || (tier === 'top' && !ctx.mayTop)} title={codeTitle(aiTierTerms, tier)}>
          {`${tierLabel(tier)}${tier === ctx.taskTier ? ' (the usual for organising)' : ''}${
            !usable(tier) ? ' (not set up)' : tier === 'top' && !ctx.mayTop ? ' (only someone allowed Most capable)' : ''
          }`}
        </option>
      ))}
    </>
  );
}

function ScopeField({ id, value }: { id: string; value: AiOrganiseScope }) {
  return (
    <>
      <label htmlFor={id}>What to send</label>
      <select id={id} name="scope" defaultValue={value} aria-describedby={`${id}-hint`}>
        {ORGANISE_SCOPES.map(scope => (
          <option key={scope} value={scope} title={codeTitle(aiOrganiseScopeTerms, scope)}>
            {scopeLabel(scope)}
          </option>
        ))}
      </select>
      <p className="hint" id={`${id}-hint`}>
        {ORGANISE_SCOPES.map(scope => `${scopeLabel(scope)}: ${aiOrganiseScopeTerms[scope].meaning}`).join(' ')}
      </p>
    </>
  );
}

/** "Ask every time": choose, see the preview of one part, then Send. */
function EveryRequest({ ctx, previewId, preview, query }: {
  ctx: Context;
  previewId: string | undefined;
  preview: { ok: true; data: AiPreviewResponse } | { ok: false; problem: Problem } | null;
  query: Choice;
}) {
  const { source } = ctx;
  const providers = ctx.status?.providers.filter(p => p.configured) ?? [];
  const usable = (tier: AiTier) => !ctx.status || providers.some(p => p.tiers.some(t => t.tier === tier && t.available));
  const shown = preview?.ok ? preview.data : null;
  const organise = shown?.organise ?? null;
  const tier = shown?.tier ?? (query.tier && usable(query.tier) ? query.tier : ctx.taskTier);
  const matching = !!shown && !!organise && shown.sourceId === source.id;
  // A preview is read again after Send: once sent it is `preview_used`. Its Send form stays in its place, so the reply
  // shows there without JavaScript too (the form posts and the page is drawn again with the reply).
  const used = !!preview && !preview.ok && preview.problem.code === 'preview_used' && isId(previewId);
  return (
    <>
      <h2>1. Choose what to send</h2>
      <ActionForm action={previewOrganiseAction} aria-label="Prepare the preview" className="card stack" testId="organise-preview-form">
        <input type="hidden" name="sourceId" value={source.id} />
        <label htmlFor="organise-provider">AI provider</label>
        <select id="organise-provider" name="provider" defaultValue={shown?.provider ?? providerOf(ctx, query.provider)?.provider ?? ''}>
          {providers.map(p => (
            <option key={p.provider} value={p.provider}>
              {providerLabel(p.provider)}
            </option>
          ))}
        </select>
        <label htmlFor="organise-tier">Model</label>
        <select id="organise-tier" name="tier" defaultValue={tier} data-testid="organise-tier-choice">
          <TierOptions ctx={ctx} usable={usable} />
        </select>
        <ScopeField id="organise-scope" value={organise?.scope ?? query.scope ?? 'new'} />
        <p className="hint">
          A long source is sent in parts, one request each; the preview shows the first. Names marked never send to AI, and everything
          attached to never-send material, are never sent.
        </p>
        <SubmitButton>Prepare preview</SubmitButton>
      </ActionForm>

      {preview && !preview.ok && !used ? <ProblemNotice problem={{ ...preview.problem, message: explainOrganiseCode(preview.problem.code) ?? preview.problem.message }} title="That preview cannot be shown." /> : null}
      {shown && (shown.sourceId !== source.id || !organise) ? (
        <p className="notice danger" role="alert" data-testid="organise-preview-mismatch">
          That preview is not an organising request of this source, so it is not shown here. <a href={organiseHref({ source: source.id })}>Start over</a>.
        </p>
      ) : null}
      {matching || used ? (
        <section data-testid="organise-preview" aria-labelledby="organise-preview">
          {shown && organise && matching ? (
            <>
          <h2 id="organise-preview" tabIndex={-1}>
            2. Exactly the text that will be sent
          </h2>
          <p className="hint">
            The request carries this text plus a fixed output schema, the model name and the output-token limit, and no other text.
          </p>
          <dl className="meta">
            <div>
              <dt>Task</dt>
              <dd data-code={shown.task} title={codeTitle(aiTaskTerms, shown.task)}>
                {labelOf(aiTaskTerms, shown.task)}
              </dd>
            </div>
            <div>
              <dt>Provider and model</dt>
              <dd data-testid="organise-preview-model" data-tier={shown.tier}>
                {modelWords(shown.provider, shown.tier, shown.model)}
                {shown.tier !== shown.defaultTier ? <span className="hint"> (chosen; the usual is {tierLabel(shown.defaultTier)})</span> : null}
              </dd>
            </div>
            <div>
              <dt>What is sent</dt>
              <dd data-testid="organise-preview-part" data-code={organise.scope} data-part={organise.part} data-parts={organise.parts}>
                {scopeLabel(organise.scope)} · part {organise.part} of {organise.parts}
              </dd>
            </div>
            <div>
              <dt>Passages</dt>
              <dd data-testid="organise-preview-passages">{passagesWords(organise.passages)}</dd>
            </div>
            <div>
              <dt>Names it may use</dt>
              <dd>
                <span data-testid="organise-preview-names">{vocabularyWords(organise.vocabulary).join('; ')}</span>
                <span className="hint"> {VOCABULARY_NOTE}</span>
              </dd>
            </div>
            <div>
              <dt>Estimated cost (upper bound)</dt>
              <dd data-testid="organise-estimate">
                {formatUsd(shown.estimatedCostUsd)} · about {shown.inputTokensEstimate} input tokens, at most {shown.maxOutputTokens} output tokens ·{' '}
                {pricesAsOf(shown.priceVersion)}
              </dd>
            </div>
            {comparedWords(shown.estimatedCostUsd, shown.comparedToDefault) ? (
              <div>
                <dt>Against the usual model</dt>
                <dd>{comparedWords(shown.estimatedCostUsd, shown.comparedToDefault)}</dd>
              </div>
            ) : null}
            <div>
              <dt>Left today</dt>
              <dd>{leftOf(shown.remainingDailyCapUsd, shown.dailyCapUsd)}</dd>
            </div>
            <div>
              <dt>Left this month</dt>
              <dd>{leftOf(shown.remainingCapUsd, shown.monthlyCapUsd)}</dd>
            </div>
            <div>
              <dt>Preview expires</dt>
              <dd>{formatTime(shown.expiresAt)}</dd>
            </div>
          </dl>
          {/* Its own scroll box: focusable and named, so the keyboard can scroll it too. */}
          <pre className="source" data-testid="organise-prompt" role="region" aria-label="The text that will be sent" tabIndex={0}>
            {shown.promptText}
          </pre>
          <details className={styles.technical} data-testid="organise-preview-technical">
            <summary>Technical details</summary>
            <dl className="meta">
              <div>
                <dt>Characters</dt>
                <dd>{shown.promptText.length}</dd>
              </div>
              <div>
                <dt>sha256 of the text</dt>
                <dd className="mono break">{shown.promptSha256}</dd>
              </div>
              <div>
                <dt>Preview</dt>
                <dd className="mono break">{shown.previewId}</dd>
              </div>
              <div>
                <dt>Codes</dt>
                <dd className="mono break">
                  task {shown.task} · tier {shown.tier} · scope {organise.scope}
                </dd>
              </div>
            </dl>
          </details>
            </>
          ) : (
            <h2 id="organise-preview" tabIndex={-1}>
              2. The text that was sent
            </h2>
          )}
          {/* One per preview: the next part's preview starts with its own Send, not the reply before. */}
          <OrganiseSendForm
            key={shown?.previewId ?? previewId}
            previewId={(shown?.previewId ?? previewId)!}
            sourceId={source.id}
            runId={crypto.randomUUID()}
            providerLabel={shown ? providerLabel(shown.provider) : providerNamed(query.provider)}
            blockedBy={shown ? capWarning(shown) : null}
            resetsAt={ctx.usage ? { daily: ctx.usage.dayResetsAt, monthly: ctx.usage.monthResetsAt } : null}
            reuse={shown?.reuse ?? null}
            estimate={shown ? formatUsd(shown.estimatedCostUsd) : null}
            used={used}
          />
        </section>
      ) : null}
    </>
  );
}

/**
 * "Ask once" (ADR-0021 §8, §9, §10): approve one run of this source, or of the list (`?from=`); or (one source) approve
 * this source for organising, an approval to ask once naming organising that later runs of this source use until it
 * ends. The choice (a GET form, so it works without JavaScript), the run's estimate with what it would send, then the
 * approval's own spending limit (for a run, its estimate rounded up to the cent; for this source, USD 1.00 as for any
 * approval to ask once; either unless changed) and its end, and the button that approves and starts. An approval of this
 * source with the same provider that is in force is replaced, and the tasks it names are kept, so approving for
 * organising never drops finding decisions.
 */
async function AskOnce({ ctx, target, canGrant, consentsProblem, query, approval, replaceable }: {
  ctx: Limits;
  target: Target;
  canGrant: boolean;
  consentsProblem: Problem | null;
  query: Choice;
  /** What "Ask once" approves: this run (the usual, and always for a list) or this source. */
  approval: OnceApproval;
  /** The person's approvals of this source in force, which an approval of this source replaces (one source only). */
  replaceable: AiConsentView[];
}) {
  if (consentsProblem) return <ProblemNotice problem={consentsProblem} title="Your approvals could not be loaded, so no run can be approved now." />;
  if (!canGrant || !ctx.maySpend) {
    return (
      <p className="notice" role="status" data-testid="organise-once-not-allowed">
        Only someone who may use AI approves a run: the owner, or an approver the owner allowed AI.
        {target.sourceId ? (
          <>
            {' '}
            <a href={organiseHref({ source: target.sourceId, mode: 'every_request' })}>Ask every time</a> instead: you can still prepare a
            preview and see exactly what would be sent.
          </>
        ) : null}
      </p>
    );
  }
  const providers = ctx.status?.providers.filter(p => p.configured) ?? [];
  const provider = providerOf(ctx, query.provider);
  const usable = (tier: AiTier) => provider?.tiers.find(t => t.tier === tier)?.available ?? false;
  const tier: AiTier = query.tier && usable(query.tier) ? query.tier : ctx.taskTier;
  const scope: AiOrganiseScope = query.scope ?? 'new';
  const chosen = provider?.tiers.find(t => t.tier === tier);
  const estimate = provider && chosen?.available
    ? await apiTry<OrganiseRunEstimate>('/v1/ai/organise/estimate', {
      method: 'POST',
      body: { ...(target.from ? { from: target.from } : { sources: [target.sourceId] }), provider: provider.provider, tier, scope },
    })
    : null;
  const perRequest = chosen?.perRequestMaxUsdByTask?.[TASK] ?? null;
  const left = provider ? ctx.usage?.providers.find(u => u.provider === provider.provider) : undefined;
  const over = estimate?.ok && left
    ? capWarning({ estimatedCostUsd: estimate.data.estimatedCostUsd, remainingCapUsd: left.remainingUsd, remainingDailyCapUsd: left.daily.remainingUsd })
    : null;
  // A new key for every drawing of the form: pressing twice starts one run.
  const runKey = crypto.randomUUID();
  const drawnAt = new Date().toISOString();
  const expiry = expiryChoices('once', AI_CONSENT_EXPIRY_HOURS);
  const ofSource = approval === 'source' && !!target.sourceId;
  const subjectCode = ofSource ? 'source' : 'run';
  // The approval of this source this one replaces (same provider), and what it names that is kept.
  const replaced = ofSource && provider ? replaceable.find(c => c.provider === provider.provider) ?? null : null;
  const kept = replaced ? replaced.tasks.filter(t => !(t.task === TASK && t.tier === tier)) : [];
  const sourceCeiling = AI_CONSENT_DEFAULT_CEILING_USD.once ?? 1;

  return (
    <section data-testid="organise-once" data-approval={subjectCode} aria-labelledby="ask-once">
      <h2 id="ask-once">1. What you approve</h2>
      {ofSource ? (
        <p>
          With &ldquo;Ask once&rdquo; for this source you approve organising this source until the approval ends or you withdraw it: this
          run starts now, and a later run of this source starts under the same approval without asking again, within its spending
          limit. Each run sends only when you ask for it. The approval confirms nothing: every suggestion waits for a person to confirm
          or reject it.
        </p>
      ) : (
        <p>
          With &ldquo;Ask once&rdquo; you approve one run that organises {target.from ? 'these sources' : 'this source'}: POII sends every
          part of what you chose, one request at a time, without asking again, and stops at the approval&apos;s spending limit, at its
          end, or when you press Stop. The approval ends with the run. It confirms nothing: every suggestion waits for a person to
          confirm or reject it.
        </p>
      )}
      {provider ? (
        <form method="get" action="/ai/organise" className={styles.choose} aria-label="Choose the provider, the model and what to send">
          <TargetField target={target} get />
          <input type="hidden" name="mode" value="once" />
          {target.sourceId ? (
            <div>
              <label htmlFor="once-approval">What you approve</label>
              <select id="once-approval" name="approval" defaultValue={subjectCode} data-testid="organise-once-approval">
                <option value="run" title={codeTitle(aiConsentSubjectTerms, 'run')}>
                  This run only (it ends with the run)
                </option>
                <option value="source" title={codeTitle(aiConsentSubjectTerms, 'source')}>
                  This source (later runs too, until it ends)
                </option>
              </select>
            </div>
          ) : null}
          <div>
            <label htmlFor="once-provider">AI provider</label>
            <select id="once-provider" name="provider" defaultValue={provider.provider}>
              {providers.map(p => (
                <option key={p.provider} value={p.provider}>
                  {providerLabel(p.provider)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="once-tier">Model</label>
            <select id="once-tier" name="tier" defaultValue={tier}>
              <TierOptions ctx={ctx} usable={usable} />
            </select>
          </div>
          <div>
            <label htmlFor="once-scope">What to send</label>
            <select id="once-scope" name="scope" defaultValue={scope}>
              {ORGANISE_SCOPES.map(s => (
                <option key={s} value={s} title={codeTitle(aiOrganiseScopeTerms, s)}>
                  {scopeLabel(s)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <button type="submit" className="secondary">
              Show this choice
            </button>
          </div>
        </form>
      ) : null}
      {!provider || !chosen?.available ? (
        <p className="notice warn" role="status" data-testid="organise-once-unavailable">
          {provider ? `${tierLabel(tier)} is not set up for ${providerLabel(provider.provider)} on this POII.` : 'No AI provider is set up on this POII.'}{' '}
          Choose another model or provider, or ask the owner to set one up.
        </p>
      ) : estimate && !estimate.ok ? (
        <>
          <ProblemNotice
            problem={{ ...estimate.problem, message: explainOrganiseCode(estimate.problem.code) ?? estimate.problem.message }}
            title="No run can be approved for this choice."
          />
          {estimate.problem.code === 'nothing_new' && scope === 'new' ? (
            <p>
              <a href={organiseHref({ ...targetQuery(target), mode: 'once', provider: provider.provider, tier, scope: 'all' })}>Choose everything again</a>
            </p>
          ) : null}
        </>
      ) : estimate?.ok ? (
        <>
          <dl className="meta" data-testid="organise-once-scope">
            <div>
              <dt>What you approve</dt>
              <dd data-code={subjectCode} title={codeTitle(aiConsentSubjectTerms, subjectCode)} data-testid="organise-once-subject">
                {labelOf(aiConsentSubjectTerms, subjectCode)}: {aiConsentSubjectTerms[subjectCode].meaning}
              </dd>
            </div>
            {target.from ? (
              <div>
                <dt>Sources</dt>
                <dd data-testid="organise-once-sources" data-count={estimate.data.sourceIds.length}>
                  {target.title}: {listWords(estimate.data)}
                </dd>
              </div>
            ) : (
              <div>
                <dt>Source</dt>
                <dd>{target.title}</dd>
              </div>
            )}
            <div>
              <dt>Task</dt>
              <dd data-code={TASK} title={codeTitle(aiTaskTerms, TASK)}>{labelOf(aiTaskTerms, TASK)}</dd>
            </div>
            <div>
              <dt>What is sent</dt>
              <dd data-code={estimate.data.scope}>{scopeLabel(estimate.data.scope)}</dd>
            </div>
            <div>
              <dt>Provider and model</dt>
              <dd data-testid="organise-once-model" data-tier={estimate.data.tier}>
                {modelWords(estimate.data.provider, estimate.data.tier, estimate.data.model)}
              </dd>
            </div>
            <div>
              <dt>Requests</dt>
              <dd data-testid="organise-once-requests">
                {`${estimate.data.requests} (${
                  target.from ? 'one for each part of each source' : estimate.data.requests === 1 ? 'the source fits in one' : 'one for each part of the source'
                })`}
              </dd>
            </div>
            <div>
              <dt>Estimated cost of the run (upper bound)</dt>
              <dd data-testid="organise-once-estimate">
                {formatUsd(estimate.data.estimatedCostUsd)}
                {ctx.status ? ` · ${pricesAsOf(ctx.status.priceVersion)}` : ''}
              </dd>
            </div>
            <div>
              <dt>The most one request can cost</dt>
              <dd>{perRequest !== null ? formatUsd(perRequest) : 'not known'}</dd>
            </div>
            <div>
              <dt>Names it may use</dt>
              <dd>
                <span data-testid="organise-once-names">{vocabularyWords(estimate.data.vocabulary).join('; ')}</span>
                <span className="hint"> {VOCABULARY_NOTE}</span>
              </dd>
            </div>
            <div>
              <dt>Left today and this month</dt>
              <dd data-testid="organise-once-left">{leftWords(ctx.usage, provider.provider) ?? '—'}</dd>
            </div>
          </dl>
          {over ? (
            <p className="notice warn" role="status" data-testid="organise-once-over" data-period={over}>
              The run&apos;s estimate is more than what is left of {over === 'daily' ? 'today’s' : 'this month’s'} limit with{' '}
              {providerLabel(provider.provider)}. The run sends until the limit is reached, then stops: what it has not reached is not sent.
            </p>
          ) : null}
          <h2>2. Approve and start</h2>
          {ofSource ? (
            <ActionForm action={startRunAction} aria-label="Approve for this source and start organising" className="card stack" testId="organise-approve-source-form">
              <input type="hidden" name="intent" value="source" />
              <input type="hidden" name="runKey" value={runKey} />
              <input type="hidden" name="drawnAt" value={drawnAt} />
              <TargetField target={target} />
              <input type="hidden" name="provider" value={estimate.data.provider} />
              <input type="hidden" name="task" value={TASK} />
              <input type="hidden" name="tier" value={estimate.data.tier} />
              <input type="hidden" name="scope" value={estimate.data.scope} />
              {replaced ? <input type="hidden" name="replaces" value={replaced.id} /> : null}
              {kept.map(t => (
                <input key={`${t.task}:${t.tier}`} type="hidden" name="taskTier" value={`${t.task}:${t.tier}`} />
              ))}
              {replaced ? (
                <p className="hint" data-testid="organise-approve-replaces">
                  This replaces your approval for this source with {providerLabel(replaced.provider)}
                  {kept.length ? ` and keeps what it names: ${consentModelsWords(kept)}` : ''}. The approval it replaces stays listed with
                  what it spent.
                </p>
              ) : null}
              <label htmlFor="once-ceiling">This approval&apos;s spending limit (USD)</label>
              <input id="once-ceiling" name="ceiling" inputMode="decimal" defaultValue={sourceCeiling.toFixed(2)} aria-describedby="once-ceiling-hint" />
              <p className="hint" id="once-ceiling-hint">
                Every run under this approval stops before a request would go over it, counted over all of them. Filled in with{' '}
                {formatUsd(sourceCeiling)}, as for any approval to ask once; at most {formatUsd(AI_CONSENT_MAX_CEILING_USD)}; empty for none.
                The daily and monthly limits still apply.
                {estimate.data.estimatedCostUsd > sourceCeiling
                  ? ` This run's estimate, ${formatUsd(estimate.data.estimatedCostUsd)}, is more than that: raise it, or the run stops at it.`
                  : ''}
              </p>
              <label htmlFor="once-expiry">The approval ends</label>
              <select id="once-expiry" name="expiry" defaultValue={String(expiry.find(c => c.isDefault)?.hours ?? 24)}>
                {expiry.map(c => (
                  <option key={c.hours} value={c.hours}>
                    {`after ${c.label}${c.isDefault ? ' (the usual)' : ''}`}
                  </option>
                ))}
              </select>
              <p className="hint">Withdraw ends it at once, here or on AI spending; Stop ends only the run.</p>
              <SubmitButton>Approve for this source and start organising</SubmitButton>
            </ActionForm>
          ) : (
          <ActionForm action={startRunAction} aria-label="Approve and start organising" className="card stack" testId="organise-approve-form">
            <input type="hidden" name="intent" value="approve" />
            <input type="hidden" name="runKey" value={runKey} />
            <TargetField target={target} />
            <input type="hidden" name="provider" value={estimate.data.provider} />
            <input type="hidden" name="tier" value={estimate.data.tier} />
            <input type="hidden" name="scope" value={estimate.data.scope} />
            <label htmlFor="once-ceiling">This run&apos;s spending limit (USD)</label>
            <input
              id="once-ceiling"
              name="ceiling"
              inputMode="decimal"
              defaultValue={estimate.data.ceilingUsd !== null ? estimate.data.ceilingUsd.toFixed(2) : ''}
              aria-describedby="once-ceiling-hint"
            />
            <p className="hint" id="once-ceiling-hint">
              The run stops before a request would go over it. Filled in with the run&apos;s estimate, rounded up to the cent; at most{' '}
              {formatUsd(AI_CONSENT_MAX_CEILING_USD)}. Left empty, it is the estimate when the run starts. The daily and monthly limits
              still apply.
            </p>
            <label htmlFor="once-expiry">The approval ends</label>
            <select id="once-expiry" name="expiry" defaultValue={String(expiry.find(c => c.isDefault)?.hours ?? 24)}>
              {expiry.map(c => (
                <option key={c.hours} value={c.hours}>
                  {`after ${c.label}${c.isDefault ? ' (the usual)' : ''}`}
                </option>
              ))}
            </select>
            <p className="hint">The approval ends with the run, or at this time if the run is still going; Stop ends it at once.</p>
            <SubmitButton>Approve and start organising</SubmitButton>
          </ActionForm>
          )}
        </>
      ) : null}
    </section>
  );
}

/**
 * An approval in force that names organising (ADR-0019 §5, "each later send"): one line for it (its scope, what it has
 * spent and what is left of its limit, its end, and what is left today and this month), with "Ask every time instead"
 * (one source), "What it was used for", and for an approval of this source (ADR-0021 §8) "Approve one run instead" and
 * "Withdraw"; then "Start organising" under it. A standing approval: "Standing approval"; one of this source: "Ask once".
 */
function UnderApproval({ ctx, target, consent }: { ctx: Limits; target: Target; consent: AiConsentView }) {
  const named = consent.tasks.filter(t => t.task === TASK);
  const left = leftWords(ctx.usage, consent.provider);
  const runKey = crypto.randomUUID();
  const tier = named.some(t => t.tier === ctx.taskTier) ? ctx.taskTier : named[0]?.tier ?? ctx.taskTier;
  const ofSource = consent.subject.kind === 'source' && !!target.sourceId;
  const back = organiseHref(targetQuery(target));
  return (
    <section data-testid={ofSource ? 'organise-under-once' : 'organise-standing'} aria-labelledby="organise-standing-heading">
      <h2 id="organise-standing-heading">Your approval</h2>
      <div className="notice ok" data-testid="organise-consent-line" data-consent={consent.id} data-mode={consent.mode}>
        <p>
          <strong data-code={consent.mode} title={codeTitle(aiConsentModeTerms, consent.mode)}>{labelOf(aiConsentModeTerms, consent.mode)}</strong> ·{' '}
          {ofSource ? 'This source' : 'Whole workspace'} · {providerLabel(consent.provider)} · {consentModelsWords(consent.tasks)} ·{' '}
          <span data-testid="organise-consent-spent">{consentUseWords(consent)}</span> · {consentTimeWords(consent)}
          {left ? <> · left with {providerLabel(consent.provider)}: {left}</> : null}.
        </p>
        {consent.needsRenewal ? (
          <p className="hint" data-testid="organise-consent-renewal" data-code={consent.needsRenewal}>
            <strong>{labelOf(aiConsentRenewalTerms, consent.needsRenewal)}:</strong> POII will ask again. {aiConsentRenewalTerms[consent.needsRenewal].meaning}{' '}
            {ofSource ? (
              <a href={organiseHref({ source: target.sourceId, mode: 'once', approval: 'source', provider: consent.provider, tier })}>Approve again</a>
            ) : (
              <a href="/settings/ai#standing">Give it again on AI spending</a>
            )}
          </p>
        ) : null}
        <div className="row">
          {target.sourceId ? (
            <a href={organiseHref({ source: target.sourceId, mode: 'every_request' })} data-testid="organise-ask-every-time">Ask every time instead</a>
          ) : null}
          {ofSource ? <a href={organiseHref({ source: target.sourceId, mode: 'once', approval: 'run' })}>Approve one run instead</a> : null}
          {ofSource ? (
            <ActionForm action={withdrawConsentAction} className="bare inline" aria-label="Withdraw your approval" testId="organise-withdraw-form">
              <input type="hidden" name="consentId" value={consent.id} />
              <input type="hidden" name="back" value={back} />
              <SubmitButton className="secondary">Withdraw</SubmitButton>
            </ActionForm>
          ) : null}
          <a href={`/settings/ai/approvals/${encodeURIComponent(consent.id)}`}>What it was used for</a>
        </div>
      </div>
      <h2>Start organising</h2>
      <ActionForm action={startRunAction} aria-label="Start organising under your approval" className="card stack" testId="organise-start-form">
        <input type="hidden" name="intent" value="consent" />
        <input type="hidden" name="runKey" value={runKey} />
        <TargetField target={target} />
        <input type="hidden" name="provider" value={consent.provider} />
        <input type="hidden" name="consentId" value={consent.id} />
        <label htmlFor="standing-tier">Model</label>
        <select id="standing-tier" name="tier" defaultValue={tier}>
          {named.map(t => (
            <option key={t.tier} value={t.tier} title={codeTitle(aiTierTerms, t.tier)}>
              {`${tierLabel(t.tier)} (${t.model})`}
            </option>
          ))}
        </select>
        <ScopeField id="standing-scope" value="new" />
        <p className="hint">
          The run sends every part of {target.from ? 'each source on the list' : 'this source'} under your approval, within its limit, and
          its page shows each request.
        </p>
        <SubmitButton>Start organising</SubmitButton>
      </ActionForm>
    </section>
  );
}

// ----- a run -------------------------------------------------------------------------------------------------------------

async function RunPage({ runId, sourceParam, from, stopped }: { runId: string; sourceParam: string | undefined; from: OrganiseRunFrom | null; stopped: boolean }) {
  const sourceId = isId(sourceParam) ? sourceParam : undefined;
  const fromValue = from ? fromParam(from) : undefined;
  const here = organiseHref({ source: sourceId, from: fromValue, run: runId });
  const job = isId(runId) ? await apiTry<JobView>(`/v1/jobs/${encodeURIComponent(runId)}`) : null;
  if (!job?.ok || job.data.kind !== ORGANISE_RUN_JOB_KIND) {
    return (
      <section>
        <h1>Organising run</h1>
        {job && !job.ok ? (
          <ProblemNotice problem={job.problem} title="The run could not be loaded." />
        ) : (
          <p className="notice danger" role="alert" data-testid="organise-run-missing">
            That is not an organising run.
          </p>
        )}
        <p>
          {sourceId || fromValue ? (
            <a href={organiseHref({ source: sourceId, from: fromValue })}>Back to organising</a>
          ) : (
            <a href="/files">Back to Files and folders</a>
          )}
        </p>
      </section>
    );
  }
  const view = job.data;
  const result = runResultOf(view);
  const phase = runPhase(view);
  const listed = result?.sources.slice(0, RUN_TITLES_READ) ?? [];
  const [titles, suggestions] = await Promise.all([
    // Every listed source's title in one call (project API rules: no call per source).
    listed.length ? apiTry<SourceView[]>(`/v1/sources${query({ ids: listed.map(s => s.sourceId).join(','), archived: 'all' })}`) : null,
    apiTry<SuggestionsResponse>(`/v1/suggestions?jobId=${encodeURIComponent(view.id)}&limit=1`),
  ]);
  const titleOf = new Map(titles?.ok ? titles.data.map(t => [t.id, t.title] as const) : []);
  const crumbTitle = sourceId ? titleOf.get(sourceId) : undefined;
  const stop = result ? stopWords(result) : null;
  const stored = result?.sources.reduce((n, s) => n + s.requests.reduce((m, r) => m + r.suggestions, 0), 0) ?? 0;
  // Every suggestion of a run of one source is on that source; a longer run's are all on All suggestions.
  const only = result ? (result.sources.length === 1 ? result.sources[0]!.sourceId : undefined) : sourceId;
  const decideHref = only ? `/suggestions?source=${encodeURIComponent(only)}` : '/suggestions';

  return (
    <section data-testid="organise-run" data-run={view.id} data-status={view.status} data-phase={phase} data-stop={result?.stop ?? ''}>
      {sourceId && crumbTitle ? (
        <p className="crumbs">
          <a href="/files">Files and folders</a> / <a href={`/sources/${encodeURIComponent(sourceId)}`}>{crumbTitle}</a> /{' '}
          <a href={organiseHref({ source: sourceId })}>Organise with AI</a>
        </p>
      ) : null}
      <h1>Organising run</h1>
      <p className="lede" data-testid="organise-run-state">
        <strong>{runStateWords(view, result)}</strong>
        {result ? ` · ${runProgressWords(result)}` : ''} · started {formatTime(view.createdAt)}
        {view.finishedAt ? ` · ended ${formatTime(view.finishedAt)}` : ''}
      </p>
      {stopped && phase !== 'running' && phase !== 'queued' ? (
        <p className="notice ok" role="status" data-testid="organise-run-stopped">
          You pressed Stop. A request already on its way finishes and is counted; nothing more is sent, and the run&apos;s approval has
          ended.
        </p>
      ) : null}
      {phase !== 'ended' ? (
        <>
          <JobWatcher jobId={view.id} label="Organising" checkHref={here} />
          <p>
            <a href={here} data-testid="organise-run-check">Check again</a>
          </p>
        </>
      ) : null}
      {mayStop(view) ? (
        <ActionForm action={stopRunAction} aria-label="Stop the run" testId="organise-stop-form">
          <input type="hidden" name="jobId" value={view.id} />
          {sourceId ? <input type="hidden" name="sourceId" value={sourceId} /> : null}
          {fromValue ? <input type="hidden" name="from" value={fromValue} /> : null}
          <SubmitButton className="danger">Stop the run</SubmitButton>
          <p className="hint">A request already on its way finishes and is counted; nothing more is sent, and the run&apos;s approval ends.</p>
        </ActionForm>
      ) : null}
      {view.status === 'failed' && view.error ? (
        <p className="notice danger" role="alert" data-testid="organise-run-error" data-code={view.error.code} title={`code: ${view.error.code}`}>
          The run ended with an error. What it sent before is counted below; nothing more was sent. Its code is under Technical details.
        </p>
      ) : null}
      {stop && result?.stop !== 'finished' ? (
        <p className="notice warn" role="status" data-testid="organise-run-stop" data-code={result?.stop ?? ''}>
          {stop}
        </p>
      ) : null}

      {result ? (
        <>
          <h2>What it sends and what it cost</h2>
          <RunTotals result={result} />
          <h2>Each source</h2>
          <ul className={styles.sources} data-testid="organise-run-sources">
            {result.sources.map((s, index) => (
              <li key={s.sourceId} data-testid="organise-run-source" data-source={s.sourceId} data-outcome={s.outcome}>
                <a className={styles.sourceTitle} href={`/sources/${encodeURIComponent(s.sourceId)}`}>
                  {runSourceName(titleOf.get(s.sourceId), index, result.sources.length)}
                </a>{' '}
                <span
                  className={`tag ${styles.outcome}`}
                  data-tone={outcomeTone(s.outcome)}
                  data-code={s.outcome}
                  title={codeTitle(organiseRunOutcomeTerms, s.outcome)}
                >
                  {labelOf(organiseRunOutcomeTerms, s.outcome)}
                </span>
                <div className="hint">{organiseRunOutcomeTerms[s.outcome]?.meaning}</div>
                {/* A source marked never send to AI is never shown as sent. */}
                {s.outcome !== 'never_send' && s.requests.length ? (
                  <ul className={styles.requests}>
                    {s.requests.map(r => {
                      const href = sentHref(r);
                      return (
                        <li key={r.part} data-testid="organise-run-request" data-status={r.status} data-outcome={r.outcome ?? ''}>
                          {requestWords(r)}
                          {href ? (
                            <>
                              {' '}
                              · <a href={href}>What was sent</a>
                            </>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : phase === 'ended' ? (
        <p data-testid="organise-run-nothing">Nothing was sent and nothing was spent.</p>
      ) : (
        <p className="hint">The run has not started its first request yet.</p>
      )}

      <h2>Suggestions</h2>
      <p data-testid="organise-run-suggestions" data-stored={stored} data-waiting={suggestions.ok ? suggestions.data.total : ''}>
        {stored === 0 ? 'This run has stored no suggestions' : `This run stored ${stored} suggestion${stored === 1 ? '' : 's'}`}
        {suggestions.ok && stored > 0 ? `; ${suggestions.data.total} still wait${suggestions.data.total === 1 ? 's' : ''} for a person to confirm or reject ${suggestions.data.total === 1 ? 'it' : 'them'}` : ''}.
      </p>
      {suggestions.ok && suggestions.data.total > 0 ? (
        <p>
          <a className="button" href={decideHref} data-testid="organise-run-decide">
            Confirm or reject the suggestions
          </a>
        </p>
      ) : null}
      <p className="hint">
        Nothing is labelled, created or filed until a person confirms a suggestion. An approval lets POII send and spend; it confirms
        nothing.
      </p>
      {sourceId ? (
        <p className="row">
          <a href={`/sources/${encodeURIComponent(sourceId)}`}>Back to the source</a>
          <a href={organiseHref({ source: sourceId })}>Organise again</a>
        </p>
      ) : fromValue ? (
        <p className="row">
          <a href={organiseHref({ from: fromValue })}>Organise this list again</a>
        </p>
      ) : null}
      <details className={styles.technical} data-testid="organise-run-technical">
        <summary>Technical details</summary>
        <dl className="meta">
          <div>
            <dt>Run (job)</dt>
            <dd className="mono break">{view.id}</dd>
          </div>
          <div>
            <dt>Codes</dt>
            <dd className="mono break">
              status {view.status} · stop {result?.stop ?? 'none yet'}
              {view.error ? ` · error ${view.error.code}` : ''}
            </dd>
          </div>
          {result ? (
            <div>
              <dt>Approval</dt>
              <dd className="mono break">{result.consentId}</dd>
            </div>
          ) : null}
          {result?.sources.some(x => x.reason) ? (
            <div>
              <dt>Why a source failed</dt>
              <dd className="mono break">
                {result.sources.filter(x => x.reason).map(x => `${runSourceName(titleOf.get(x.sourceId), result.sources.indexOf(x), result.sources.length)}: ${x.reason}`).join(' · ')}
              </dd>
            </div>
          ) : null}
        </dl>
      </details>
    </section>
  );
}

/** The run's figures: the model, what it sends, how POII asked, the cost against the estimate and the requests. */
function RunTotals({ result }: { result: OrganiseRunResult }) {
  return (
    <dl className="meta" data-testid="organise-run-totals">
      <div>
        <dt>Provider and model</dt>
        <dd data-tier={result.tier}>{modelWords(result.provider, result.tier, result.model)}</dd>
      </div>
      <div>
        <dt>What is sent</dt>
        <dd data-code={result.scope}>{scopeLabel(result.scope)}</dd>
      </div>
      <div>
        <dt>How POII asked</dt>
        <dd data-testid="organise-run-approval" data-run-approval={String(result.runApproval)}>
          {result.runApproval ? 'An approval for this run only, ending with it' : 'Under your approval'} ·{' '}
          <a href={`/settings/ai/approvals/${encodeURIComponent(result.consentId)}`}>What the approval was used for</a>
        </dd>
      </div>
      <div>
        <dt>Cost so far</dt>
        <dd data-testid="organise-run-cost">
          {formatUsd(result.costUsd)} of an estimate of {formatUsd(result.estimatedCostUsd)} · {result.requests} AI call{result.requests === 1 ? '' : 's'}
          {result.reusedSources ? ` · ${result.reusedSources} used an earlier answer and cost nothing` : ''}
        </dd>
      </div>
      {result.neverSendAtStart ? (
        <div>
          <dt>Left out when it started</dt>
          <dd>{result.neverSendAtStart} marked never send to AI: never sent</dd>
        </div>
      ) : null}
    </dl>
  );
}
