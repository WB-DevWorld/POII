import type { Metadata } from 'next';
import {
  AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, type ActorView, type AiCapPeriod, type AiCapsResponse, type AiCapView,
  type AiConsentsResponse, type AiProvider, type AiStatusResponse, type AiUsagePeriod, type AiUsageResponse,
} from '@poii/contracts';
import { AiModelsTable } from '@/components/AiModelsTable';
import { ProblemNotice } from '@/components/ProblemNotice';
import { expiryChoices } from '@/lib/ai-consent';
import { AI_TIERS, capSourceWords, formatUsd, NEEDS_SIGNIN, pricesAsOf, PROVIDER_LABEL, tierLabel } from '@/lib/ai-spending';
import { apiTry } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { currentMe } from '@/lib/me';
import { first, type SearchParams } from '@/lib/notices';
import { Approvals } from './Approvals';
import { CapChangeForm } from './CapChangeForm';
import { StandingForm } from './StandingForm';

// AI spending (ADR-0015 §11): each provider's daily and monthly limit, what was spent against it, and when each starts
// again, for everyone who can read; the change form only for the owner (`manage_caps`) under password sign-in. Answers
// with AI off too: the limits and the ledger are read whether or not AI is switched on. With AI on, the models of each
// tier and their prices, with the date they were read (ADR-0018 §4: "prices as of"). ADR-0019: "Your AI approvals",
// with "Withdraw" on each one in force, the ended ones below, and the owner's "Give a standing approval" (Approvals).

export const metadata: Metadata = { title: 'AI spending' };
export const dynamic = 'force-dynamic';

const PERIODS: AiCapPeriod[] = ['daily', 'monthly'];

export default async function AiSpendingPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const [caps, usage, me, status, consents] = await Promise.all([
    apiTry<AiCapsResponse>('/v1/ai/caps'),
    apiTry<AiUsageResponse>('/v1/ai/usage'),
    currentMe(),
    // Answers only with AI on (503 ai_disabled otherwise): then the section below is left out, without a notice.
    apiTry<AiStatusResponse>('/v1/ai/status'),
    // ADR-0019: answers with AI off too; everyone's for the owner.
    apiTry<AiConsentsResponse>('/v1/ai/consents'),
  ]);
  // Who set a stored limit: only asked for when there is one.
  const actors = caps.ok && caps.data.caps.some(c => c.source === 'stored') ? await apiTry<ActorView[]>('/v1/actors') : null;
  const nameOf = new Map(actors?.ok ? actors.data.map(a => [a.id, a.displayName]) : []);
  const mayManage = me?.allowed?.includes('manage_caps') ?? false;
  const providers = Object.keys(PROVIDER_LABEL) as AiProvider[];

  return (
    <section>
      <h1>AI spending</h1>
      <p className="lede">
        What AI has cost, and the limits that stop it. Each AI provider has a limit for the day and one for the month, in US
        dollars. When a call would go over either, POII sends nothing and says so; adding records by hand keeps working.
      </p>
      {me && !me.aiEnabled ? (
        <p className="notice" role="status" data-testid="ai-off">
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
                {/* Its own scroll box on a phone, with no button in it: focusable, so the keyboard can scroll it too. */}
                <div className="table-wrap" role="region" aria-labelledby={headingId} tabIndex={0}>
                  <table data-testid="ai-caps-table">
                    <thead>
                      <tr>
                        <th scope="col">Period</th>
                        <th scope="col">Limit</th>
                        <th scope="col">Spent</th>
                        <th scope="col">In progress</th>
                        <th scope="col">Left</th>
                        <th scope="col">Starts again</th>
                      </tr>
                    </thead>
                    <tbody>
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
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })
        : null}
      <p className="hint">
        Days and months are in UTC. Spent is worked out from the usage each provider reports, each part at its own list
        price (input, input read from the provider&apos;s cache, output); when a provider reports none, the most the call
        could cost stays counted. In progress is what calls still waiting for an answer may cost at most.
      </p>

      {status.ok ? (
        <section data-testid="ai-models-section">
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
        // `break`: the setting names are long words that must wrap on a 320 px phone.
        <p className="notice break" role="status" data-testid="caps-need-signin">
          {NEEDS_SIGNIN}
        </p>
      ) : (
        <p className="hint" data-testid="caps-owner-only">
          Only the owner changes the limits.
        </p>
      )}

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
    <tr data-period={period}>
      <th scope="row">
        {label}
        {when ? <div className="hint mono">{when}</div> : null}
      </th>
      <td data-testid="cap-limit">
        {cap ? formatUsd(cap.capUsd) : '—'}
        {cap ? <div className="hint" data-code={cap.source}>{capSourceWords(cap, changedBy)}</div> : null}
      </td>
      <td data-testid="cap-spent">{figures ? formatUsd(figures.spentUsd) : '—'}</td>
      <td>{figures ? formatUsd(figures.reservedUsd) : '—'}</td>
      <td data-testid="cap-left">{figures ? formatUsd(figures.remainingUsd) : '—'}</td>
      <td className="nowrap">{resetsAt ? formatTime(resetsAt) : '—'}</td>
    </tr>
  );
}
