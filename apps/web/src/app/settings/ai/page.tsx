import type { Metadata } from 'next';
import {
  AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, type ActorView, type AiAllowanceView, type AiCapPeriod, type AiCapsResponse,
  type AiCapView, type AiConsentsResponse, type AiOrganiseCostResponse, type AiProvider, type AiStatusResponse, type AiUsagePeriod,
  type AiUsageResponse, type MyAiAllowanceResponse,
} from '@poii/contracts';
import { AiModelsTable } from '@/components/AiModelsTable';
import { ProblemNotice } from '@/components/ProblemNotice';
import r from '@/components/SettingsRows.module.css';
import { SettingsCrumb } from '@/components/SettingsCrumb';
import { formatLimit } from '@/lib/ai-allowance';
import { expiryChoices } from '@/lib/ai-consent';
import {
  AI_TIERS, CAP_SETTINGS, capSourceWords, formatUsd, NEEDS_SIGNIN, organiseCostWords, pricesAsOf, PROVIDER_LABEL, providerLabel, SIGNIN_SETTING, tierLabel,
} from '@/lib/ai-spending';
import { apiTry, type Problem, type Result } from '@/lib/api';
import { frameCall } from '@/lib/frame';
import { formatDay, formatTime } from '@/lib/format';
import { aiAllowanceStateTerms, codeTitle, labelOf } from '@/lib/labels';
import { currentMe } from '@/lib/me';
import { first, type SearchParams } from '@/lib/notices';
import f from '../family.module.css';
import { Approvals } from './Approvals';
import { CapChangeForm } from './CapChangeForm';
import { StandingForm } from './StandingForm';

// AI spending (ADR-0015 §11): each provider's daily and monthly limit, what was spent against it, and when each starts
// again, for everyone who can read; the change form only for the owner (`manage_caps`) under password sign-in. Answers
// with AI off too: the limits and the ledger are read whether or not AI is switched on. With AI on, the models of each
// tier and their prices, with the date they were read (ADR-0018 §4: "prices as of"). ADR-0019: "Your AI approvals",
// with "Withdraw" on each one in force, the ended ones below, and the owner's "Give a standing approval" (Approvals).
// ADR-0022: for an approver, "Your AI allowance": whether the owner allows them AI, their own daily limit per provider,
// what they spent and have left today, and whether they may choose Most capable. Offered in the menu by `ai_execute`.
// ADR-0021 §8: what organising cost per 100 conversations, over the last 30 days and since the start, from the ledger.

export const metadata: Metadata = { title: 'AI spending' };
export const dynamic = 'force-dynamic';

const PERIODS: AiCapPeriod[] = ['daily', 'monthly'];

