// "Check before it is sent" for finding decisions in one file (ADR-0023 §5: the fold of `/sources/[id]/ai`, which now
// leads here with its query). It starts from the Reader ("Find decisions in this file").
//
// The New look (ADR-0023 §3 and §6; its steps 3 to 5, choice 15): one sentence under the title; then "What will be
// sent", in rows that lead with a small name (the file, what for, to which model with "Change", which part with a
// switch, the estimate, what stays out) and the exact text; then "How POII asks", three choices; then "What is left"
// with the chosen provider; and Send docked at the foot of the window with what it sends, Cancel and Send. The ids,
// the sha256 and the offsets are under "Technical details". The crumbs lead to the file in the Reader and to its
// Details. One column on every device.
//
// "Ask every time" prepares the preview on arrival, for the whole file (or the passage the address names) and the
// usual model, as the chat's "Check before it is sent" does, and shows it at its own address (logic.ts,
// previewAddress). Making a preview sends nothing. "Change" and the part switch load the page again with the new
// choice, which prepares a new preview; both are plain links and a plain form, so the page works without JavaScript.
//
// #13 AI: per-action preview page (BUILD-BASELINE §4.2). Shows exactly the text that would be sent, the
// provider, the model, the estimated cost and what is left of the daily and the monthly limit (ADR-0015 §11).
// Nothing is sent until "Send"; the reply then shows its cost (AiSendForm). ADR-0018: the task's own tier of model is
// chosen unless the person picks another; the preview names the task, the tier, the model, the price against the
// task's own tier and the date of the prices.
//
// ADR-0019: "How POII asks". "Ask every time" is the preview flow above. "Ask once": the page shows the scope (§5)
// right under the choice and "Approve and find decisions" gives an approval for this source and sends at once. With an
// approval in force (a `once` for this source, or a `standing` for the workspace) the page starts with it: one line
// names it, with "Ask every time instead" (this run only) and "Withdraw", and "Find decisions" sends under it.
// "Standing approval" shows only while one covers the request. Every reply shows the candidates, the cost with the
// approval's part and what was sent (AiResult). An approval is to send and to spend, never a record's approval: every
// draft waits for a person to confirm it.
//
// ADR-0018 §6: a preview for exactly the request of a stored answer says when it was made and what it cost then, with
// "Use it" (nothing sent, nothing spent) and "Run again" (AiSendForm); under an approval the form says a stored answer
// is used when POII holds one, with "Run again instead" (AiRunForm).
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import {
  AI_CONSENT_DEFAULT_CEILING_USD, AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, type AiConsentsResponse, type AiConsentView,
  type AiPreviewResponse, type AiStatusResponse, type AiTier, type AiUsageResponse, type ReadingView, type SourceDetail,
} from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import {
  consentModelsWords, consentsCovering, consentTimeWords, consentUseWords, expiryChoices, pickConsent, startingMode, type AskMode,
} from '@/lib/ai-consent';
import { meTry } from '@/lib/me';
import { AI_TIERS, comparedWords, leftOf, pricesAsOf, tierLabel } from '@/lib/ai-spending';
import { apiTry, type Problem } from '@/lib/api';
import { formatDay, formatTime, modelName } from '@/lib/format';
import { aiConsentModeTerms, aiConsentRenewalTerms, aiTaskTerms, aiTierTerms, codeTitle, labelOf } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { withdrawConsentAction } from '../../../settings/ai/actions';
import styles from '../../ai.module.css';
import { AiRunForm, type TierChoice } from '../../AiRunForm';
import { AiSendForm } from '../../AiSendForm';
import {
  aiAvailability, aiPageHref, capitalised, capWarning, costAgainstUsual, explainAiCode, formatUsd, manualPathHref, modelChoiceOf, PAGE_TASK,
  partWords, passageOf, previewAddress,
} from '../../logic';
import { ModelChange, type ModelGroup } from '../../ModelChange';

export const metadata: Metadata = { title: 'Check before it is sent' };

type Params = Promise<{ sourceId: string }>;

/** The name of this page, and of the action that leads to it from the Reader. */
const TITLE = 'Check before it is sent';
const ACTION = 'Find decisions in this file';

const PROVIDER_LABEL: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI' };

/** The names of the address that say what the page shows, not how: a link to another part or model leaves them out. */
const CHOICE_NAMES = new Set(['preview', 'part', 'start', 'end', 'model', 'provider', 'tier', 'withdrawn']);

