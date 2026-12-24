// ADR-0019 §9: one AI approval and what it was used for. Its scope, what it has spent, its own limit and its end (or why
// it ended), "Withdraw" while it is in force, and each use, newest first (at most 100): when, the task and model, the
// source and the part of it, the cost and how it was found, the answer, and "What was sent" for it (§6). ADR-0023 §6:
// the model's own name, the positions in the source and the ids sit under "Technical details", closed. The person's
// own approval, or anyone's for the owner (the API answers 403 otherwise). A page of its own rather than a fold-out on
// AI spending, so it needs no JavaScript and the list there stays short.
import type { Metadata } from 'next';
import type { AiConsentDetail, AiConsentsResponse, AiConsentUse, AiConsentView, AiStatusResponse, AiTier, MeResponse } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import r from '@/components/SettingsRows.module.css';
import {
  consentModelsWords, consentSubjectWords, consentTimeWords, mayAddOrganising, organiseAddedWords, organiseReturnPath, STANDING_NEEDS_SIGNIN,
} from '@/lib/ai-consent';
import { AI_TIERS, formatUsd, providerLabel, tierLabel } from '@/lib/ai-spending';
import { apiTry } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { aiConsentModeTerms, aiCostBasisTerms, aiOutcomeTerms, aiSentUnavailableTerms, aiTaskTerms, codeTitle, labelOf } from '@/lib/labels';
import { currentMe } from '@/lib/me';
import { first, type SearchParams } from '@/lib/notices';
import { SETTINGS_CRUMB } from '@/lib/settings-page';
import { ApprovalCard } from '../../Approvals';
import { OrganiseAgainForm, type OrganiseTierChoice } from '../../OrganiseAgainForm';
import s from './approval.module.css';

export const metadata: Metadata = { title: 'An AI approval' };
export const dynamic = 'force-dynamic';

type Params = Promise<{ id: string }>;

export default async function ApprovalPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { id } = await params;
  const sp = await searchParams;
  const [detail, me] = await Promise.all([apiTry<AiConsentDetail>(`/v1/ai/consents/${encodeURIComponent(id)}`), currentMe()]);
  const crumbs = (
    <p className="crumbs">
      <a href={SETTINGS_CRUMB.href}>{SETTINGS_CRUMB.label}</a> / <a href="/settings/ai">AI spending</a> / <a href="/settings/ai#approvals">Your AI approvals</a>
    </p>
  );
  if (!detail.ok) {
    return (
      <section>
        {crumbs}
        <h1>An AI approval</h1>
        <ProblemNotice
          problem={detail.problem}
          title={
            detail.problem.code === 'forbidden'
              ? 'Only the person who gave this approval, or the owner, can see it.'
              : detail.problem.status === 404
                ? 'There is no such approval.'
                : 'The approval could not be loaded.'
          }
        />
      </section>
    );
  }
  const consent = detail.data;
  // ADR-0021 §8: the organising page this was opened from (`?back=`), as its own address only.
  const back = organiseReturnPath(first(sp.back) ?? '');
  return (
    <section data-testid="ai-approval-page">
      {crumbs}
      <h1>An AI approval</h1>
      <p className="lede" data-testid="page-purpose">
        What this approval lets POII send and spend, and every request sent under it. It is to send and to spend, never to confirm a
        record: whatever came back is a draft until a person confirms it.
      </p>
      {first(sp.withdrawn) ? (
        <p className="notice ok" role="status" data-testid="ai-approval-withdrawn">
          The approval is withdrawn. POII asks again from the next request; a request already on its way finishes and is counted.
        </p>
      ) : null}
      {first(sp.again) && consent.replacesConsentId === first(sp.again) ? (
        <p className="notice ok" role="status" id="approved-again" data-testid="organise-again-done">
          {organiseAddedWords(consent)}
        </p>
      ) : null}
      <ApprovalCard consent={consent} actorId={me?.actor.id ?? null} detail />
      {me && mayAddOrganising(consent, me.actor.id) ? <OrganiseAgain consent={consent} me={me} back={back} /> : null}
      <h2 id="uses-heading">What it was used for</h2>
      {consent.uses.length ? (
        // Rows, not a table (owner decision 16): each use leads with when it was, then the task, the model's tier and the
        // part of the source; the cost and the answer under it; "What was sent" and "Technical details" at the end.
        <ul className={r.rows} aria-labelledby="uses-heading" data-testid="ai-approval-uses-table">
          {consent.uses.map(use => (
            <UseRow key={use.previewId} use={use} />
          ))}
        </ul>
      ) : (
        <p className="hint" data-testid="ai-approval-unused">
          Nothing was sent under this approval yet.
        </p>
      )}
      {consent.uses.length >= 100 ? <p className="hint">The newest 100 uses are listed.</p> : null}
      {/* ADR-0023 §6: the ids and codes are out of the reading flow, at the end, closed until opened. */}
      <details className={`card ${s.details}`} data-testid="technical-details">
        <summary className="fold">Technical details (ids and codes used by the API and agents)</summary>
        <dl className="pairs mono">
          <dt>id</dt>
          <dd>{consent.id}</dd>
          <dt>mode</dt>
          <dd>{consent.mode}</dd>
          <dt>state</dt>
          <dd>{consent.state}</dd>
          <dt>endReason</dt>
          <dd>{consent.endReason ?? 'null'}</dd>
          <dt>provider</dt>
          <dd>{consent.provider}</dd>
          <dt>priceVersion</dt>
          <dd>{consent.priceVersion}</dd>
        </dl>
        <p className="hint">
          What each code means is in the <a href="/glossary">glossary</a>.
        </p>
      </details>
    </section>
  );
}

