// ADR-0018: each AI provider's model per tier, whether it can be used, and its list prices, with the date they were
// read ("prices as of"). Shown on the AI page (before choosing) and on /settings/ai. The figures are the API's
// (GET /v1/ai/status, from apps/api/src/ai/pricing.ts); this only lays them out.
// Rows, not a table (owner decision 16): a row leads with the provider and the tier, then the model's name and what it
// is used for, then its prices side by side while they fit and one under the other on a phone, which never scrolls
// sideways. The name stays AiModelsTable so the pages that show it need no change.
import type { AiStatusResponse } from '@poii/contracts';
import { formatRate, pricesAsOf, providerLabel, tierLabel } from '@/lib/ai-spending';
import { aiTaskTerms, aiTierTerms, codeTitle, labelOf } from '@/lib/labels';
import r from './SettingsRows.module.css';

type Provider = AiStatusResponse['providers'][number];
type Tier = Provider['tiers'][number];

export function AiModelsTable({ status, providers, id }: { status: AiStatusResponse; providers: Provider[]; id: string }) {
  return (
    <>
      <ul className={r.rows} aria-labelledby={id} data-testid="ai-models" data-price-version={status.priceVersion}>
        {providers.flatMap(p =>
          p.tiers.map(t => (
            <li key={`${p.provider}-${t.tier}`} className={r.row} data-provider={p.provider} data-tier={t.tier} data-available={t.available}>
              <div className={r.text}>
                <p className={r.title}>
                  {providerLabel(p.provider)} ·{' '}
                  <span data-code={t.tier} title={codeTitle(aiTierTerms, t.tier)}>
                    {tierLabel(t.tier)}
                  </span>
                </p>
                <p className={r.meta}>
                  <span className={r.code}>{t.model}</span>
                  {usedFor(status, t) ? <> · {usedFor(status, t)}</> : null}
                </p>
                {t.available ? null : <p className={`${r.meta} break`}>Not available: {t.reason}</p>}
              </div>
              <dl className={r.figures}>
                <div>
                  <dt>Input</dt>
                  <dd>{t.pricing ? formatRate(t.pricing.inputUsdPerMTok) : '—'}</dd>
                </div>
                <div>
                  <dt>Output</dt>
                  <dd>{t.pricing ? formatRate(t.pricing.outputUsdPerMTok) : '—'}</dd>
                </div>
                <div>
                  <dt>Read from the cache</dt>
                  <dd>{t.pricing ? formatRate(t.pricing.cacheReadUsdPerMTok) : '—'}</dd>
                </div>
                <div>
                  <dt>Long prompts</dt>
                  <dd>
                    {t.pricing?.longContext
                      ? `over ${t.pricing.longContext.overInputTokens.toLocaleString('en-US')} tokens in: ${formatRate(t.pricing.longContext.inputUsdPerMTok)} in, ${formatRate(t.pricing.longContext.outputUsdPerMTok)} out`
                      : t.pricing ? 'the same' : '—'}
                  </dd>
                </div>
              </dl>
            </li>
          )),
        )}
      </ul>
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