export default async function AiSpendingPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const [caps, frame, me, status, consents, organiseCost] = await Promise.all([
    apiTry<AiCapsResponse>('/v1/ai/caps'),
    // What AI cost comes with the menu's own call (lib/frame, owner's page budget); asked here only without it.
    frameCall(),
    currentMe(),
    // Answers only with AI on (503 ai_disabled otherwise): then the section below is left out, without a notice.
    apiTry<AiStatusResponse>('/v1/ai/status'),
    // ADR-0019: answers with AI off too; everyone's for the owner.
    apiTry<AiConsentsResponse>('/v1/ai/consents'),
    // ADR-0021 §8: answers with AI off too (all zero until something is organised).
    apiTry<AiOrganiseCostResponse>('/v1/ai/organise/cost'),
  ]);
  const usage: Result<AiUsageResponse> = frame?.ok && frame.data.aiUsage ? { ok: true, data: frame.data.aiUsage } : await apiTry<AiUsageResponse>('/v1/ai/usage');
  // Who set a stored limit: only asked for when there is one.
  const actors = caps.ok && caps.data.caps.some(c => c.source === 'stored') ? await apiTry<ActorView[]>('/v1/actors') : null;
  const nameOf = new Map(actors?.ok ? actors.data.map(a => [a.id, a.displayName]) : []);
  const mayManage = me?.allowed?.includes('manage_caps') ?? false;
  // Only an approver has an allowance; for anyone else the API answers null, so it is not asked.
  const mine = me?.role === 'approver' ? await apiTry<MyAiAllowanceResponse>('/v1/ai/allowance') : null;
  const providers = Object.keys(PROVIDER_LABEL) as AiProvider[];

  return (
    <section>
      <SettingsCrumb />
      <h1>AI spending</h1>
      <p className="lede" data-testid="page-purpose">
        What AI has cost, and the limits that stop it. Each AI provider has a limit for the day and one for the month, in US
        dollars. When a call would go over either, POII sends nothing and says so; adding records by hand keeps working.
      </p>
      {me && !me.aiEnabled ? (
        <p className={`notice ${f.wide}`} role="status" data-testid="ai-off">
          AI is off on this POII, so nothing is sent to an AI provider and nothing is spent. The limits below apply once it is
          switched on.
        </p>
      ) : null}
      {!caps.ok ? <ProblemNotice problem={caps.problem} title="The limits could not be loaded." /> : null}
      {!usage.ok ? <ProblemNotice problem={usage.problem} title="What was spent could not be loaded." /> : null}

      {caps.ok
        ? providers.map(provider => {
            const headingId = `caps-${provider}`;
            const used = usage.ok ? usage.data.providers.find(p => p.provider === provider) : undefined;
            return (
              <div className="card" key={provider} data-testid="ai-caps-provider" data-provider={provider}>
                <h2 id={headingId}>{PROVIDER_LABEL[provider]}</h2>
                {/* Rows, not a table (owner decision 16): today and this month, each with its figures side by side while
                    they fit and one under the other on a phone. */}
                <ul className={r.rows} aria-labelledby={headingId} data-testid="ai-caps-table">
                  {PERIODS.map(period => {
                    const cap = caps.data.caps.find(c => c.provider === provider && c.period === period);
                    const figures: AiUsagePeriod | undefined = used ? (period === 'daily' ? used.daily : used) : undefined;
                    return (
                      <CapRow
                        key={period}
                        period={period}
                        cap={cap}
                        figures={figures}
                        when={usage.ok ? (period === 'daily' ? usage.data.day : usage.data.month) : null}
                        resetsAt={usage.ok ? (period === 'daily' ? usage.data.dayResetsAt : usage.data.monthResetsAt) : null}
                        changedBy={cap?.changedByActorId ? nameOf.get(cap.changedByActorId) ?? null : null}
                      />
                    );
                  })}
                </ul>
              </div>
            );
          })
        : null}
      <p className="hint">
        Days and months are in UTC. Spent is worked out from the usage each provider reports, each part at its own list
        price (input, input read from the provider&apos;s cache, output); when a provider reports none, the most the call
        could cost stays counted. In progress is what calls still waiting for an answer may cost at most.
      </p>

      {mine && !mine.ok ? <ProblemNotice problem={mine.problem} title="Your AI allowance could not be loaded." /> : null}
      {mine?.ok && mine.data.allowance ? <MyAllowance allowance={mine.data.allowance} /> : null}

      {status.ok ? (
        <section className={`card ${f.models}`} data-testid="ai-models-section">
          <h2 id="ai-models-heading">Models and prices</h2>
          <p>
            Each provider has three models: Quick, Standard and Most capable. Each task uses its own, and a person may choose
            another in the preview. The owner sets the models on the server; a model without a price here cannot be used.
          </p>
          <AiModelsTable status={status.data} providers={status.data.providers} id="ai-models-heading" />
        </section>
      ) : null}

      {caps.ok && caps.data.canChange ? (
        <CapChangeForm maxCapUsd={caps.data.maxCapUsd} />
      ) : mayManage ? (
        // In words (ADR-0014); the server settings by name only under "Technical details". `break`: those names are long
        // words that must wrap on a 320 px phone.
        <div className="notice break" role="status" data-testid="caps-need-signin">
          {NEEDS_SIGNIN}
          <details data-testid="caps-settings">
            <summary className="fold">Technical details</summary>
            <dl className="pairs mono">
              <dt>limits</dt>
              <dd>{CAP_SETTINGS.join(', ')}</dd>
              <dt>sign-in</dt>
              <dd>{SIGNIN_SETTING}</dd>
            </dl>
          </details>
        </div>
      ) : (
        <p className="hint" data-testid="caps-owner-only">
          Only the owner changes the limits.
        </p>
      )}

      <OrganiseCost cost={organiseCost.ok ? organiseCost.data : null} problem={organiseCost.ok ? null : organiseCost.problem} />

      <Approvals
        consents={consents}
        actorId={me?.actor.id ?? null}
        mayManage={mayManage}
        aiEnabled={me?.aiEnabled ?? false}
        withdrawn={!!first(sp.withdrawn)}
        standingForm={
          <StandingForm
            tiers={AI_TIERS.map(tier => {
              const findDecisions = status.ok ? status.data.tasks.find(t => t.task === 'find_decisions')?.tier ?? 'mid' : 'mid';
              return { tier, label: tierLabel(tier), isDefault: tier === findDecisions };
            })}
            expiry={expiryChoices('standing', AI_CONSENT_EXPIRY_HOURS)}
            defaultProvider={status.ok ? status.data.defaultProvider ?? 'anthropic' : 'anthropic'}
            maxCeiling={formatUsd(AI_CONSENT_MAX_CEILING_USD)}
            pricesAsOf={status.ok ? pricesAsOf(status.data.priceVersion) : 'prices in force'}
          />
        }
      />
    </section>
  );
}