/**
 * ADR-0021 §8: "Approve again with organising added" (#organise-again), for the person's own approval in force that does
 * not name organising (one source, or standing): what the new approval keeps (everything this one names), what it adds
 * (organising, at the model chosen), and the form; or why it cannot be given here (AI off, not allowed to spend, or a
 * standing approval without password sign-in). The new approval replaces this one, which is never changed. `?back=`
 * names the organising page to return to; `?again=` the approval a new one replaced.
 */
async function OrganiseAgain({ consent, me, back }: { consent: AiConsentView; me: MeResponse; back: string | null }) {
  const [status, consents] = await Promise.all([apiTry<AiStatusResponse>('/v1/ai/status'), apiTry<AiConsentsResponse>('/v1/ai/consents')]);
  const standing = consent.mode === 'standing';
  const maySpend = me.allowed?.includes('ai_execute') ?? false;
  const mayTop = me.allowed?.includes('ai_top_tier') ?? false;
  const provider = status.ok ? status.data.providers.find(p => p.provider === consent.provider) : undefined;
  const usual: AiTier = (status.ok ? status.data.tasks.find(t => t.task === 'organise')?.tier : undefined) ?? 'small';
  // ADR-0022 §4: Most capable only for someone allowed it.
  const usable = (tier: AiTier) => (provider?.tiers.find(t => t.tier === tier)?.available ?? false) && (tier !== 'top' || mayTop);
  const tiers: OrganiseTierChoice[] = AI_TIERS.map(tier => {
    const model = provider?.tiers.find(t => t.tier === tier)?.model;
    return {
      tier,
      label: `${tierLabel(tier)}${model ? ` (${model})` : ''}${tier === usual ? ', the usual for organising' : ''}${usable(tier) ? '' : ' (not set up)'}`,
      disabled: !usable(tier),
    };
  });
  const defaultTier = usable(usual) ? usual : AI_TIERS.find(usable) ?? usual;
  let blocked: string | null = null;
  if (!me.aiEnabled || !status.ok) blocked = 'AI is off on this POII, so no approval can be given now.';
  else if (!maySpend || (consents.ok && !consents.data.canGrant)) blocked = 'Only someone who may spend on AI gives an approval.';
  else if (standing && consents.ok && !consents.data.canGrantStanding) blocked = STANDING_NEEDS_SIGNIN;
  else if (!provider?.configured) blocked = `${providerLabel(consent.provider)} is not set up on this POII now, so no approval for it can be given.`;
  else if (!tiers.some(t => !t.disabled)) blocked = `No model of ${providerLabel(consent.provider)} can be used for organising on this POII now.`;

  return (
    <section id="organise-again" aria-labelledby="organise-again-heading" data-testid="organise-again" data-consent={consent.id}>
      <h2 id="organise-again-heading">Approve again with organising added</h2>
      <p>
        This approval does not name organising, so it does not cover it: an approval covers only the tasks it names, and never one
        added to POII after it was given. Approving again gives a <strong>new</strong> approval with the same terms, plus organising.
        This one is replaced, not changed: it stays listed with what it spent.
      </p>
      <dl className="meta" data-testid="organise-again-terms">
        <div>
          <dt>How POII asks</dt>
          <dd data-code={consent.mode} title={codeTitle(aiConsentModeTerms, consent.mode)}>{labelOf(aiConsentModeTerms, consent.mode)}</dd>
        </div>
        <div>
          <dt>What it covers</dt>
          <dd>{consentSubjectWords(consent.subject)}</dd>
        </div>
        <div>
          <dt>Provider</dt>
          <dd>{providerLabel(consent.provider)}</dd>
        </div>
        <div>
          <dt>It keeps</dt>
          <dd>{consentModelsWords(consent.tasks)}</dd>
        </div>
        <div>
          <dt>Its own spending limit</dt>
          <dd data-testid="organise-again-limit">
            {consent.ceilingUsd === null
              ? 'none of its own (the daily and monthly limits still apply)'
              : `${formatUsd(consent.ceilingUsd)}, counted again from nothing for the new approval`}
          </dd>
        </div>
        <div>
          <dt>It ends</dt>
          <dd>{consentTimeWords(consent)}, as this one does</dd>
        </div>
      </dl>
      <p className="hint">
        Each model is the one set for its choice now, at the prices in force now. The approval lets POII send and spend when a person
        asks it to organise; it never starts organising by itself, and it confirms nothing: every suggestion waits for a person to
        confirm or reject it. Material marked never send to AI is never sent, whatever an approval says.
      </p>
      {blocked ? (
        <p className="notice break" role="status" data-testid="organise-again-not-here">
          {blocked}
        </p>
      ) : (
        <OrganiseAgainForm consentId={consent.id} mode={consent.mode} back={back} tiers={tiers} defaultTier={defaultTier} />
      )}
      {back ? (
        <p>
          <a href={back}>Back to organising</a>
        </p>
      ) : null}
    </section>
  );
}

