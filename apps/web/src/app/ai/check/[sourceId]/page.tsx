// "Check before it is sent" for finding decisions in one file (ADR-0023 §5: the fold of `/sources/[id]/ai`, which now
// leads here with its query). It starts from the Reader ("Find decisions in this file"). In the New look (ADR-0023 §3):
// the choice of how POII asks first, then what will be sent, then what is left today and this month with the models and
// their prices folded, each a card. One column on every device; Send stays in the page's flow, under what it sends.
//
// #13 AI: per-action preview page (BUILD-BASELINE §4.2). Shows exactly the text that would be sent, the
// provider, the model, the estimated cost and what is left of the daily and the monthly limit (ADR-0015 §11).
// Nothing is sent until "Send"; the reply then shows its cost (AiSendForm). ADR-0018: the task's own tier of model is
// chosen unless the person picks another; the preview names the task, the tier, the model, the price against the
// task's own tier and the date of the prices.
//
// ADR-0019: "How POII asks", above step 1. "Ask every time" is the preview flow above. "Ask once": the page shows the
// scope (§5) and "Approve and find decisions" gives an approval for this source and sends at once. With an approval in
// force (a `once` for this source, or a `standing` for the workspace) the page starts with it: one line names it, with
// "Ask every time instead" (this run only) and "Withdraw", and "Find decisions" sends under it. "Standing approval"
// shows only while one covers the request. Every reply shows the candidates, the cost with the approval's part and
// what was sent (AiResult). An approval is to send and to spend, never a record's approval: every draft waits for a
// person to confirm it.
//
// ADR-0018 §6: a preview for exactly the request of a stored answer says when it was made and what it cost then, with
// "Use it" (nothing sent, nothing spent) and "Run again" (AiSendForm); under an approval the form says a stored answer
// is used when POII holds one, with "Run again instead" (AiRunForm).
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import {
  AI_CONSENT_DEFAULT_CEILING_USD, AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, type AiConsentsResponse, type AiConsentView,
  type AiPreviewResponse, type AiStatusResponse, type AiTier, type AiUsageResponse, type MeResponse, type SourceDetail,
} from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AiModelsTable } from '@/components/AiModelsTable';
import { ProblemNotice } from '@/components/ProblemNotice';
import {
  consentModelsWords, consentsCovering, consentTimeWords, consentUseWords, expiryChoices, pickConsent, startingMode, type AskMode,
} from '@/lib/ai-consent';
import { AI_TIERS, comparedWords, leftOf, pricesAsOf, tierLabel } from '@/lib/ai-spending';
import { apiTry, type Problem } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { aiConsentModeTerms, aiConsentRenewalTerms, aiTaskTerms, aiTierTerms, codeTitle, labelOf } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { withdrawConsentAction } from '../../../settings/ai/actions';
import { previewAiAction } from '../../actions';
import styles from '../../ai.module.css';
import { AiRunForm, type TierChoice } from '../../AiRunForm';
import { AiSendForm } from '../../AiSendForm';
import { aiAvailability, aiPageHref, capWarning, explainAiCode, formatUsd, manualPathHref, PAGE_TASK } from '../../logic';

export const metadata: Metadata = { title: 'Check before it is sent' };

type Params = Promise<{ sourceId: string }>;

/** The name of this page, and of the action that leads to it from the Reader. */
const TITLE = 'Check before it is sent';
const ACTION = 'Find decisions in this file';

const PROVIDER_LABEL: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI' };

