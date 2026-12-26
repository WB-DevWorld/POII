// ADR-0019 §9: one AI approval and what it was used for. Its scope, what it has spent, its own limit and its end (or why
// it ended), "Withdraw" while it is in force, and each use, newest first (at most 100): when, the task and model, the
// source and the part of it, the cost and how it was found, the answer, and "What was sent" for it (§6). ADR-0023 §6:
// the model's own name, the positions in the source and the ids sit under "Technical details", closed. The person's
// own approval, or anyone's for the owner (the API answers 403 otherwise). A page of its own rather than a fold-out on
// AI spending, so it needs no JavaScript and the list there stays short.
import type { Metadata } from 'next';
import type { AiConsentDetail, AiConsentUse } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import r from '@/components/SettingsRows.module.css';
import { formatUsd, tierLabel } from '@/lib/ai-spending';
import { apiTry } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { aiCostBasisTerms, aiOutcomeTerms, aiSentUnavailableTerms, aiTaskTerms, codeTitle, labelOf } from '@/lib/labels';
import { currentMe } from '@/lib/me';
import { first, type SearchParams } from '@/lib/notices';
import { SETTINGS_CRUMB } from '@/lib/settings-page';
import f from '../../../family.module.css';
import { ApprovalCard } from '../../Approvals';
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
      <a href={SETTINGS_CRUMB.href}>{SETTINGS_CRUMB.label}</a> <a href="/settings/ai">AI spending</a> <a href="/settings/ai#approvals">Your AI approvals</a>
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
      <ApprovalCard consent={consent} actorId={me?.actor.id ?? null} detail />
      <div className={`card ${s.uses}`}>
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
      </div>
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
      <dl className={f.figures}>
        <div>
          <dt>Cost</dt>
          <dd>
            {formatUsd(use.costUsd)}{' '}
            <span className={`hint ${f.under}`} data-code={use.basis} title={codeTitle(aiCostBasisTerms, use.basis)}>{labelOf(aiCostBasisTerms, use.basis)}</span>
          </dd>
        </div>
        <div>
          <dt>Answer</dt>
          <dd>{use.outcome ? <span data-code={use.outcome} title={codeTitle(aiOutcomeTerms, use.outcome)}>{labelOf(aiOutcomeTerms, use.outcome)}</span> : '—'}</dd>
        </div>
      </dl>
      <div className={f.folds}>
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