function UseRow({ use }: { use: AiConsentUse }) {
  const sentHref = use.sourceId ? `/sources/${encodeURIComponent(use.sourceId)}/ai/sent/${encodeURIComponent(use.previewId)}` : null;
  const part = use.startChar !== null && use.endChar !== null;
  return (
    <li className={r.row} data-testid="ai-approval-use" data-preview={use.previewId}>
      <div className={r.head}>
        <div className={r.text}>
          <p className={r.title}>{formatTime(use.at)}</p>
          <p className={r.meta}>
            {use.task ? <span data-code={use.task} title={codeTitle(aiTaskTerms, use.task)}>{labelOf(aiTaskTerms, use.task)}</span> : 'AI request'}
            {use.tier ? ` · ${tierLabel(use.tier)}` : ''}
            {' · '}
            {use.sourceId ? (
              <a href={`/sources/${encodeURIComponent(use.sourceId)}`}>{part ? 'A part of the source' : 'The source'}</a>
            ) : (
              <span title={codeTitle(aiSentUnavailableTerms, 'not_held')}>{labelOf(aiSentUnavailableTerms, 'not_held')}</span>
            )}
          </p>
        </div>
      </div>
      <dl className={r.figures}>
        <div>
          <dt>Cost</dt>
          <dd>
            {formatUsd(use.costUsd)}{' '}
            <span className="hint" data-code={use.basis} title={codeTitle(aiCostBasisTerms, use.basis)}>{labelOf(aiCostBasisTerms, use.basis)}</span>
          </dd>
        </div>
        <div>
          <dt>Answer</dt>
          <dd>{use.outcome ? <span data-code={use.outcome} title={codeTitle(aiOutcomeTerms, use.outcome)}>{labelOf(aiOutcomeTerms, use.outcome)}</span> : '—'}</dd>
        </div>
      </dl>
      <div className={r.more}>
        <p className={r.actions}>
          {sentHref ? (
            <a href={sentHref} data-testid="ai-approval-use-sent">
              What was sent
            </a>
          ) : (
            <span title={codeTitle(aiSentUnavailableTerms, 'not_held')}>{labelOf(aiSentUnavailableTerms, 'not_held')}</span>
          )}
        </p>
        <details data-testid="technical-fold">
          <summary className="fold">Technical details</summary>
          <dl className="pairs mono">
            <dt>model</dt>
            <dd>{use.model}</dd>
            {part ? (
              <>
                <dt>startChar–endChar</dt>
                <dd>
                  {use.startChar}–{use.endChar}
                </dd>
              </>
            ) : null}
            <dt>previewId</dt>
            <dd>{use.previewId}</dd>
          </dl>
        </details>
      </div>
    </li>
  );
}
