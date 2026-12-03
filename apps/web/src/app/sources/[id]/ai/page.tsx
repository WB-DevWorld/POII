// #13 AI: per-action preview page (BUILD-BASELINE §4.2). Shows exactly the text that would be sent, the
// provider, the model, the estimated cost and what is left of the daily and the monthly limit (ADR-0015 §11).
// Nothing is sent until "Send"; the reply then shows its cost (AiSendForm). ADR-0018: the task's own tier of model is
// chosen unless the person picks another; the preview names the task, the tier, the model, the price against the
// task's own tier and the date of the prices.
import type { Metadata } from 'next';
import type { AiPreviewResponse, AiStatusResponse, AiUsageResponse, MeResponse, SourceDetail } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AiModelsTable } from '@/components/AiModelsTable';
import { ProblemNotice } from '@/components/ProblemNotice';
import { AI_TIERS, comparedWords, pricesAsOf, tierLabel } from '@/lib/ai-spending';
import { apiTry } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { aiTaskTerms, aiTierTerms, codeTitle, labelOf } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { previewAiAction } from './actions';
import { AiSendForm } from './AiSendForm';
import { aiAvailability, aiPageHref, capWarning, explainAiCode, formatUsd, manualPathHref, PAGE_TASK } from './logic';

export const metadata: Metadata = { title: 'Draft records with AI' };

type Params = Promise<{ id: string }>;

const PROVIDER_LABEL: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI' };

