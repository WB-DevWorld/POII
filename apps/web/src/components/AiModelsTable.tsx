// ADR-0018: each AI provider's model per tier, whether it can be used, and its list prices, with the date they were
// read ("prices as of"). Shown on the AI page (before choosing) and on /settings/ai. The figures are the API's
// (GET /v1/ai/status, from apps/api/src/ai/pricing.ts); this only lays them out.
import type { AiStatusResponse } from '@poii/contracts';
import { formatRate, pricesAsOf, providerLabel, tierLabel } from '@/lib/ai-spending';
import { aiTaskTerms, aiTierTerms, codeTitle, labelOf } from '@/lib/labels';

type Provider = AiStatusResponse['providers'][number];
type Tier = Provider['tiers'][number];

export function AiModelsTable({ status, providers, id }: { status: AiStatusResponse; providers: Provider[]; id: string }) {
  return (
    <>
      {/* Its own scroll box on a phone, with no button in it: focusable, so the keyboard can scroll it too. */}
      <div className="table-wrap" role="region" aria-labelledby={id} tabIndex={0}>
        <table data-testid="ai-models" data-price-version={status.priceVersion}>
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col">Model</th>
              <th scope="col">Input</th>
              <th scope="col">Output</th>
              <th scope="col">Read from the cache</th>
              <th scope="col">Long prompts</th>
            </tr>
          </thead>
          <tbody>
            {providers.flatMap(p =>
              p.tiers.map(t => (
                <tr key={`${p.provider}-${t.tier}`} data-provider={p.provider} data-tier={t.tier} data-available={t.available}>
                  <th scope="row">
                    {providerLabel(p.provider)} ·{' '}
                    <span data-code={t.tier} title={codeTitle(aiTierTerms, t.tier)}>
                      {tierLabel(t.tier)}
                    </span>
                    {usedFor(status, t) ? <div className="hint">{usedFor(status, t)}</div> : null}
                  </th>
                  <td>
                    <span className="mono break">{t.model}</span>
                    {t.available ? null : <div className="hint break">Not available: {t.reason}</div>}
                  </td>
                  <td>{t.pricing ? formatRate(t.pricing.inputUsdPerMTok) : '—'}</td>
                  <td>{t.pricing ? formatRate(t.pricing.outputUsdPerMTok) : '—'}</td>
                  <td>{t.pricing ? formatRate(t.pricing.cacheReadUsdPerMTok) : '—'}</td>
                  <td>
                    {t.pricing?.longContext
                      ? `over ${t.pricing.longContext.overInputTokens.toLocaleString('en-US')} tokens in: ${formatRate(t.pricing.longContext.inputUsdPerMTok)} in, ${formatRate(t.pricing.longContext.outputUsdPerMTok)} out`
                      : t.pricing ? 'the same' : '—'}
                  </td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
      <p className="hint" data-testid="ai-prices-as-of">
        US dollars per million tokens, standard processing, {pricesAsOf(status.priceVersion)}. Text read back from a
        provider&apos;s cache costs less than the rest of the input; POII&apos;s requests write nothing to a cache. Most capable
        is used only when a person chooses it, never by POII on its own.
      </p>
    </>
  );
}

/** "Used for finding decisions" when a task's own tier is this one. */
function usedFor(status: AiStatusResponse, t: Tier): string | null {
  const tasks = status.tasks.filter(task => task.tier === t.tier).map(task => labelOf(aiTaskTerms, task.task).toLowerCase());
  return tasks.length ? `Used for ${tasks.join(', ')}` : null;
}