/** "25 Dec 2026" for a day ("2026-12-25"), "December 2026" for a month ("2026-12"): days and months are in UTC. */
function dateWords(period: string): string {
  if (!/^\d{4}-\d{2}$/.test(period)) return formatDay(period);
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${period}-01T00:00:00Z`));
}

function CapRow({
  period,
  cap,
  figures,
  when,
  resetsAt,
  changedBy,
}: {
  period: AiCapPeriod;
  cap: AiCapView | undefined;
  figures: AiUsagePeriod | undefined;
  when: string | null;
  resetsAt: string | null;
  changedBy: string | null;
}) {
  const label = period === 'daily' ? 'Today' : 'This month';
  return (
    <li className={r.row} data-period={period}>
      <div className={r.head}>
        <div className={r.text}>
          <p className={r.title}>{label}</p>
          {when ? <p className={r.meta}>{dateWords(when)}</p> : null}
        </div>
      </div>
      <dl className={`${f.figures} ${f.five}`}>
        <div>
          <dt>Limit</dt>
          <dd data-testid="cap-limit">
            {cap ? formatUsd(cap.capUsd) : '—'}
            {cap ? <span className={`hint ${f.under}`} data-code={cap.source}> {capSourceWords(cap, changedBy)}</span> : null}
          </dd>
        </div>
        <div>
          <dt>Spent</dt>
          <dd data-testid="cap-spent">{figures ? formatUsd(figures.spentUsd) : '—'}</dd>
        </div>
        <div>
          <dt>In progress</dt>
          <dd>{figures ? formatUsd(figures.reservedUsd) : '—'}</dd>
        </div>
        <div>
          <dt>Left</dt>
          <dd data-testid="cap-left">{figures ? formatUsd(figures.remainingUsd) : '—'}</dd>
        </div>
        <div>
          <dt>Starts again</dt>
          <dd>{resetsAt ? formatTime(resetsAt) : '—'}</dd>
        </div>
      </dl>
    </li>
  );
}

/** ADR-0022: the approver's own allowance, as the owner set it on People; the workspace's limits above apply too. */
function MyAllowance({ allowance }: { allowance: AiAllowanceView }) {
  const on = allowance.state === 'on';
  return (
    <div className="card" data-testid="my-ai-allowance" data-code={allowance.state}>
      <h2 id="my-ai-allowance-title">Your AI allowance</h2>
      <p>
        <span className="tag" title={codeTitle(aiAllowanceStateTerms, allowance.state)}>{labelOf(aiAllowanceStateTerms, allowance.state)}</span>{' '}
        {on
          ? `The owner allows you to use AI within your own daily limit for each provider, and the workspace’s limits above apply too: the first one reached stops. Most capable is ${allowance.topTierAllowed ? 'allowed' : 'not allowed'}.`
          : 'The owner has not allowed you to use AI, so nothing you do is sent to an AI provider. Ask them if you need it.'}
      </p>
      {on ? (
        // Rows, not a table (owner decision 16): one row for each provider, its figures under its name.
        <ul className={r.rows} aria-labelledby="my-ai-allowance-title" data-testid="my-ai-allowance-table">
          {allowance.providers.map(p => (
            <li key={p.provider} className={r.row} data-provider={p.provider}>
              <p className={r.title}>{providerLabel(p.provider)}</p>
              <dl className={f.figures}>
                <div>
                  <dt>Your daily limit</dt>
                  <dd data-testid="my-ai-limit">{formatLimit(p.dailyCapUsd)}</dd>
                </div>
                <div>
                  <dt>Spent today</dt>
                  <dd>{formatUsd(p.spentUsd)}</dd>
                </div>
                <div>
                  <dt>In progress</dt>
                  <dd>{formatUsd(p.reservedUsd)}</dd>
                </div>
                <div>
                  <dt>Left today</dt>
                  <dd data-testid="my-ai-left">{formatUsd(p.remainingUsd)}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      ) : null}
      {on ? (
        <p className="hint">
          Today is {formatDay(allowance.day)} (UTC); your limits start again {formatTime(allowance.dayResetsAt)}. What AI drafts waits for
          review until someone confirms it.
        </p>
      ) : null}
    </div>
  );
}

/**
 * ADR-0021 §8 (the AI cost target of ADR-0015): what organising cost for each 100 conversations sent, from the ledger:
 * every organising call, settled at the provider's reported usage or counted at its upper estimate, divided by the
 * conversations it was for, each counted once. A reused answer costs nothing; calls for a conversation deleted since are
 * named apart.
 */
function OrganiseCost({ cost, problem }: { cost: AiOrganiseCostResponse | null; problem: Problem | null }) {
  const periods = cost
    ? [
        { id: 'last30Days', label: `Last 30 days (since ${formatDay(cost.last30Days.from)})`, figures: cost.last30Days },
        { id: 'sinceStart', label: 'Since the start', figures: cost.sinceStart },
      ]
    : [];
  return (
    <section className="card" data-testid="ai-organise-cost" aria-labelledby="organise-cost-heading">
      <h2 id="organise-cost-heading">Organising: cost per 100 conversations</h2>
      <p>
        What organising with AI cost for every 100 conversations it was sent, as a guide to what organising more will cost. Only
        sending costs: a run that used an earlier answer, and labelling or filing by hand, cost nothing.
      </p>
      {problem ? <ProblemNotice problem={problem} title="What organising cost could not be loaded." /> : null}
      {periods.length ? (
        <dl className="meta">
          {periods.map(p => {
            const words = organiseCostWords(p.figures);
            return (
              <div key={p.id} data-testid="ai-organise-cost-period" data-period={p.id} data-per100={p.figures.per100Usd ?? ''}>
                <dt>{p.label}</dt>
                <dd>
                  <strong>{words.per100}</strong>
                  {p.figures.per100Usd !== null ? ' per 100 conversations' : ''}. {words.basis}
                  {words.apart ? <span className="hint"> {words.apart}</span> : null}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : null}
    </section>
  );
}
