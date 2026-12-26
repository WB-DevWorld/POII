// ADR-0021 §10, the organising page (/ai/organise): an AI reads one source and suggests how to organise it. Every
// suggestion waits for a person to confirm or reject it; an approval lets POII send and spend, never confirm.
//
// `?source=` and "How POII asks" (ADR-0019 §1): "Ask every time" prepares the preview of one part (exactly the text,
// the provider, the model, the passages and names it holds, the estimate and what is left of the limits), and nothing
// is sent until Send (OrganiseSendForm); the reply names the next part when the source has more. "Ask once" approves one
// run of this source: the provider, the model and what to send (a GET form), the run's estimate (`POST
// /v1/ai/organise/estimate`, nothing created), then the approval's spending limit and end, and "Approve and start
// organising". "Standing approval" shows only while one in force names organising; the run then starts under it.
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
  AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, ORGANISE_RUN_JOB_KIND, type AiConsentsResponse, type AiConsentView, type AiOrganiseScope,
  type AiPreviewResponse, type AiStatusResponse, type AiTier, type AiUsageResponse, type JobView, type MyAiAllowanceResponse,
  type OrganiseRunEstimate, type OrganiseRunResult, type SourceDetail, type SourceView, type SuggestionsResponse,
} from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Crumbs } from '@/components/Crumbs';
import { JobWatcher } from '@/components/JobWatcher';
import { ProblemNotice } from '@/components/ProblemNotice';
import r from '@/components/SettingsRows.module.css';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { allowanceLine } from '@/lib/ai-allowance';
import { consentModelsWords, consentsCovering, consentTimeWords, consentUseWords, expiryChoices, pickConsent, startingMode, type AskMode } from '@/lib/ai-consent';
import { AI_TIERS, capWarning, comparedWords, formatUsd, leftOf, pricesAsOf, providerLabel, tierLabel } from '@/lib/ai-spending';
import { apiTry, query, type Problem } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { meTry } from '@/lib/me';
import { aiConsentModeTerms, aiOrganiseScopeTerms, aiTaskTerms, aiTierTerms, codeTitle, labelOf, organiseRunOutcomeTerms } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { previewOrganiseAction, startRunAction, stopRunAction } from './actions';
import {
  choiceOf, explainOrganiseCode, isId, mayStop, modelWords, organiseHref, ORGANISE_SCOPES, outcomeTone, passagesWords, requestWords, RUN_TITLES_READ,
  runPhase, runProgressWords, runResultOf, runSourceName, runStateWords, scopeLabel, sentHref, stopWords, vocabularyWords,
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
  if (run !== undefined) return <RunPage runId={run} sourceParam={sourceParam} stopped={!!first(sp.stopped)} />;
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
      <Crumbs trail={[{ href: '/files', label: 'Files and folders' }, { href: back, label: source.title }]} />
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
          <a className="link" href={back}>Back to the source</a>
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
          <a className="link" href={back}>Back to the source</a>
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
    allowance: null,
  };
  // ADR-0022: an approver's own daily limit applies too; the API answers null for anyone else, so only they ask.
  if (me.data.role === 'approver') {
    const mine = await apiTry<MyAiAllowanceResponse>('/v1/ai/allowance');
    ctx.allowance = mine.ok ? mine.data.allowance : null;
  }
  // ADR-0019 §1: a standing approval of this person in force that names organising; the page starts with it.
  const covering = consents.ok ? consentsCovering(consents.data.consents, me.data.actor.id, source.id, TASK) : { once: [], standing: [] };
  const standing = pickConsent(covering.standing, ctx.status?.defaultProvider ?? null);
  const mode: AskMode = startingMode(first(sp.mode), { once: null, standing }, !!preview);
  const modes: Array<{ mode: AskMode; meaning: string }> = [
    { mode: 'every_request', meaning: 'POII shows exactly what it would send for one part of this source, and sends nothing until you press Send.' },
    { mode: 'once', meaning: 'You approve one run for this source, with its own spending limit and end. POII then sends every part without asking again.' },
    ...(standing ? [{ mode: 'standing' as const, meaning: 'Your standing approval for the whole workspace names organising: start a run under it.' }] : []),
  ];

  return (
    <section>
      {header}
      <UsageTable ctx={ctx} problem={usage.ok ? null : usage.problem} />
      {!status.ok ? <ProblemNotice problem={status.problem} title="The models and their prices could not be loaded." /> : null}

      <section className="card" aria-labelledby="organise-ask-heading" data-testid="organise-ask" data-mode={mode}>
        <h2 id="organise-ask-heading">How POII asks</h2>
        <ul className={styles.modes}>
          {modes.map(m => (
            <li key={m.mode}>
              <a
                className={styles.mode}
                href={organiseHref({ source: source.id, mode: m.mode })}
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
        <p className="hint">
          An approval lets POII send and spend within its scope. It confirms nothing: every suggestion waits for a person to confirm or
          reject it. Material marked never send to AI is never sent, whatever an approval says. <a href="/settings/ai#approvals">Your AI approvals</a>.
        </p>
      </section>

      {mode === 'every_request' ? (
        <EveryRequest ctx={ctx} previewId={previewId} preview={preview} query={choiceOf({ provider: first(sp.provider), tier: first(sp.tier), scope: first(sp.scope) })} />
      ) : mode === 'standing' && standing ? (
        <UnderStanding ctx={ctx} consent={standing} />
      ) : (
        <AskOnce
          ctx={ctx}
          canGrant={consents.ok && consents.data.canGrant}
          consentsProblem={consents.ok ? null : consents.problem}
          query={choiceOf({ provider: first(sp.provider), tier: first(sp.tier), scope: first(sp.scope) })}
        />
      )}

      <p className="hint">
        Prefer to do it yourself? <a href={back}>Label and file the source by hand</a>. <a href={organiseHref({ source: source.id })}>Start over</a>.
      </p>
    </section>
  );
}

type Context = {
  source: SourceDetail;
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
function providerOf(ctx: Context, asked: string | undefined) {
  const providers = ctx.status?.providers.filter(p => p.configured) ?? [];
  return providers.find(p => p.provider === asked) ?? providers.find(p => p.provider === ctx.status?.defaultProvider) ?? providers[0] ?? null;
}

/** The spending limits of each provider, today and this month (ADR-0015 §11). */
function UsageTable({ ctx, problem }: { ctx: Context; problem: Problem | null }) {
  if (!ctx.usage) return problem ? <ProblemNotice problem={problem} title="Usage could not be loaded." /> : null;
  return (
    <div className="card">
      <h2 id="organise-usage-heading">Spending limits (today and {ctx.usage.month}, UTC)</h2>
      {/* Rows, not a table (owner decision 16): one column at every width, so a phone never scrolls sideways. */}
      <ul className={r.rows} aria-labelledby="organise-usage-heading" data-testid="organise-usage">
        {ctx.usage.providers.map(u => (
          <li key={u.provider} className={`${r.row} ${styles.limit}`} data-provider={u.provider}>
            <p className={r.title}>{providerLabel(u.provider)}</p>
            <dl className={r.figures}>
              <div data-period="daily">
                <dt>Left today</dt>
                <dd>{leftOf(u.daily.remainingUsd, u.daily.capUsd)}</dd>
              </div>
              <div data-period="monthly">
                <dt>Left this month</dt>
                <dd>{leftOf(u.remainingUsd, u.capUsd)}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
      {ctx.allowance ? (
        <p data-testid="organise-own-limit" data-code={ctx.allowance.state}>
          Your AI allowance: {allowanceLine(ctx.allowance)}. Your own daily limit and the limits above both apply: the first one reached stops.
        </p>
      ) : null}
      <p className="hint">
        Today starts again at {formatTime(ctx.usage.dayResetsAt)}. <a href="/settings/ai">AI spending</a> shows every limit, the models
        and their prices, and what organising cost per 100 conversations.
      </p>
    </div>
  );
}

/** The model choices for organising: the usual one named; Most capable only for someone allowed it (ADR-0022 §4). */
function TierOptions({ ctx, usable }: { ctx: Context; usable: (tier: AiTier) => boolean }) {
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
      <ActionForm action={previewOrganiseAction} aria-label="Prepare the preview" className={`card stack ${styles.form}`} testId="organise-preview-form">
        <h2>1. Choose what to send</h2>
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
        <section className={styles.preview} data-testid="organise-preview" aria-labelledby="organise-preview">
          {shown && organise && matching ? (
            <div className="card">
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
              <pre className={`source ${styles.prompt}`} data-testid="organise-prompt" role="region" aria-label="The text that will be sent" tabIndex={0}>
                {shown.promptText}
              </pre>
              <TechnicalDetails
                testId="organise-preview-technical"
                rows={[
                  ['Characters', shown.promptText.length],
                  ['sha256 of the text', shown.promptSha256],
                  ['Preview', shown.previewId],
                  ['Codes', `task ${shown.task} · tier ${shown.tier} · scope ${organise.scope}`],
                ]}
              />
            </div>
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
 * "Ask once" (ADR-0021 §9, §10): approve one run of this source. The choice (a GET form, so it works without JavaScript),
 * the run's estimate with what it would send, then the approval's own spending limit (the estimate rounded up to the cent
 * unless changed) and its end, and "Approve and start organising".
 */
async function AskOnce({ ctx, canGrant, consentsProblem, query }: { ctx: Context; canGrant: boolean; consentsProblem: Problem | null; query: Choice }) {
  const { source } = ctx;
  if (consentsProblem) return <ProblemNotice problem={consentsProblem} title="Your approvals could not be loaded, so no run can be approved now." />;
  if (!canGrant || !ctx.maySpend) {
    return (
      <p className="notice" role="status" data-testid="organise-once-not-allowed">
        Only someone who may use AI approves a run: the owner, or an approver the owner allowed AI.{' '}
        <a href={organiseHref({ source: source.id, mode: 'every_request' })}>Ask every time</a> instead: you can still prepare a preview and see
        exactly what would be sent.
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
    ? await apiTry<OrganiseRunEstimate>('/v1/ai/organise/estimate', { method: 'POST', body: { sources: [source.id], provider: provider.provider, tier, scope } })
    : null;
  const perRequest = chosen?.perRequestMaxUsdByTask?.[TASK] ?? null;
  const left = provider ? ctx.usage?.providers.find(u => u.provider === provider.provider) : undefined;
  const over = estimate?.ok && left
    ? capWarning({ estimatedCostUsd: estimate.data.estimatedCostUsd, remainingCapUsd: left.remainingUsd, remainingDailyCapUsd: left.daily.remainingUsd })
    : null;
  // A new key for every drawing of the form: pressing twice starts one run.
  const runKey = crypto.randomUUID();
  const expiry = expiryChoices('once', AI_CONSENT_EXPIRY_HOURS);

  return (
    <section className={styles.part} data-testid="organise-once" aria-labelledby="ask-once">
      <div className="card">
        <h2 id="ask-once">1. What you approve</h2>
        <p>
          With &ldquo;Ask once&rdquo; you approve one run that organises this source: POII sends every part of what you chose, one request
          at a time, without asking again, and stops at the approval&apos;s spending limit, at its end, or when you press Stop. The approval
          ends with the run. It confirms nothing: every suggestion waits for a person to confirm or reject it.
        </p>
        {provider ? (
          <form method="get" action="/ai/organise" className={styles.choose} aria-label="Choose the provider, the model and what to send">
            <input type="hidden" name="source" value={source.id} />
            <input type="hidden" name="mode" value="once" />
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
                <a href={organiseHref({ source: source.id, mode: 'once', provider: provider.provider, tier, scope: 'all' })}>Choose everything again</a>
              </p>
            ) : null}
          </>
        ) : estimate?.ok ? (
          <>
            <dl className="meta" data-testid="organise-once-scope">
              <div>
                <dt>Source</dt>
                <dd>{source.title}</dd>
              </div>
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
                  {estimate.data.requests} ({estimate.data.requests === 1 ? 'the source fits in one' : 'one for each part of the source'})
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
          </>
        ) : null}
      </div>
      {provider && chosen?.available && estimate?.ok ? (
        <ActionForm action={startRunAction} aria-label="Approve and start organising" className={`card stack ${styles.form}`} testId="organise-approve-form">
      <h2>2. Approve and start</h2>
          <input type="hidden" name="intent" value="approve" />
          <input type="hidden" name="runKey" value={runKey} />
          <input type="hidden" name="sourceId" value={source.id} />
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
      ) : null}
    </section>
  );
}

/** "Standing approval": one line for the approval in force that names organising, and "Start organising" under it. */
function UnderStanding({ ctx, consent }: { ctx: Context; consent: AiConsentView }) {
  const { source } = ctx;
  const named = consent.tasks.filter(t => t.task === TASK);
  const left = leftWords(ctx.usage, consent.provider);
  const runKey = crypto.randomUUID();
  const tier = named.some(t => t.tier === ctx.taskTier) ? ctx.taskTier : named[0]?.tier ?? ctx.taskTier;
  return (
    <section className={styles.part} data-testid="organise-standing" aria-labelledby="organise-standing-heading">
      <div className="card">
        <h2 id="organise-standing-heading">Your approval</h2>
        <div className="notice ok" data-testid="organise-consent-line" data-consent={consent.id} data-mode={consent.mode}>
          <p>
            <strong data-code={consent.mode} title={codeTitle(aiConsentModeTerms, consent.mode)}>{labelOf(aiConsentModeTerms, consent.mode)}</strong> ·
            Whole workspace · {providerLabel(consent.provider)} · {consentModelsWords(consent.tasks)} · {consentUseWords(consent)} · {consentTimeWords(consent)}
            {left ? <> · left with {providerLabel(consent.provider)}: {left}</> : null}.
          </p>
          <p className="row">
            <a className="link" href={organiseHref({ source: source.id, mode: 'every_request' })}>Ask every time instead</a>
            <a className="link" href={`/settings/ai/approvals/${encodeURIComponent(consent.id)}`}>What it was used for</a>
          </p>
        </div>
      </div>
      <ActionForm action={startRunAction} aria-label="Start organising under your approval" className={`card stack ${styles.form}`} testId="organise-start-form">
        <h2>Start organising</h2>
        <input type="hidden" name="intent" value="consent" />
        <input type="hidden" name="runKey" value={runKey} />
        <input type="hidden" name="sourceId" value={source.id} />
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
        <p className="hint">The run sends every part of this source under your approval, within its limit, and its page shows each request.</p>
        <SubmitButton>Start organising</SubmitButton>
      </ActionForm>
    </section>
  );
}

// ----- a run -------------------------------------------------------------------------------------------------------------

async function RunPage({ runId, sourceParam, stopped }: { runId: string; sourceParam: string | undefined; stopped: boolean }) {
  const sourceId = isId(sourceParam) ? sourceParam : undefined;
  const here = organiseHref({ source: sourceId, run: runId });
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
        <p>{sourceId ? <a href={organiseHref({ source: sourceId })}>Back to organising</a> : <a href="/files">Back to Files and folders</a>}</p>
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
        <Crumbs
          trail={[
            { href: '/files', label: 'Files and folders' },
            { href: `/sources/${encodeURIComponent(sourceId)}`, label: crumbTitle },
            { href: organiseHref({ source: sourceId }), label: 'Organise with AI' },
          ]}
        />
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
      {phase !== 'ended' || mayStop(view) ? (
        <div className={`card ${styles.going}`}>
          {phase !== 'ended' ? (
            <>
              <JobWatcher jobId={view.id} label="Organising" checkHref={here} />
              <p>
                <a className="link" href={here} data-testid="organise-run-check">Check again</a>
              </p>
            </>
          ) : null}
          {mayStop(view) ? (
            <ActionForm action={stopRunAction} aria-label="Stop the run" testId="organise-stop-form">
              <input type="hidden" name="jobId" value={view.id} />
              {sourceId ? <input type="hidden" name="sourceId" value={sourceId} /> : null}
              <SubmitButton className="danger">Stop the run</SubmitButton>
              <p className="hint">A request already on its way finishes and is counted; nothing more is sent, and the run&apos;s approval ends.</p>
            </ActionForm>
          ) : null}
        </div>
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
          <div className="card">
            <h2>What it sends and what it cost</h2>
            <RunTotals result={result} />
          </div>
          <div className="card">
            <h2>Each source</h2>
            <ul className={r.rows} data-testid="organise-run-sources">
              {result.sources.map((s, index) => (
                <li key={s.sourceId} className={r.row} data-testid="organise-run-source" data-source={s.sourceId} data-outcome={s.outcome}>
                  <div className={r.head}>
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
                  </div>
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
          </div>
        </>
      ) : phase === 'ended' ? (
        <p data-testid="organise-run-nothing">Nothing was sent and nothing was spent.</p>
      ) : (
        <p className="hint">The run has not started its first request yet.</p>
      )}

      <div className="card">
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
      </div>
      {sourceId ? (
        <p className="row">
          <a className="link" href={`/sources/${encodeURIComponent(sourceId)}`}>Back to the source</a>
          <a className="link" href={organiseHref({ source: sourceId })}>Organise again</a>
        </p>
      ) : null}
      <TechnicalDetails
        testId="organise-run-technical"
        rows={[
          ['Run (job)', view.id],
          ['Codes', `status ${view.status} · stop ${result?.stop ?? 'none yet'}${view.error ? ` · error ${view.error.code}` : ''}`],
          ['Approval', result?.consentId],
          [
            'Why a source failed',
            result?.sources.filter(x => x.reason).map(x => `${runSourceName(titleOf.get(x.sourceId), result.sources.indexOf(x), result.sources.length)}: ${x.reason}`).join(' · '),
          ],
        ]}
      />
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