export default async function CheckPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { sourceId: id } = await params;
  const sp = await searchParams;
  const [detail, me] = await Promise.all([
    apiTry<SourceDetail>(`/v1/sources/${encodeURIComponent(id)}`),
    meTry(),
  ]);
  // The file in the Reader, and its Details (the panel "Find decisions in this file" starts from).
  const reader = `/sources/${encodeURIComponent(id)}/read`;
  const details = `${reader}?details=1#reader-details`;

  if (!detail.ok) {
    return (
      <section className={styles.check}>
        <h1>{TITLE}</h1>
        <ProblemNotice problem={detail.problem} title="The source could not be loaded." />
        <p>
          <a href="/sources">Back to sources</a>
        </p>
      </section>
    );
  }
  const source = detail.data;
  const availability = aiAvailability(source.aiAllowed, me.ok && me.data.aiEnabled);
  const startParam = first(sp.start);
  const endParam = first(sp.end);
  const previewId = first(sp.preview);
  // The passage the address names (from the Reader), and whether it is the part chosen or the whole file is.
  const passage = passageOf(startParam, endParam);
  const part = passage && first(sp.part) !== 'whole' ? passage : null;

  const header = (
    <>
      <p className="crumbs">
        <a href={reader}>{source.title}</a> /{' '}
        <a href={details}>
          Details<span className="visually-hidden"> of this file</span>
        </a>{' '}
        / <span>{ACTION}</span>
      </p>
      <h1>{TITLE}</h1>
      <p className="lede">An AI model finds decisions in this file for you: nothing leaves POII until you say so, and whatever it finds waits for your review.</p>
    </>
  );

  if (availability === 'never_send') {
    return (
      <section className={styles.check}>
        {header}
        <div className="notice warn" role="status" data-testid="ai-unavailable" data-reason="never_send">
          <strong>AI is unavailable for this source.</strong> It is marked <em>Never send to AI</em>, so nothing from it, and no record
          quoting it, is ever sent to an AI provider. POII refuses it on the server, whatever any page offers.
          <div className="hint">
            Only the owner can change this, in the file&apos;s Details (&ldquo;Allow sending to AI&rdquo;). Adding records by hand works as usual.
          </div>
        </div>
        <p className={styles.ends}>
          <a className="button secondary" href={details}>
            Open Details
          </a>
          <a href={reader}>Back to the source</a>
        </p>
      </section>
    );
  }

  if (availability === 'off') {
    return (
      <section className={styles.check}>
        {header}
        <div className="notice" role="status" data-testid="ai-unavailable" data-reason="off">
          <strong>AI is off on this POII instance.</strong> Adding records by hand works without it. The person who runs POII can switch
          it on, with an Anthropic or OpenAI key.
        </div>
        <TechnicalDetails rows={[['The setting that switches AI on', 'POII_AI_ENABLED=true']]} testId="ai-off-technical" />
        {!me.ok ? <ProblemNotice problem={me.problem} title="Whether AI is on could not be checked." /> : null}
        <p>
          <a href={manualPathHref(source.id, passage?.start, passage?.end)}>Back to the source</a> to add records by hand.
        </p>
      </section>
    );
  }

  const [status, usage, consents, reading, preview] = await Promise.all([
    apiTry<AiStatusResponse>('/v1/ai/status'),
    apiTry<AiUsageResponse>('/v1/ai/usage'),
    apiTry<AiConsentsResponse>('/v1/ai/consents'),
    // The reading layout says the part in messages ("messages 1 to 14"), never in character offsets (ADR-0023 §6).
    apiTry<ReadingView>(`/v1/sources/${encodeURIComponent(id)}/reading`),
    previewId ? apiTry<AiPreviewResponse>(`/v1/ai/previews/${encodeURIComponent(previewId)}`) : Promise.resolve(null),
  ]);
  const providers = status.ok ? status.data.providers.filter(p => p.configured) : [];
  // ADR-0018: the task's own tier unless the person chose another; Most capable only for someone allowed it. ADR-0022:
  // that is `ai_top_tier` (the owner, or an approver whose allowance includes it); `maySpend` decides only Most capable.
  const taskTier = (status.ok ? status.data.tasks.find(t => t.task === PAGE_TASK)?.tier : undefined) ?? 'mid';
  const maySpend = me.ok && (me.data.allowed?.includes('ai_top_tier') ?? false);
  const defaultProvider = status.ok ? status.data.defaultProvider : null;

  // ADR-0019 §1: the approvals of this person in force that cover this source, and the mode the page starts in.
  const actorId = me.ok ? me.data.actor.id : '';
  const covering = consents.ok ? consentsCovering(consents.data.consents, actorId, source.id) : { once: [], standing: [] };
  const once = pickConsent(covering.once, defaultProvider);
  const standing = pickConsent(covering.standing, defaultProvider);
  const mode: AskMode = startingMode(first(sp.mode), { once, standing }, !!previewId);
  const every = mode === 'every_request';
  // The model asked for: by "Change" (`model`), or by an address that names the provider and the tier.
  const asked = modelChoiceOf(first(sp.model));
  const askedProvider = asked?.provider ?? providerParam(first(sp.provider));
  const askedTier = asked?.tier ?? tierParam(first(sp.tier));

  // "Ask every time" starts with what will be sent: the preview is prepared on arrival and shown at its own address.
  let prepared: Problem | null = null;
  if (every && !previewId) {
    const made = await apiTry<AiPreviewResponse>('/v1/ai/preview', {
      method: 'POST',
      body: {
        sourceId: source.id,
        task: PAGE_TASK,
        ...(askedProvider ? { provider: askedProvider } : {}),
        ...(askedTier ? { tier: askedTier } : {}),
        ...(part ? { startChar: part.start, endChar: part.end } : {}),
      },
    });
    if (made.ok) redirect(previewAddress(source.id, sp, made.data));
    prepared = made.problem;
  }

  // The preview this page shows, and whether it was used: after a press without JavaScript the page is drawn again with
  // the preview used, and the send form is still drawn in its place so the press's reply shows (AiSendForm). The
  // provider then comes from the address, which names it with the preview (previewAddress).
  const shown = preview?.ok && preview.data.sourceId === source.id ? preview.data : null;
  const usedProblem = preview && !preview.ok && preview.problem.code === 'preview_used' ? preview.problem : null;
  const textLength = source.currentRevision.contentText.length;
  const layout = reading.ok && reading.data.revision.isCurrent ? reading.data.layout : null;

  // The model on the page: the preview's, else the one asked for, else the usual.
  const currentProvider = shown?.provider ?? askedProvider ?? defaultProvider ?? providers[0]?.provider ?? null;
  const currentTier: AiTier = shown?.tier ?? askedTier ?? taskTier;
  const currentModel = shown?.model ?? providers.find(p => p.provider === currentProvider)?.tiers.find(t => t.tier === currentTier)?.model ?? null;
  const providerName = currentProvider ? PROVIDER_LABEL[currentProvider] ?? currentProvider : '';
  const span = shown ? { start: shown.startChar, end: shown.endChar } : part ?? { start: 0, end: textLength };

  // A link to the whole file or to the passage keeps the mode and the model, and the passage the Reader passed.
  const kept: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(sp)) if (!CHOICE_NAMES.has(name)) kept[name] = first(value);
  const model = { provider: currentProvider ?? undefined, tier: currentTier !== taskTier ? currentTier : undefined };
  const wholeHref = aiPageHref(source.id, { ...kept, ...model, ...(passage ? { start: passage.start, end: passage.end, part: 'whole' } : {}) });
  const passageHref = passage ? aiPageHref(source.id, { ...kept, ...model, start: passage.start, end: passage.end }) : null;
  const partSwitch = (
    <nav className={styles.switch} aria-label="Which part to send" data-testid="ai-part-switch">
      <a href={wholeHref} aria-current={part ? undefined : 'true'} data-part="whole">
        The whole file
      </a>
      {passageHref ? (
        <a href={passageHref} aria-current={part ? 'true' : undefined} data-part="passage">
          The picked passage
        </a>
      ) : null}
    </nav>
  );
  const maxInput = status.ok ? status.data.maxInputChars : null;
  // "The whole file: messages 1 to 14: 9,870 characters, of at most 100,000 for one request."
  const partSaid = capitalised(partWords(span, textLength, layout));
  const partCounted = partSaid.endsWith(' characters') ? partSaid : `${partSaid}: ${(span.end - span.start).toLocaleString('en-US')} characters`;
  const partSentence = (
    <>
      {partCounted}
      {maxInput ? `, of at most ${maxInput.toLocaleString('en-US')} for one request` : ''}.
      {!passage ? (
        <span className="hint">
          {' '}
          To send one passage, <a href={reader}>select it in the Reader</a> and choose Find decisions with AI.
        </span>
      ) : null}
    </>
  );
  const partRow = (
    <div>
      <dt>Which part</dt>
      <dd data-testid="ai-part">{partSentence}</dd>
      <dd className={styles.rowAction}>{partSwitch}</dd>
    </div>
  );

  // "Change": every model of every provider set up, the usual one marked, the others with their cost against it.
  const groups: ModelGroup[] = providers.map(p => {
    const usualMax = p.tiers.find(t => t.tier === taskTier)?.perRequestMaxUsd ?? null;
    return {
      provider: p.provider,
      label: PROVIDER_LABEL[p.provider] ?? p.provider,
      options: AI_TIERS.map(tier => {
        const t = p.tiers.find(x => x.tier === tier);
        const usable = t?.available ?? false;
        const notAllowed = tier === 'top' && !maySpend;
        const note = !usable
          ? 'not set up on this POII'
          : notAllowed
            ? 'only someone allowed Most capable'
            : tier === taskTier
              ? `the usual for ${labelOf(aiTaskTerms, PAGE_TASK).toLowerCase()}`
              : costAgainstUsual(t?.perRequestMaxUsd, usualMax) ?? '';
        return {
          value: `${p.provider}:${tier}`,
          name: `${tierLabel(tier)}${t?.model ? ` · ${modelName(t.model)}` : ''}`,
          note,
          disabled: !usable || notAllowed,
          checked: p.provider === currentProvider && tier === currentTier,
        };
      }),
    };
  });

  const whatCard = (
    <section className={`card ${styles.part}`} aria-labelledby="ai-what-heading" data-testid="ai-preview">
      <h2 id="ai-what-heading">What will be sent</h2>
      <dl className={styles.rows} data-testid="ai-preview-facts">
        <div>
          <dt>The file</dt>
          <dd>{source.title}</dd>
        </div>
        <div>
          <dt>What for</dt>
          <dd data-code={PAGE_TASK} title={codeTitle(aiTaskTerms, PAGE_TASK)}>
            {labelOf(aiTaskTerms, PAGE_TASK)}: it drafts decisions, requirements, facts and open questions from the text.
          </dd>
        </div>
        <div>
          <dt>To which model</dt>
          <dd data-testid="ai-preview-model" data-tier={currentTier}>
            {providerName ? `${providerName} · ` : ''}
            <span data-code={currentTier} title={codeTitle(aiTierTerms, currentTier)}>{tierLabel(currentTier)}</span>
            {currentModel ? ` · ${modelName(currentModel)}` : ''}
            {currentTier === taskTier ? (
              <span className="hint"> (the usual for {labelOf(aiTaskTerms, PAGE_TASK).toLowerCase()})</span>
            ) : (
              <span className="hint"> (chosen; the usual is {tierLabel(taskTier)})</span>
            )}
          </dd>
          {groups.length ? (
            <dd className={styles.rowAction}>
              <ModelChange
                id="ai-model-menu"
                action={aiPageHref(source.id)}
                keep={{ ...kept, ...(passage ? { start: passage.start, end: passage.end, part: part ? undefined : 'whole' } : {}) }}
                groups={groups}
              />
            </dd>
          ) : null}
        </div>
        {partRow}
        {shown ? (
          <div>
            <dt>Estimate</dt>
            <dd>
              At most <strong className={styles.figure} data-testid="ai-estimate">{formatUsd(shown.estimatedCostUsd)}</strong>, for about{' '}
              {shown.inputTokensEstimate.toLocaleString('en-US')} tokens in and at most {shown.maxOutputTokens.toLocaleString('en-US')} out;{' '}
              {pricesAsOf(shown.priceVersion)}.
              {comparedWords(shown.estimatedCostUsd, shown.comparedToDefault) ? (
                <span className="hint" data-testid="ai-compared">
                  {' '}
                  {capitalised(comparedWords(shown.estimatedCostUsd, shown.comparedToDefault)!)}.
                </span>
              ) : null}
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Stays out</dt>
          <dd>
            Anything marked never send to AI, your other files, your records and your account. The request carries the text below, a fixed
            answer format, the model&apos;s name and a limit on the answer&apos;s length, and nothing else.
          </dd>
        </div>
      </dl>
      {shown ? (
        <>
          <h3>Exactly the text that will be sent</h3>
          {/* Its own scroll box: focusable and named, so the keyboard can scroll it too. */}
          <pre className="source" data-testid="ai-prompt" role="region" aria-label="The text that will be sent" tabIndex={0}>
            {shown.promptText}
          </pre>
          <TechnicalDetails
            testId="ai-preview-technical"
            rows={[
              ['Length', `${shown.promptText.length.toLocaleString('en-US')} characters`],
              ['SHA-256', shown.promptSha256],
              ['Preview id', shown.previewId],
              ['Model id', shown.model],
              ['Characters of the file', `${shown.startChar}–${shown.endChar}`],
              ['This preview ends', formatTime(shown.expiresAt)],
              ['Codes', `${shown.task} · ${shown.tier}`],
            ]}
          />
        </>
      ) : null}
      {prepared ? (
        <>
          <ProblemNotice problem={prepared} title="POII could not prepare what would be sent. Nothing was sent." />
          {explainAiCode(prepared.code) ? <p className="hint">{explainAiCode(prepared.code)}</p> : null}
        </>
      ) : null}
      {preview && !preview.ok && !usedProblem ? (
        <>
          <ProblemNotice problem={preview.problem} title="That preview cannot be shown." />
          {explainAiCode(preview.problem.code) ? <p className="hint">{explainAiCode(preview.problem.code)}</p> : null}
          <p>
            <a href={aiPageHref(source.id, { ...kept, ...model, ...(passage ? { start: passage.start, end: passage.end, part: part ? undefined : 'whole' } : {}) })}>
              Prepare a new preview
            </a>
          </p>
        </>
      ) : null}
      {preview?.ok && preview.data.sourceId !== source.id ? (
        <p className="notice danger" role="alert" data-testid="ai-preview-mismatch">
          That preview belongs to another source, so it is not shown here. <a href={aiPageHref(source.id)}>Start over</a>.
        </p>
      ) : null}
    </section>
  );

  // ADR-0019 §5: "Approve again" names the approval it replaces: the page then shows the scope to approve, even while
  // that one is in force.
  const renewing = mode === 'once' && !!once && first(sp.replaces) === once.id;
  const consent = mode === 'once' ? (renewing ? null : once) : mode === 'standing' ? standing : null;
  const canGrant = consents.ok && consents.data.canGrant;
  const spanNumbers = { start: part?.start, end: part?.end };
  const modeHref = (m: AskMode) => aiPageHref(source.id, { mode: m, ...spanNumbers });
  const modes: Array<{ mode: AskMode; meaning: string }> = [
    { mode: 'every_request', meaning: 'POII shows exactly what it would send, and sends nothing until you press Send.' },
    { mode: 'once', meaning: 'You approve once for this file, within a spending limit and until a time. POII then finds decisions in it without asking again.' },
    ...(standing ? [{ mode: 'standing' as const, meaning: 'The standing approval for the whole workspace covers this file.' }] : []),
  ];

  const howCard = (
    <section className={`card ${styles.part}`} aria-labelledby="ai-ask-heading" data-testid="ai-ask" data-mode={mode}>
      <h2 id="ai-ask-heading">How POII asks</h2>
      <ul className={styles.modes}>
        {modes.map(m => (
          <li key={m.mode}>
            <a
              className={styles.mode}
              href={modeHref(m.mode)}
              aria-current={m.mode === mode ? 'true' : undefined}
              data-mode={m.mode}
              data-testid="ai-ask-mode"
              title={codeTitle(aiConsentModeTerms, m.mode)}
            >
              <span className={styles.modeName}>{labelOf(aiConsentModeTerms, m.mode)}</span>
              <span className={styles.modeMeaning}>{m.meaning}</span>
            </a>
          </li>
        ))}
      </ul>
      <p className="hint">
        An approval lets POII send and spend within its scope. It confirms nothing: every draft waits for a person to confirm it.
        Material marked never send to AI is never sent, whatever an approval says. <a href="/settings/ai#approvals">Your AI approvals</a>.
      </p>
      {first(sp.withdrawn) ? (
        <p className="notice ok" role="status" data-testid="ai-withdrawn">
          Your approval is withdrawn. POII asks again from the next request; a request already on its way finishes and is counted.
        </p>
      ) : null}
      {every && (once ?? standing) ? (
        <p className="hint" data-testid="ai-every-time-note">
          This time POII asks every time. Your approval ({labelOf(aiConsentModeTerms, (once ?? standing)!.mode)}) stays in force:{' '}
          <a href={modeHref((once ?? standing)!.mode)}>use it instead</a>.
        </p>
      ) : null}
    </section>
  );

  // K7: what is left today and this month with the provider on the page; AI spending has every provider and model.
  const leftProvider = shown?.provider ?? consent?.provider ?? currentProvider;
  const usedWith = usage.ok && leftProvider ? usage.data.providers.find(u => u.provider === leftProvider) : undefined;
  const daily = shown ? { left: shown.remainingDailyCapUsd, cap: shown.dailyCapUsd } : usedWith ? { left: usedWith.daily.remainingUsd, cap: usedWith.daily.capUsd } : null;
  const monthly = shown ? { left: shown.remainingCapUsd, cap: shown.monthlyCapUsd } : usedWith ? { left: usedWith.remainingUsd, cap: usedWith.capUsd } : null;
  const leftName = leftProvider ? PROVIDER_LABEL[leftProvider] ?? leftProvider : '';
  const leftCard = (
    <section className={`card ${styles.part}`} aria-labelledby="ai-usage-heading" data-testid="ai-left">
      <h2 id="ai-usage-heading">What is left</h2>
      {daily && monthly ? (
        <dl className={styles.rows} data-testid="ai-left-rows" data-provider={leftProvider ?? undefined}>
          <div>
            <dt>Today</dt>
            <dd data-testid="ai-remaining-daily">
              <strong className={styles.figure}>{leftOf(daily.left, daily.cap)}</strong> with {leftName}.
              {usage.ok ? ` Today starts again at ${formatTime(usage.data.dayResetsAt)}.` : ''}
            </dd>
          </div>
          <div>
            <dt>This month</dt>
            <dd data-testid="ai-remaining">
              <strong className={styles.figure}>{leftOf(monthly.left, monthly.cap)}</strong> with {leftName}.
              {usage.ok ? ` The month starts again on ${formatDay(usage.data.monthResetsAt)}.` : ''}
            </dd>
          </div>
        </dl>
      ) : !usage.ok ? (
        <ProblemNotice problem={usage.problem} title="What is left could not be loaded." />
      ) : (
        <p className="hint">No AI provider is set up on this POII.</p>
      )}
      <p className={styles.ends}>
        <a href="/settings/ai">Open AI spending: limits, models and prices</a>
      </p>
    </section>
  );

  // Send, docked at the foot: what it sends, to which model, the most it may cost and what is left today.
  const summary = shown
    ? `${part ? 'One passage' : 'The whole file'} to ${modelName(shown.model)}, at most ` +
      `${formatUsd(shown.estimatedCostUsd)}. Left today ${formatUsd(shown.remainingDailyCapUsd)}.`
    : undefined;

  return (
    <section className={styles.check} data-testid="ai-check-page">
      {header}
      {every && !usedProblem ? whatCard : null}
      {usedProblem ? null : howCard}
      {!every ? (
        <ConsentModeSection
          mode={mode}
          consent={consent}
          canGrant={canGrant}
          consentsProblem={consents.ok ? null : consents.problem}
          source={source}
          status={status.ok ? status.data : null}
          usage={usage.ok ? usage.data : null}
          taskTier={taskTier}
          maySpend={maySpend}
          asked={{
            provider: first(sp.provider),
            tier: first(sp.tier),
            keep: first(sp.keep),
            replaces: first(sp.replaces),
            ceiling: first(sp.ceiling),
          }}
          myConsents={consents.ok ? consents.data.consents.filter(c => c.grantedByActorId === actorId) : []}
          startChar={part ? String(part.start) : ''}
          endChar={part ? String(part.end) : ''}
          partRow={<dl className={styles.rows}>{partRow}</dl>}
        />
      ) : null}
      {usedProblem ? null : leftCard}
      <p className="hint">
        Prefer to do it yourself? <a href={manualPathHref(source.id, part?.start, part?.end)}>Add records by hand</a>.
      </p>
      {every && (shown || usedProblem) ? (
        <AiSendForm
          previewId={shown?.previewId ?? previewId ?? ''}
          sourceId={source.id}
          runId={crypto.randomUUID()}
          providerLabel={shown ? PROVIDER_LABEL[shown.provider] ?? shown.provider : providerNamed(first(sp.provider))}
          startChar={part?.start}
          endChar={part?.end}
          blockedBy={shown ? capWarning(shown) : null}
          resetsAt={usage.ok ? { daily: usage.data.dayResetsAt, monthly: usage.data.monthResetsAt } : null}
          reuse={shown?.reuse ?? null}
          estimate={shown ? formatUsd(shown.estimatedCostUsd) : null}
          used={usedProblem}
          summary={summary}
          cancelHref={reader}
        />
      ) : null}
    </section>
  );
}

/** A provider the address names, or undefined. */
function providerParam(value: string | undefined): 'anthropic' | 'openai' | undefined {
  return value === 'anthropic' || value === 'openai' ? value : undefined;
}

/** A tier the address names, or undefined. */
function tierParam(value: string | undefined): AiTier | undefined {
  return AI_TIERS.find(t => t === value);
}

function numberOrUndefined(value: string | undefined): number | undefined {
  return value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined;
}

/** The name of a provider the address names (previewAddress puts it there), or '' for anything else. */
function providerNamed(value: string | undefined): string {
  return value !== undefined && Object.hasOwn(PROVIDER_LABEL, value) ? PROVIDER_LABEL[value]! : '';
}

type Status = AiStatusResponse;
type Usage = AiUsageResponse;

/** What is left today and this month with one provider: "$1.98 of $2.00 today, $19.50 of $20.00 this month". */
function leftWords(usage: Usage | null, provider: string): string | null {
  const used = usage?.providers.find(u => u.provider === provider);
  return used ? `${leftOf(used.daily.remainingUsd, used.daily.capUsd)} today, ${leftOf(used.remainingUsd, used.capUsd)} this month` : null;
}

/**
 * ADR-0019 §5, "each later send": one line for the approval in force (its scope, what it has spent, what is left of its
 * limit, its end, and what is left today and this month), with "Ask every time instead" for this run and "Withdraw".
 */
function ConsentLine({ consent, usage, sourceId, span }: { consent: AiConsentView; usage: Usage | null; sourceId: string; span: { start?: number; end?: number } }) {
  const left = leftWords(usage, consent.provider);
  const renewHref = consent.mode === 'once'
    ? `${aiPageHref(sourceId, {
      mode: 'once', provider: consent.provider, tier: consent.tasks.find(t => t.task === PAGE_TASK)?.tier, replaces: consent.id, ...span,
    })}#ask-once`
    : '/settings/ai#standing';
  return (
    <>
      <h2 id="ai-approval-heading">Your approval</h2>
      <div className="notice ok" data-testid="ai-consent-line" data-consent={consent.id} data-mode={consent.mode}>
        <p>
          <strong data-code={consent.mode} title={codeTitle(aiConsentModeTerms, consent.mode)}>{labelOf(aiConsentModeTerms, consent.mode)}</strong> ·{' '}
          {consent.subject.kind === 'workspace' ? 'Whole workspace' : 'This source'} · {PROVIDER_LABEL[consent.provider] ?? consent.provider} ·{' '}
          {consentModelsWords(consent.tasks)} · <span data-testid="ai-consent-spent">{consentUseWords(consent)}</span> · {consentTimeWords(consent)}
          {left ? <> · left with {PROVIDER_LABEL[consent.provider] ?? consent.provider}: {left}</> : null}.
        </p>
        {consent.needsRenewal ? (
          <p className="hint" data-testid="ai-consent-renewal" data-code={consent.needsRenewal}>
            <strong>{labelOf(aiConsentRenewalTerms, consent.needsRenewal)}:</strong> POII will ask again. {aiConsentRenewalTerms[consent.needsRenewal].meaning}{' '}
            <a href={renewHref}>Approve again</a>
          </p>
        ) : null}
        <div className="row">
          <a href={aiPageHref(sourceId, { mode: 'every_request', ...span })} data-testid="ai-ask-every-time">
            Ask every time instead
          </a>
          <ActionForm action={withdrawConsentAction} className="bare inline" aria-label="Withdraw your approval" testId="ai-withdraw-form">
            <input type="hidden" name="consentId" value={consent.id} />
            <input type="hidden" name="back" value={aiPageHref(sourceId)} />
            <SubmitButton className="secondary compact">Withdraw</SubmitButton>
          </ActionForm>
          <a href={`/settings/ai/approvals/${encodeURIComponent(consent.id)}`}>What it was used for</a>
        </div>
      </div>
    </>
  );
}

type Asked = { provider?: string; tier?: string; keep?: string; replaces?: string; ceiling?: string };

/** The tiers a `keep` parameter names that the chosen provider can use, without the chosen one. */
function keptTiers(keep: string | undefined, tier: AiTier, usable: (tier: AiTier) => boolean): AiTier[] {
  const named = new Set((keep ?? '').split(',').map(t => t.trim()));
  return AI_TIERS.filter(t => named.has(t) && t !== tier && usable(t));
}

/**
 * "How POII asks" is "Ask once" or "Standing approval": with an approval in force, its line and "Find decisions"; else
 * the scope to approve (ADR-0019 §5, "once, when approving") and "Approve and find decisions". The form sits in the
 * same place in both, so its reply stays on screen when the page is drawn again with the new approval's line.
 */
function ConsentModeSection(props: {
  mode: 'once' | 'standing';
  consent: AiConsentView | null;
  canGrant: boolean;
  consentsProblem: Problem | null;
  source: SourceDetail;
  status: Status | null;
  usage: Usage | null;
  taskTier: AiTier;
  maySpend: boolean;
  asked: Asked;
  myConsents: AiConsentView[];
  startChar: string;
  endChar: string;
  /** "Which part", with the switch between the whole file and the picked passage. */
  partRow: ReactNode;
}) {
  const { source, status, consent } = props;
  // A new key for every drawing of the form: one press sends once (ADR-0019 §5).
  const runId = crypto.randomUUID();
  const providers = status ? status.providers.filter(p => p.configured) : [];
  const span = { start: numberOrUndefined(props.startChar), end: numberOrUndefined(props.endChar) };
  const common = {
    sourceId: source.id,
    runId,
    startChar: props.startChar,
    endChar: props.endChar,
    textLength: source.currentRevision.contentText.length,
    maxInputChars: status?.maxInputChars ?? null,
  };
  let head: ReactNode = null;
  let form: ReactNode = null;

  if (consent) {
    head = <ConsentLine consent={consent} usage={props.usage} sourceId={source.id} span={span} />;
    const offered = status?.providers.find(p => p.provider === consent.provider);
    const named = consent.tasks.filter(t => t.task === PAGE_TASK);
    const tiers: TierChoice[] = AI_TIERS.map(tier => {
      const inScope = named.find(t => t.tier === tier);
      const usable = offered?.tiers.find(t => t.tier === tier)?.available ?? false;
      const note = inScope ? modelName(inScope.model) : 'not in your approval: POII asks again';
      return {
        tier,
        label: `${tierLabel(tier)} (${note}${usable ? '' : ', not set up'})`,
        disabled: !usable || (tier === 'top' && !props.maySpend),
      };
    });
    form = (
      <AiRunForm
        key="run"
        intent="consent"
        {...common}
        provider={consent.provider}
        providerLabel={PROVIDER_LABEL[consent.provider] ?? consent.provider}
        consentId={consent.id}
        consentMode={consent.mode}
        tiers={tiers}
        defaultTier={named.some(t => t.tier === props.taskTier) ? props.taskTier : named[0]?.tier ?? props.taskTier}
      />
    );
  } else if (props.consentsProblem) {
    head = <ProblemNotice problem={props.consentsProblem} title="Your approvals could not be loaded, so nothing can be sent under one." />;
  } else if (!props.canGrant) {
    head = (
      <p className="notice" role="status" data-testid="ai-once-not-allowed">
        Only someone who may spend on AI gives an approval. <a href={aiPageHref(source.id, { mode: 'every_request', ...span })}>Ask every time</a>{' '}
        instead: you can still prepare a preview and see exactly what would be sent.
      </p>
    );
  } else {
    const asked = props.asked;
    const provider = providers.find(p => p.provider === asked.provider) ?? providers.find(p => p.provider === status?.defaultProvider) ?? providers[0];
    const usable = (tier: AiTier) => provider?.tiers.find(t => t.tier === tier)?.available ?? false;
    const askedTier = AI_TIERS.find(t => t === asked.tier);
    const tier: AiTier = askedTier && usable(askedTier) && (askedTier !== 'top' || props.maySpend) ? askedTier : props.taskTier;
    const chosen = provider?.tiers.find(t => t.tier === tier);
    // Approving again replaces the person's approval for this source and provider, keeping the models it named.
    const replaced = props.myConsents.find(c =>
      c.id === asked.replaces && c.mode === 'once' && c.subject.kind === 'source' && c.subject.id === source.id && c.provider === provider?.provider);
    const keep = replaced ? keptTiers(asked.keep, tier, usable) : [];
    // ADR-0021 §8: the API replaces the person's approval of this source and provider that is in force, whatever it names, so
    // what that one names for other tasks (organising) is kept, never dropped by approving for finding decisions.
    const inForce = replaced ?? props.myConsents.find(c =>
      c.state === 'in_force' && c.mode === 'once' && c.subject.kind === 'source' && c.subject.id === source.id && c.provider === provider?.provider);
    const otherTasks = inForce ? inForce.tasks.filter(t => t.task !== PAGE_TASK) : [];
    const ceiling = /^\d{1,4}(?:\.\d{1,2})?$/.test(asked.ceiling ?? '') ? Number(asked.ceiling).toFixed(2) : (AI_CONSENT_DEFAULT_CEILING_USD.once ?? 1).toFixed(2);
    const perRequest = [tier, ...keep].map(t => provider?.tiers.find(x => x.tier === t)?.perRequestMaxUsd ?? null);
    const perRequestMax = perRequest.every(v => v !== null) ? Math.max(...(perRequest as number[])) : null;
    const hidden = { mode: 'once', start: span.start, end: span.end, keep: keep.length ? keep.join(',') : undefined, replaces: replaced?.id, ceiling: asked.ceiling };
    head = (
      <div data-testid="ai-once-scope">
        <h2 id="ask-once">1. What you approve</h2>
        <p>
          With &ldquo;Ask once&rdquo; you approve once for this source. Until the approval ends or you withdraw it, POII finds decisions in
          this source within the scope below without asking again, and each reply shows exactly what was sent. An approval confirms
          nothing: every draft waits for a person to confirm it.
        </p>
        {replaced ? (
          <p className="hint" data-testid="ai-approve-again-note">
            This replaces your earlier approval for this source{keep.length ? ` and keeps ${keep.map(tierLabel).join(' and ')}` : ''}.
          </p>
        ) : null}
        {otherTasks.length ? (
          <p className="hint" data-testid="ai-approve-keeps-other">
            Your approval for this source with {PROVIDER_LABEL[inForce!.provider] ?? inForce!.provider} also names {consentModelsWords(otherTasks)}.
            Approving here replaces it and keeps that as it is.
          </p>
        ) : null}
        {provider ? (
          <form method="get" action={aiPageHref(source.id)} className={styles.choose} aria-label="Choose the provider and model to approve">
            {Object.entries(hidden).map(([name, value]) => (value === undefined || value === '' ? null : <input key={name} type="hidden" name={name} value={String(value)} />))}
            <div>
              <label htmlFor="once-provider">AI provider</label>
              <select id="once-provider" name="provider" defaultValue={provider.provider}>
                {providers.map(p => (
                  <option key={p.provider} value={p.provider}>
                    {PROVIDER_LABEL[p.provider] ?? p.provider}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="once-tier">Model</label>
              <select id="once-tier" name="tier" defaultValue={tier}>
                {AI_TIERS.map(t => (
                  <option key={t} value={t} disabled={!usable(t) || (t === 'top' && !props.maySpend)} title={codeTitle(aiTierTerms, t)}>
                    {`${tierLabel(t)}${t === props.taskTier ? ` (the usual for ${labelOf(aiTaskTerms, PAGE_TASK).toLowerCase()})` : ''}${!usable(t) ? ' (not set up)' : ''}`}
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
        {provider && chosen?.available ? (
          <dl className="meta" data-testid="ai-once-scope-list">
            <div>
              <dt>Source</dt>
              <dd>{source.title}</dd>
            </div>
            <div>
              <dt>Task</dt>
              <dd data-code={PAGE_TASK}>{labelOf(aiTaskTerms, PAGE_TASK)}</dd>
            </div>
            <div>
              <dt>Provider and model</dt>
              <dd data-testid="ai-once-model" data-tier={tier}>
                {PROVIDER_LABEL[provider.provider] ?? provider.provider} · {tierLabel(tier)} · {modelName(chosen.model)}
                {keep.length ? (
                  <span className="hint">
                    {' '}
                    and {keep.map(t => `${tierLabel(t)} (${modelName(provider.tiers.find(x => x.tier === t)?.model ?? '')})`).join(' and ')}
                  </span>
                ) : null}
              </dd>
            </div>
            <div>
              <dt>Prices</dt>
              <dd>{status ? pricesAsOf(status.priceVersion) : '—'}</dd>
            </div>
            <div>
              <dt>The most one request can cost</dt>
              <dd data-testid="ai-per-request-max">{perRequestMax !== null ? formatUsd(perRequestMax) : 'not known'}</dd>
            </div>
            <div>
              <dt>Left today and this month</dt>
              <dd data-testid="ai-once-left">{leftWords(props.usage, provider.provider) ?? '—'}</dd>
            </div>
          </dl>
        ) : (
          <p className="notice warn" role="status" data-testid="ai-once-unavailable">
            {provider ? `${tierLabel(tier)} is not set up for ${PROVIDER_LABEL[provider.provider] ?? provider.provider} on this POII.` : 'No AI provider is set up on this POII.'}{' '}
            Choose another model or provider, or ask the owner to set one up.
          </p>
        )}
        <p className="hint">
          Your approval&apos;s own spending limit and when it ends are in the form below. A change of model or prices in POII&apos;s
          settings, another model or more than this source makes POII ask again.
        </p>
      </div>
    );
    if (provider && chosen?.available) {
      form = (
        <AiRunForm
          key="run"
          intent="approve"
          {...common}
          provider={provider.provider}
          providerLabel={PROVIDER_LABEL[provider.provider] ?? provider.provider}
          tier={tier}
          keep={keep.length ? keep.join(',') : undefined}
          replaces={replaced?.id}
          otherTasks={otherTasks.map(t => `${t.task}:${t.tier}`)}
          ceilingDefault={ceiling}
          expiry={expiryChoices('once', AI_CONSENT_EXPIRY_HOURS)}
          perRequestMax={perRequestMax !== null ? formatUsd(perRequestMax) : null}
          maxCeiling={formatUsd(AI_CONSENT_MAX_CEILING_USD)}
        />
      );
    }
  }

  return (
    <section className={`card ${styles.part} ${styles.sending}`} aria-label={consent ? 'Your approval' : 'What you approve'} data-testid="ai-consent-mode" data-mode={props.mode}>
      {head}
      {props.partRow}
      {consent || form ? <h2>{consent ? 'Find decisions' : '2. Find decisions'}</h2> : null}
      {form}
    </section>
  );
}