export default async function AiPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { id } = await params;
  const sp = await searchParams;
  const [detail, me] = await Promise.all([
    apiTry<SourceDetail>(`/v1/sources/${encodeURIComponent(id)}`),
    apiTry<MeResponse>('/v1/me'),
  ]);
  const back = `/sources/${encodeURIComponent(id)}`;

  if (!detail.ok) {
    return (
      <section>
        <h1>Draft records with AI</h1>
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
        <a href="/sources">Sources</a> / <a href={back}>{source.title}</a>
      </p>
      <h1>Draft records with AI</h1>
      <p className="lede">
        An AI reads the text you choose and drafts records from it. Every draft is saved awaiting review, marked &ldquo;Drafted by
        AI&rdquo;, and counts only once a person confirms it. You see exactly what will be sent, and what it may cost, before anything is sent.
      </p>
      <p className="lede">
        An AI provider proposes candidate facts, requirements, decisions and questions from this source. Nothing is sent until you
        press Send. The request then carries the text shown in the preview plus a fixed output schema, the model name and a token
        limit, and no other text. Everything the provider returns stays a candidate until a person confirms it.
      </p>
    </>
  );

  if (availability === 'never_send') {
    return (
      <section>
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
      <section>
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

  const [status, usage, preview] = await Promise.all([
    apiTry<AiStatusResponse>('/v1/ai/status'),
    apiTry<AiUsageResponse>('/v1/ai/usage'),
    previewId ? apiTry<AiPreviewResponse>(`/v1/ai/previews/${encodeURIComponent(previewId)}`) : Promise.resolve(null),
  ]);
  const providers = status.ok ? status.data.providers.filter(p => p.configured) : [];
  // ADR-0018: the task's own tier unless the person chose another; Most capable only for someone who may spend.
  const taskTier = (status.ok ? status.data.tasks.find(t => t.task === PAGE_TASK)?.tier : undefined) ?? 'mid';
  const shownTier = preview?.ok ? preview.data.tier : taskTier;
  const maySpend = me.ok && (me.data.allowed?.includes('ai_execute') ?? false);
  const usable = (tier: string) => !status.ok || providers.some(p => p.tiers.some(t => t.tier === tier && t.available));
  const shownStart = preview?.ok ? String(preview.data.startChar) : startParam ?? '';
  const shownEnd = preview?.ok ? String(preview.data.endChar) : endParam ?? '';
  const textLength = source.currentRevision.contentText.length;

  return (
    <section>
      {header}

      <h2>Spending limits (today and {usage.ok ? usage.data.month : 'this month'}, UTC)</h2>
      {usage.ok ? (
        <div className="table-wrap">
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

      {status.ok ? (
        <>
          <h2 id="ai-models-heading">Models and prices</h2>
          <AiModelsTable status={status.data} providers={providers} id="ai-models-heading" />
        </>
      ) : (
        <ProblemNotice problem={status.problem} title="The models and their prices could not be loaded." />
      )}

      <h2>1. Choose what to send</h2>
      <ActionForm action={previewAiAction} aria-label="Prepare AI preview" className="card stack">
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
                !usable(tier) ? ' (not set up)' : tier === 'top' && !maySpend ? ' (only someone who may spend on AI)' : ''
              }`}
            </option>
          ))}
        </select>
        <p className="hint">
          The table above names each provider&apos;s model for each choice and its price. Most capable costs more; the preview
          shows how much more before anything is sent.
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

      {preview && !preview.ok ? (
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

      {preview?.ok && preview.data.sourceId === source.id ? (
        <section data-testid="ai-preview">
          <h2>2. Exactly the text that will be sent</h2>
          <p className="hint">
            The request carries this text plus a fixed output schema, the model name and the output-token limit, and no other text.
          </p>
          <dl className="meta">
            <div>
              <dt>Task</dt>
              <dd data-code={preview.data.task} title={codeTitle(aiTaskTerms, preview.data.task)}>
                {labelOf(aiTaskTerms, preview.data.task)}
              </dd>
            </div>
            <div>
              <dt>Provider and model</dt>
              <dd data-testid="ai-preview-model" data-tier={preview.data.tier}>
                {PROVIDER_LABEL[preview.data.provider] ?? preview.data.provider} ·{' '}
                <span data-code={preview.data.tier} title={codeTitle(aiTierTerms, preview.data.tier)}>{tierLabel(preview.data.tier)}</span> ·{' '}
                <span className="mono">{preview.data.model}</span>
                {preview.data.tier !== preview.data.defaultTier ? (
                  <span className="hint"> (chosen; the usual is {tierLabel(preview.data.defaultTier)})</span>
                ) : null}
              </dd>
            </div>
            <div>
              <dt>Part of the source</dt>
              <dd>
                characters {preview.data.startChar}–{preview.data.endChar}
              </dd>
            </div>
            <div>
              <dt>Estimated cost (upper bound)</dt>
              <dd data-testid="ai-estimate">
                {formatUsd(preview.data.estimatedCostUsd)} · about {preview.data.inputTokensEstimate} input tokens, at most{' '}
                {preview.data.maxOutputTokens} output tokens · {pricesAsOf(preview.data.priceVersion)}
              </dd>
            </div>
            {comparedWords(preview.data.estimatedCostUsd, preview.data.comparedToDefault) ? (
              <div>
                <dt>Against the usual model</dt>
                <dd data-testid="ai-compared">{comparedWords(preview.data.estimatedCostUsd, preview.data.comparedToDefault)}</dd>
              </div>
            ) : null}
            <div>
              <dt>Left today</dt>
              <dd data-testid="ai-remaining-daily">
                {formatUsd(preview.data.remainingDailyCapUsd)} of {formatUsd(preview.data.dailyCapUsd)}
              </dd>
            </div>
            <div>
              <dt>Left this month</dt>
              <dd data-testid="ai-remaining">
                {formatUsd(preview.data.remainingCapUsd)} of {formatUsd(preview.data.monthlyCapUsd)}
              </dd>
            </div>
            <div>
              <dt>Preview expires</dt>
              <dd>{formatTime(preview.data.expiresAt)}</dd>
            </div>
          </dl>
          <p className="hint mono break">
            {preview.data.promptText.length} characters · sha256 {preview.data.promptSha256}
          </p>
          <pre className="source" data-testid="ai-prompt">
            {preview.data.promptText}
          </pre>
          <AiSendForm
            previewId={preview.data.previewId}
            sourceId={source.id}
            providerLabel={PROVIDER_LABEL[preview.data.provider] ?? preview.data.provider}
            startChar={preview.data.startChar}
            endChar={preview.data.endChar}
            blockedBy={capWarning(preview.data)}
            resetsAt={usage.ok ? { daily: usage.data.dayResetsAt, monthly: usage.data.monthResetsAt } : null}
          />
        </section>
      ) : null}

      <p className="hint">
        Prefer to do it yourself? <a href={manualPathHref(source.id, numberOrUndefined(shownStart), numberOrUndefined(shownEnd))}>Add records by hand</a>.{' '}
        <a href={aiPageHref(source.id)}>Start over</a>.
      </p>
    </section>
  );
}

function numberOrUndefined(value: string | undefined): number | undefined {
  return value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined;
}