export default async function CheckPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { sourceId: id } = await params;
  const sp = await searchParams;
  const [detail, me] = await Promise.all([
    apiTry<SourceDetail>(`/v1/sources/${encodeURIComponent(id)}`),
    apiTry<MeResponse>('/v1/me'),
  ]);
  const back = `/sources/${encodeURIComponent(id)}`;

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

  const header = (
    <>
      <p className="crumbs">
        <a href="/sources">Sources</a> / <a href={back}>{source.title}</a> / <span>{ACTION}</span>
      </p>
      <h1>{TITLE}</h1>
      <p className="lede">
        An AI reads the part of this file you choose and drafts facts, requirements, decisions and questions from it. With
        &ldquo;Ask every time&rdquo; nothing leaves POII until you press Send; with an approval, POII sends within the scope you
        approved. You see what may be sent, and what it may cost, before anything is sent, and every reply shows exactly what was sent.
      </p>
      <p className="hint">
        A request carries only the text of the part you chose plus a fixed output schema, the model name and a token limit. Every
        draft is saved awaiting review, marked &ldquo;Drafted by AI&rdquo;, and counts only once a person confirms it.
      </p>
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
            Only the owner can change this, on the source page (&ldquo;Allow sending to AI&rdquo;). Adding records by hand works as usual.
          </div>
        </div>
        <p>
          <a href={back}>Back to the source</a> to add records by hand.
        </p>
      </section>
    );
  }

  if (availability === 'off') {
    return (
      <section className={styles.check}>
        {header}
        <div className="notice" role="status" data-testid="ai-unavailable" data-reason="off">
          <strong>AI is off on this POII instance.</strong> Adding records by hand works without it. To switch it on, the person
          who runs POII sets <span className="mono">POII_AI_ENABLED=true</span> and an Anthropic or OpenAI key.
        </div>
        {!me.ok ? <ProblemNotice problem={me.problem} title="Whether AI is on could not be checked." /> : null}
        <p>
          <a href={manualPathHref(source.id, numberOrUndefined(startParam), numberOrUndefined(endParam))}>Back to the source</a> to
          add records by hand.
        </p>
      </section>
    );
  }

  const [status, usage, preview, consents] = await Promise.all([
    apiTry<AiStatusResponse>('/v1/ai/status'),
    apiTry<AiUsageResponse>('/v1/ai/usage'),
    previewId ? apiTry<AiPreviewResponse>(`/v1/ai/previews/${encodeURIComponent(previewId)}`) : Promise.resolve(null),
    apiTry<AiConsentsResponse>('/v1/ai/consents'),
  ]);
  const providers = status.ok ? status.data.providers.filter(p => p.configured) : [];
  // ADR-0018: the task's own tier unless the person chose another; Most capable only for someone allowed it. ADR-0022:
  // that is `ai_top_tier` (the owner, or an approver whose allowance includes it); `maySpend` decides only Most capable.
  const taskTier = (status.ok ? status.data.tasks.find(t => t.task === PAGE_TASK)?.tier : undefined) ?? 'mid';
  const shownTier = preview?.ok ? preview.data.tier : taskTier;
  const maySpend = me.ok && (me.data.allowed?.includes('ai_top_tier') ?? false);
  const usable = (tier: string) => !status.ok || providers.some(p => p.tiers.some(t => t.tier === tier && t.available));
  // The preview this page shows, and whether it was used: after a press without JavaScript the page is drawn again with
  // the preview used, and the send form is still drawn in its place so the press's reply shows (AiSendForm). The part
  // of the source and the provider then come from the address, which names them with the preview (previewAiAction).
  const shown = preview?.ok && preview.data.sourceId === source.id ? preview.data : null;
  const usedProblem = preview && !preview.ok && preview.problem.code === 'preview_used' ? preview.problem : null;
  const shownStart = preview?.ok ? String(preview.data.startChar) : startParam ?? '';
  const shownEnd = preview?.ok ? String(preview.data.endChar) : endParam ?? '';
  const textLength = source.currentRevision.contentText.length;

  // ADR-0019 §1: the approvals of this person in force that cover this source, and the mode the page starts in.
  const actorId = me.ok ? me.data.actor.id : '';
  const covering = consents.ok ? consentsCovering(consents.data.consents, actorId, source.id) : { once: [], standing: [] };
  const defaultProvider = status.ok ? status.data.defaultProvider : null;
  const once = pickConsent(covering.once, defaultProvider);
  const standing = pickConsent(covering.standing, defaultProvider);
  const mode: AskMode = startingMode(first(sp.mode), { once, standing }, !!previewId);
  // "Approve again" names the approval it replaces: the page then shows the scope to approve, even while that one is in force.
  const renewing = mode === 'once' && !!once && first(sp.replaces) === once.id;
  const consent = mode === 'once' ? (renewing ? null : once) : mode === 'standing' ? standing : null;
  const canGrant = consents.ok && consents.data.canGrant;
  const span = { start: numberOrUndefined(shownStart), end: numberOrUndefined(shownEnd) };
  const modeHref = (m: AskMode) => aiPageHref(source.id, { mode: m, ...span });
  const modes: Array<{ mode: AskMode; meaning: string }> = [
    { mode: 'every_request', meaning: 'POII shows exactly what it would send, and sends nothing until you press Send.' },
    { mode: 'once', meaning: 'You approve once for this source, within a scope and a spending limit. POII then finds decisions in it without asking again until the approval ends.' },
    ...(standing ? [{ mode: 'standing' as const, meaning: 'The standing approval for the whole workspace covers this source.' }] : []),
  ];

  return (
    <section className={styles.check} data-testid="ai-check-page">
      {header}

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
        {mode === 'every_request' && (once ?? standing) ? (
          <p className="hint" data-testid="ai-every-time-note">
            This time POII asks every time. Your approval ({labelOf(aiConsentModeTerms, (once ?? standing)!.mode)}) stays in force:{' '}
            <a href={modeHref((once ?? standing)!.mode)}>use it instead</a>.
          </p>
        ) : null}
      </section>

      {mode === 'every_request' ? (
        <>
      <section className={`card ${styles.part}`} aria-labelledby="ai-choose-heading">
      <h2 id="ai-choose-heading">1. Choose what to send</h2>
      <ActionForm action={previewAiAction} aria-label="Prepare AI preview" className="stack">
        <input type="hidden" name="sourceId" value={source.id} />
        <label htmlFor="ai-provider">AI provider</label>
        <select id="ai-provider" name="provider" defaultValue={preview?.ok ? preview.data.provider : status.ok ? status.data.defaultProvider ?? '' : ''}>
          {providers.map(p => (
            <option key={p.provider} value={p.provider}>
              {PROVIDER_LABEL[p.provider] ?? p.provider}
            </option>
          ))}
        </select>
        <label htmlFor="ai-tier">Model</label>
        <select id="ai-tier" name="tier" defaultValue={shownTier} data-testid="ai-tier-choice">
          {AI_TIERS.map(tier => (
            <option key={tier} value={tier} disabled={!usable(tier) || (tier === 'top' && !maySpend)} title={codeTitle(aiTierTerms, tier)}>
              {`${tierLabel(tier)}${tier === taskTier ? ` (the usual for ${labelOf(aiTaskTerms, PAGE_TASK).toLowerCase()})` : ''}${
                !usable(tier) ? ' (not set up)' : tier === 'top' && !maySpend ? ' (only someone allowed Most capable)' : ''
              }`}
            </option>
          ))}
        </select>
        <p className="hint">
          &ldquo;Models and prices&rdquo;, under What is left, names each provider&apos;s model for each choice and its price. Most
          capable costs more; the preview shows how much more before anything is sent.
        </p>
        <div className="inline-fields">
          <div>
            <label htmlFor="ai-start">Start position (optional)</label>
            <input id="ai-start" name="startChar" inputMode="numeric" defaultValue={shownStart} />
          </div>
          <div>
            <label htmlFor="ai-end">End position (optional)</label>
            <input id="ai-end" name="endChar" inputMode="numeric" defaultValue={shownEnd} />
          </div>
        </div>
        <p className="hint">
          Leave both empty to use the whole current revision ({textLength} characters
          {status.ok ? `; at most ${status.data.maxInputChars} per action` : ''}). Selecting text on the source page and choosing this page fills the positions in.
        </p>
        <SubmitButton>Prepare preview</SubmitButton>
      </ActionForm>
      </section>

      {preview && !preview.ok && !usedProblem ? (
        <>
          <ProblemNotice problem={preview.problem} title="That preview cannot be shown." />
          {explainAiCode(preview.problem.code) ? <p className="hint">{explainAiCode(preview.problem.code)}</p> : null}
        </>
      ) : null}

      {preview?.ok && preview.data.sourceId !== source.id ? (
        <p className="notice danger" role="alert" data-testid="ai-preview-mismatch">
          That preview belongs to another source, so it is not shown here. <a href={aiPageHref(source.id)}>Start over</a>.
        </p>
      ) : null}

      {shown || usedProblem ? (
        <section className={`card ${styles.part} ${styles.sending}`} aria-label="What will be sent" data-testid="ai-preview" data-used={usedProblem ? 'true' : undefined}>
          {shown ? <PreviewDetails preview={shown} /> : null}
          <AiSendForm
            previewId={shown?.previewId ?? previewId ?? ''}
            sourceId={source.id}
            runId={crypto.randomUUID()}
            providerLabel={shown ? PROVIDER_LABEL[shown.provider] ?? shown.provider : providerNamed(first(sp.provider))}
            startChar={span.start}
            endChar={span.end}
            blockedBy={shown ? capWarning(shown) : null}
            resetsAt={usage.ok ? { daily: usage.data.dayResetsAt, monthly: usage.data.monthResetsAt } : null}
            reuse={shown?.reuse ?? null}
            estimate={shown ? formatUsd(shown.estimatedCostUsd) : null}
            used={usedProblem}
          />
        </section>
      ) : null}
        </>
      ) : (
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
          startChar={shownStart}
          endChar={shownEnd}
        />
      )}

      <section className={`card ${styles.part}`} aria-labelledby="ai-usage-heading" data-testid="ai-left">
      <h2 id="ai-usage-heading">What is left (today and {usage.ok ? usage.data.month : 'this month'}, UTC)</h2>
      {usage.ok ? (
        // Its own scroll box on a phone, with no button in it: focusable, so the keyboard can scroll it too.
        <div className="table-wrap" role="region" aria-labelledby="ai-usage-heading" tabIndex={0}>
          <table data-testid="ai-usage">
            <thead>
              <tr>
                <th>Provider</th>
                <th>Left today</th>
                <th>Left this month</th>
                <th>Spent this month</th>
              </tr>
            </thead>
            <tbody>
              {usage.data.providers.map(u => {
                const p = status.ok ? status.data.providers.find(s => s.provider === u.provider) : undefined;
                return (
                  <tr key={u.provider} data-provider={u.provider}>
                    <td>{PROVIDER_LABEL[u.provider] ?? u.provider}{p && !p.configured ? <span className="hint"> (not configured)</span> : null}</td>
                    <td data-period="daily">
                      {formatUsd(u.daily.remainingUsd)} of {formatUsd(u.daily.capUsd)}
                    </td>
                    <td data-period="monthly">
                      {formatUsd(u.remainingUsd)} of {formatUsd(u.capUsd)}
                    </td>
                    <td>{formatUsd(u.spentUsd)}{u.reservedUsd > 0 ? <span className="hint"> and {formatUsd(u.reservedUsd)} in progress</span> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <ProblemNotice problem={usage.problem} title="Usage could not be loaded." />
      )}
      <p className="hint">
        Today starts again at {usage.ok ? formatTime(usage.data.dayResetsAt) : 'midnight UTC'}. <a href="/settings/ai">AI spending</a> shows every limit and what was spent.
      </p>

      {/* Folded: AI spending shows the same table. Open, it names each provider's model for each choice and its price. */}
      {status.ok ? (
        <details className={styles.fold} data-testid="ai-models-fold">
          <summary id="ai-models-heading" className="fold">Models and prices</summary>
          <AiModelsTable status={status.data} providers={providers} id="ai-models-heading" />
        </details>
      ) : (
        <ProblemNotice problem={status.problem} title="The models and their prices could not be loaded." />
      )}
      </section>

      <p className="hint">
        Prefer to do it yourself? <a href={manualPathHref(source.id, numberOrUndefined(shownStart), numberOrUndefined(shownEnd))}>Add records by hand</a>.{' '}
        <a href={aiPageHref(source.id)}>Start over</a>.
      </p>
    </section>
  );
}

/**
 * Step 2 of "Ask every time": exactly the text that would be sent, with the task, the provider and model, the part of
 * the source, the estimate against the usual model and what is left today and this month. A fragment, so the send form
 * after it keeps its place whether or not the preview can still be shown.
 */
function PreviewDetails({ preview }: { preview: AiPreviewResponse }) {
  return (
    <>
      <h2>2. Exactly the text that will be sent</h2>
      <p className="hint">
        The request carries this text plus a fixed output schema, the model name and the output-token limit, and no other text.
      </p>
      <dl className="meta">
        <div>
          <dt>Task</dt>
          <dd data-code={preview.task} title={codeTitle(aiTaskTerms, preview.task)}>
            {labelOf(aiTaskTerms, preview.task)}
          </dd>
        </div>
        <div>
          <dt>Provider and model</dt>
          <dd data-testid="ai-preview-model" data-tier={preview.tier}>
            {PROVIDER_LABEL[preview.provider] ?? preview.provider} ·{' '}
            <span data-code={preview.tier} title={codeTitle(aiTierTerms, preview.tier)}>{tierLabel(preview.tier)}</span> ·{' '}
            <span className="mono">{preview.model}</span>
            {preview.tier !== preview.defaultTier ? (
              <span className="hint"> (chosen; the usual is {tierLabel(preview.defaultTier)})</span>
            ) : null}
          </dd>
        </div>
        <div>
          <dt>Part of the source</dt>
          <dd>
            characters {preview.startChar}–{preview.endChar}
          </dd>
        </div>
        <div>
          <dt>Estimated cost (upper bound)</dt>
          <dd data-testid="ai-estimate">
            {formatUsd(preview.estimatedCostUsd)} · about {preview.inputTokensEstimate} input tokens, at most{' '}
            {preview.maxOutputTokens} output tokens · {pricesAsOf(preview.priceVersion)}
          </dd>
        </div>
        {comparedWords(preview.estimatedCostUsd, preview.comparedToDefault) ? (
          <div>
            <dt>Against the usual model</dt>
            <dd data-testid="ai-compared">{comparedWords(preview.estimatedCostUsd, preview.comparedToDefault)}</dd>
          </div>
        ) : null}
        <div>
          <dt>Left today</dt>
          <dd data-testid="ai-remaining-daily">
            {formatUsd(preview.remainingDailyCapUsd)} of {formatUsd(preview.dailyCapUsd)}
          </dd>
        </div>
        <div>
          <dt>Left this month</dt>
          <dd data-testid="ai-remaining">
            {formatUsd(preview.remainingCapUsd)} of {formatUsd(preview.monthlyCapUsd)}
          </dd>
        </div>
        <div>
          <dt>Preview expires</dt>
          <dd>{formatTime(preview.expiresAt)}</dd>
        </div>
      </dl>
      <p className="hint mono break">
        {preview.promptText.length} characters · sha256 {preview.promptSha256}
      </p>
      {/* Its own scroll box: focusable and named, so the keyboard can scroll it too. */}
      <pre className="source" data-testid="ai-prompt" role="region" aria-label="The text that will be sent" tabIndex={0}>
        {preview.promptText}
      </pre>
    </>
  );
}

function numberOrUndefined(value: string | undefined): number | undefined {
  return value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined;
}

/** The name of a provider the address names (previewAiAction puts it there), or '' for anything else. */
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
      const note = inScope ? inScope.model : 'not in your approval: POII asks again';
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
                {PROVIDER_LABEL[provider.provider] ?? provider.provider} · {tierLabel(tier)} · <span className="mono">{chosen.model}</span>
                {keep.length ? (
                  <span className="hint">
                    {' '}
                    and {keep.map(t => `${tierLabel(t)} (${provider.tiers.find(x => x.tier === t)?.model ?? ''})`).join(' and ')}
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
      {consent || form ? <h2>{consent ? 'Find decisions' : '2. Find decisions'}</h2> : null}
      {form}
    </section>
  );
}
