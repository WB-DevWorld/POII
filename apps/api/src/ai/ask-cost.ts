// ADR-0020 §7, the cost on every reply of an Ask POII chat, read from the ledger whenever a turn is shown: this call's
// cost and its basis (reported, an estimate, or not billed) with the input tokens read from the provider's cache; the
// chat's running total (every `ask` call of its turns); what the consent it was sent under has spent and what is left of
// its ceiling; and what is left of the provider's caps today and this month. Reads only.
import type { AiReplyCost } from '@poii/contracts';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Settings } from '../config.js';
import { aiConsent, aiUsage } from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import type { AiProviderName } from '../ports/ai-execution.js';
import { capsInForce, currentMonth, dayTotals, dayWindow, monthResetsAt, monthTotals, subjectTotals, usageCost, usagePeriod } from './caps.js';
import { consentCost, consentTotalsOf } from './consent.js';
import { microToUsd, PRICE_VERSION } from './pricing.js';

/**
 * The cost of each turn sent with AI, by its preview id; a preview with no ledger row (never sent) is not listed. A turn
 * of "Work with a model" sent under "Ask every time" has one ledger row per stretch of rounds the person allowed (ADR-0024
 * §3, §4): its cost is their sum (an estimate when any of them is one), with the newest row's cache tokens and consent.
 */
export async function turnCosts(
  exec: Exec, settings: Pick<Settings, 'ai'>, workspaceId: string, chatId: string, previewIds: string[], now: Date = new Date(),
): Promise<Map<string, AiReplyCost>> {
  const out = new Map<string, AiReplyCost>();
  const ids = [...new Set(previewIds)];
  if (!ids.length) return out;
  const rows = await exec.select().from(aiUsage).where(and(inArray(aiUsage.previewId, ids), eq(aiUsage.workspaceId, workspaceId)))
    .orderBy(asc(aiUsage.createdAt), asc(aiUsage.id));
  if (!rows.length) return out;
  const total = await subjectTotals(exec, workspaceId, { kind: 'chat', id: chatId });
  const caps = await capsInForce(exec, settings, workspaceId);
  const consentIds = [...new Set(rows.map(r => r.consentId).filter((id): id is string => !!id))];
  const ceilings = new Map(consentIds.length
    ? (await exec.select({ id: aiConsent.id, ceiling: aiConsent.ceilingMicroUsd }).from(aiConsent)
      .where(and(inArray(aiConsent.id, consentIds), eq(aiConsent.workspaceId, workspaceId)))).map(c => [c.id, c.ceiling])
    : []);
  const consentTotals = await consentTotalsOf(exec, consentIds);
  const left = new Map<string, Pick<AiReplyCost, 'daily' | 'monthly'>>();
  const sums = new Map<string, ReturnType<typeof usageCost>>();
  for (const row of rows) {
    const provider = row.provider as AiProviderName;
    if (!left.has(provider)) {
      left.set(provider, {
        monthly: {
          ...usagePeriod(caps[provider].monthly.capMicro, await monthTotals(exec, provider, currentMonth(now))), resetsAt: monthResetsAt(now).toISOString(),
        },
        daily: { ...usagePeriod(caps[provider].daily.capMicro, await dayTotals(exec, provider, now)), resetsAt: dayWindow(now).end.toISOString() },
      });
    }
    const cost = usageCost(row);
    const before = sums.get(row.previewId);
    const sum = before
      ? {
        micro: before.micro + cost.micro,
        basis: before.basis === 'estimate' || cost.basis === 'estimate' ? 'estimate' as const
          : before.basis === 'not_billed' && cost.basis === 'not_billed' ? 'not_billed' as const : 'reported' as const,
      }
      : cost;
    sums.set(row.previewId, sum);
    const totals = row.consentId ? consentTotals.get(row.consentId) : undefined;
    out.set(row.previewId, {
      callUsd: microToUsd(sum.micro),
      basis: sum.basis,
      priceVersion: row.priceVersion ?? PRICE_VERSION,
      cacheReadTokens: row.cacheReadTokens,
      total: { kind: 'chat', id: chatId, totalUsd: microToUsd(total.totalMicro), estimatedUsd: microToUsd(total.estimatedMicro), calls: total.calls },
      ...left.get(provider)!,
      consent: row.consentId && ceilings.has(row.consentId)
        ? consentCost(ceilings.get(row.consentId) ?? null, totals ?? { settledMicro: 0, reservedMicro: 0, unreportedMicro: 0, calls: 0 })
        : null,
    });
  }
  return out;
}
