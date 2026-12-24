// #13 AI hard caps (ADR-0007, BUILD-BASELINE §8 item 9), with daily caps and caps the owner stores (ADR-0015 §11).
// Per provider, in USD, enforced inside POII on top of provider-side limits, for two periods: the calendar month and
// the calendar day, both in UTC. The ledger is `ai_usage`:
//   - before a call, the preview's upper estimate is reserved (state `reserved`), under a per-provider lock;
//   - after it, the row is settled with the cost pricing.ts computes from the provider's reported usage (ADR-0018 §4:
//     uncached input, cache writes, cache reads and output each at its own price). This file only adds up micro-USD.
// A call is refused (409 cap_reached, nothing sent) when, for the month or for the day, spent + reserved + this
// estimate would exceed that period's cap. The month is the row's `month`; the day is the row's `created_at` (the
// moment of the reservation), so a reservation counts against the day it was made, settled or not.
// A reservation that is never settled (process killed mid-call) keeps counting: the cap errs on the safe side.
// The ledger counts across the instance, as before; release one has one workspace per install.
//
// Which cap applies: the one the owner stored for the request's workspace (`ai_cap`, PUT /v1/ai/caps), otherwise the
// setting (POII_AI_DAILY_CAP_USD_*, POII_AI_MONTHLY_CAP_USD_*).
// The same ledger gives the running total of what a reply belongs to (subjectTotals; ADR-0015 §11, cost on every reply).
// ADR-0019 §7: a call sent under a consent with a ceiling is also checked against that ceiling, in the same reservation and
// after the caps (consent.ts checkCeiling), so a ceiling can stop AI before a cap does and never lets it past one; when
// both would stop a call, the refusal names the cap.
// ADR-0022: an approver's AI comes from the owner's allowance, with the approver's own daily cap per provider. In the same
// reservation, before the caps, the sender's role and allowance are read again (allowance.ts: 403 when taken away); then
// the workspace's monthly cap, its daily cap, the person's own daily cap (their own ledger rows of the UTC day), and the
// ceiling, in that order: both kinds of cap apply, the first reached stops, and `details.scope` says whose it was.
import { and, eq, gte, inArray, lt, min, sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { Settings } from '../config.js';
import { aiCap, aiPreview, aiUsage } from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import type { AiLedgerTask, AiProviderName, AiSubject, AiTier, AiUsageInfo, AiUsagePeriod, AiUsageRow } from '../ports/ai-execution.js';
import { aiProviderNames } from '../ports/ai-execution.js';
import { sendAllowance } from './allowance.js';
import { checkCeiling, type ConsentReservation } from './consent.js';
import { microToUsd, usdToMicro } from './pricing.js';

export const capPeriods = ['daily', 'monthly'] as const;
export type CapPeriod = (typeof capPeriods)[number];

/** Calendar month in UTC, YYYY-MM. */
export const currentMonth = (now: Date): string => now.toISOString().slice(0, 7);
/** Calendar day in UTC, YYYY-MM-DD. */
export const currentDay = (now: Date): string => now.toISOString().slice(0, 10);

/** The UTC day holding `now`: its first instant and the first instant of the next day (when the daily cap resets). */
export function dayWindow(now: Date): { start: Date; end: Date } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return { start, end: new Date(start.getTime() + 86_400_000) };
}

/** The first instant of the next UTC month (when the monthly cap resets). */
export const monthResetsAt = (now: Date): Date => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

export interface MonthTotals {
  spentMicro: number;
  reservedMicro: number;
  calls: number;
}
export type PeriodTotals = MonthTotals;

const totalsColumns = {
  spent: sql<string>`coalesce(sum(${aiUsage.actualMicroUsd}) filter (where ${aiUsage.state} = 'settled'), 0)`,
  reserved: sql<string>`coalesce(sum(${aiUsage.reservedMicroUsd}) filter (where ${aiUsage.state} = 'reserved'), 0)`,
  calls: sql<string>`count(*)`,
};

function toTotals(row: { spent: string; reserved: string; calls: string } | undefined): PeriodTotals {
  return { spentMicro: Number(row?.spent ?? 0), reservedMicro: Number(row?.reserved ?? 0), calls: Number(row?.calls ?? 0) };
}

export async function monthTotals(exec: Exec, provider: AiProviderName, month: string): Promise<MonthTotals> {
  return toTotals((await exec.select(totalsColumns).from(aiUsage).where(and(eq(aiUsage.provider, provider), eq(aiUsage.month, month))))[0]);
}

/** The ledger of the UTC day holding `now`: rows reserved from its first instant up to the next day's. */
export async function dayTotals(exec: Exec, provider: AiProviderName, now: Date): Promise<PeriodTotals> {
  const { start, end } = dayWindow(now);
  return toTotals((await exec.select(totalsColumns).from(aiUsage)
    .where(and(eq(aiUsage.provider, provider), gte(aiUsage.createdAt, start), lt(aiUsage.createdAt, end))))[0]);
}

/**
 * ADR-0022: one person's own ledger of the UTC day holding `now` for a provider: the rows they reserved from its first
 * instant up to the next day's, settled or in progress. Their own daily cap counts these.
 */
export async function personDayTotals(exec: Exec, workspaceId: string, actorId: string, provider: AiProviderName, now: Date): Promise<PeriodTotals> {
  const { start, end } = dayWindow(now);
  return toTotals((await exec.select(totalsColumns).from(aiUsage).where(and(
    eq(aiUsage.workspaceId, workspaceId), eq(aiUsage.actorId, actorId), eq(aiUsage.provider, provider),
    gte(aiUsage.createdAt, start), lt(aiUsage.createdAt, end),
  )))[0]);
}

/** personDayTotals for several people of one workspace at once, by `${actorId}:${provider}` (missing: nothing spent). */
export async function personDayTotalsOf(exec: Exec, workspaceId: string, actorIds: string[], now: Date): Promise<Map<string, PeriodTotals>> {
  const out = new Map<string, PeriodTotals>();
  if (!actorIds.length) return out;
  const { start, end } = dayWindow(now);
  const rows = await exec.select({ actorId: aiUsage.actorId, provider: aiUsage.provider, ...totalsColumns }).from(aiUsage).where(and(
    eq(aiUsage.workspaceId, workspaceId), inArray(aiUsage.actorId, actorIds), gte(aiUsage.createdAt, start), lt(aiUsage.createdAt, end),
  )).groupBy(aiUsage.actorId, aiUsage.provider);
  for (const row of rows) out.set(`${row.actorId}:${row.provider}`, toTotals(row));
  return out;
}

export function usagePeriod(capMicro: number, totals: PeriodTotals): AiUsagePeriod {
  return {
    capUsd: microToUsd(capMicro),
    spentUsd: microToUsd(totals.spentMicro),
    reservedUsd: microToUsd(totals.reservedMicro),
    remainingUsd: microToUsd(Math.max(0, capMicro - totals.spentMicro - totals.reservedMicro)),
    calls: totals.calls,
  };
}

/** One provider's month (the top-level figures, as before) and day. */
export function usageRow(provider: AiProviderName, caps: ProviderCaps, month: PeriodTotals, day: PeriodTotals): AiUsageRow {
  return { provider, ...usagePeriod(caps.monthly.capMicro, month), daily: usagePeriod(caps.daily.capMicro, day) };
}

/**
 * GET /v1/ai/usage: the month and the UTC day holding `now`, per provider, against the caps in force for a workspace.
 * Only the ledger is read, so it answers with AI off too (the owner reads what was spent, as the caps page shows it).
 */
export async function ledgerUsage(exec: Exec, settings: Pick<Settings, 'ai'>, workspaceId: string, now: Date): Promise<AiUsageInfo> {
  const month = currentMonth(now);
  const caps = await capsInForce(exec, settings, workspaceId);
  const providers: AiUsageRow[] = [];
  for (const provider of aiProviderNames) {
    providers.push(usageRow(provider, caps[provider], await monthTotals(exec, provider, month), await dayTotals(exec, provider, now)));
  }
  return { month, monthResetsAt: monthResetsAt(now), day: currentDay(now), dayResetsAt: dayWindow(now).end, providers };
}

// ----- the running total of what a reply belongs to (ADR-0015 §11, cost on every reply) -------------------------

export interface SubjectTotals {
  /** Settled costs plus calls in progress at their reserved upper estimate. */
  totalMicro: number;
  /** The part of the total that is an estimate: calls in progress, and settled calls whose provider reported no usage. */
  estimatedMicro: number;
  calls: number;
}

/**
 * Every AI call made for a subject in a workspace, across providers, days and months. A source's calls are the ledger
 * rows of the previews that worked on it (`ai_usage.preview_id` is the preview's id; `ai_preview.source_id` its
 * source). Previews go with their source, so a deleted source has no total; the ledger rows stay for the caps. A chat's
 * calls are those of its turns' previews (task `ask`, `source_id` the chat's id).
 */
/**
 * One ledger row's cost as a reply shows it (ADR-0015 §11): settled with reported usage (`reported`), rejected by the
 * provider with nothing billed (`not_billed`), or its reserved upper estimate, while in progress or when no usage was
 * reported (`estimate`).
 */
export function usageCost(row: { state: string; reservedMicroUsd: number; actualMicroUsd: number | null; inputTokens: number | null }): {
  micro: number; basis: 'reported' | 'estimate' | 'not_billed';
} {
  if (row.state !== 'settled' || row.actualMicroUsd === null) return { micro: row.reservedMicroUsd, basis: 'estimate' };
  if (row.inputTokens !== null) return { micro: row.actualMicroUsd, basis: 'reported' };
  return { micro: row.actualMicroUsd, basis: row.actualMicroUsd === 0 ? 'not_billed' : 'estimate' };
}

export async function subjectTotals(exec: Exec, workspaceId: string, subject: AiSubject): Promise<SubjectTotals> {
  const row = (await exec.select({
    settled: sql<string>`coalesce(sum(${aiUsage.actualMicroUsd}) filter (where ${aiUsage.state} = 'settled'), 0)`,
    reserved: sql<string>`coalesce(sum(${aiUsage.reservedMicroUsd}) filter (where ${aiUsage.state} = 'reserved'), 0)`,
    unreported: sql<string>`coalesce(sum(${aiUsage.actualMicroUsd}) filter (where ${aiUsage.state} = 'settled' and ${aiUsage.inputTokens} is null), 0)`,
    calls: sql<string>`count(*)`,
  }).from(aiUsage)
    .innerJoin(aiPreview, eq(aiPreview.id, aiUsage.previewId))
    .where(and(
      eq(aiUsage.workspaceId, workspaceId), eq(aiPreview.workspaceId, workspaceId), eq(aiPreview.sourceId, subject.id),
      // ADR-0020 §7: a chat's running total is every `ask` call of its turns (a chat's id is its source's id); ADR-0024 §4:
      // every turn of `work` too (one ledger row per turn, settled at the sum of its rounds).
      subject.kind === 'chat' ? inArray(aiPreview.task, ['ask', 'work']) : undefined,
    )))[0];
  const settled = Number(row?.settled ?? 0);
  const reserved = Number(row?.reserved ?? 0);
  return { totalMicro: settled + reserved, estimatedMicro: reserved + Number(row?.unreported ?? 0), calls: Number(row?.calls ?? 0) };
}

// ----- which cap applies (ADR-0015 §11) ------------------------------------------------------------------------------

/** A cap in force: the stored one (`stored`, with who changed it last and when) or the setting (`setting`). */
export interface CapInForce {
  capMicro: number;
  source: 'stored' | 'setting';
  settingMicro: number;
  changedAt: Date | null;
  changedByActorId: string | null;
}
export type ProviderCaps = Record<CapPeriod, CapInForce>;
export type WorkspaceCaps = Record<AiProviderName, ProviderCaps>;

/** The setting for one provider and period, in micro-USD. */
export function settingCapMicro(settings: Pick<Settings, 'ai'>, provider: AiProviderName, period: CapPeriod): number {
  const s = settings.ai[provider];
  return usdToMicro(period === 'daily' ? s.dailyCapUsd : s.monthlyCapUsd);
}

/** Every cap in force for a workspace: the stored value where the owner set one, the setting otherwise. */
export async function capsInForce(exec: Exec, settings: Pick<Settings, 'ai'>, workspaceId: string): Promise<WorkspaceCaps> {
  const rows = await exec.select().from(aiCap).where(eq(aiCap.workspaceId, workspaceId));
  const out = {} as WorkspaceCaps;
  for (const provider of aiProviderNames) {
    out[provider] = {} as ProviderCaps;
    for (const period of capPeriods) {
      const settingMicro = settingCapMicro(settings, provider, period);
      const row = rows.find(r => r.provider === provider && r.period === period);
      out[provider][period] = row
        ? { capMicro: row.capMicroUsd, source: 'stored', settingMicro, changedAt: row.updatedAt, changedByActorId: row.updatedByActorId }
        : { capMicro: settingMicro, source: 'setting', settingMicro, changedAt: null, changedByActorId: null };
    }
  }
  return out;
}

/**
 * The monthly cap for metrics, which have no request workspace: the lowest one stored for this provider, or the setting
 * when none is stored. Release one has one workspace per install, so this is that workspace's cap in force.
 */
export async function installMonthlyCapMicro(exec: Exec, settings: Pick<Settings, 'ai'>, provider: AiProviderName): Promise<number> {
  const row = (await exec.select({ lowest: min(aiCap.capMicroUsd) }).from(aiCap)
    .where(and(eq(aiCap.provider, provider), eq(aiCap.period, 'monthly'))))[0];
  return row?.lowest === null || row?.lowest === undefined ? settingCapMicro(settings, provider, 'monthly') : Number(row.lowest);
}

// ----- reserving and settling --------------------------------------------------------------------------------------

/** Serializes reservations per provider across every API instance sharing the database (and cap changes with them). */
export async function lockProvider(tx: Exec, provider: AiProviderName): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.ai.cap:${provider}`}))`);
}

export interface Reservation {
  id: string;
  workspaceId: string;
  actorId: string;
  provider: AiProviderName;
  model: string;
  /** The moment of the reservation: its month and UTC day, and the row's `created_at`. */
  now: Date;
  previewId: string;
  promptSha256: string;
  estimateMicro: number;
  caps: ProviderCaps;
  /** ADR-0018: the price table the estimate used, the task and the tier. */
  priceVersion: string;
  /** `transcribe` (ADR-0029, ai/transcription.ts) is not one of the port's tasks: it sends sound, not text. */
  task: AiLedgerTask | 'transcribe';
  tier: AiTier;
  /** ADR-0019: the consent the call is sent under (its ceiling is checked after the caps); null in `every_request`. */
  consent: ConsentReservation | null;
}

const wouldExceed = (capMicro: number, totals: PeriodTotals, estimateMicro: number): boolean => {
  const committed = totals.spentMicro + totals.reservedMicro;
  return committed >= capMicro || committed + estimateMicro > capMicro;
};

/**
 * Reserves the estimate or throws 409 cap_reached (or, after the caps, 409 consent_out_of_scope with `ceiling` for a call
 * under a consent whose ceiling it would pass). Call inside a transaction after lockProvider. The month is checked
 * first: when both periods have run out, the refusal names the month, because waiting for the next day would not help.
 * `details` carries the period that ran out (`period`, `daily` or `monthly`) with its figures at the top level, as the
 * monthly refusal always had them, when it resets (`resetsAt`), and both periods in `monthly` and `daily`.
 * ADR-0022: first the sender's allowance, read again under the lock (403 role_not_allowed when an approver's allowance,
 * or its top tier, was taken away); after the workspace's caps, an approver's own daily cap (`scope: person`, its
 * figures at the top level and in `person`). Workspace refusals say `scope: workspace`.
 */
export async function reserve(tx: Exec, r: Reservation): Promise<void> {
  const person = await sendAllowance(tx, { workspaceId: r.workspaceId, actorId: r.actorId, provider: r.provider, tier: r.tier });
  const month = currentMonth(r.now);
  const day = currentDay(r.now);
  const monthly = await monthTotals(tx, r.provider, month);
  const daily = await dayTotals(tx, r.provider, r.now);
  const period: CapPeriod | null = wouldExceed(r.caps.monthly.capMicro, monthly, r.estimateMicro) ? 'monthly'
    : wouldExceed(r.caps.daily.capMicro, daily, r.estimateMicro) ? 'daily'
      : null;
  if (period) {
    const figures = { monthly: usagePeriod(r.caps.monthly.capMicro, monthly), daily: usagePeriod(r.caps.daily.capMicro, daily) };
    const resetsAt = (period === 'monthly' ? monthResetsAt(r.now) : dayWindow(r.now).end).toISOString();
    const message = period === 'monthly'
      ? `The ${r.provider} cap for ${month} is reached (or this action would exceed it); nothing was sent. The manual path keeps working.`
      : `The ${r.provider} daily cap for ${day} (UTC) is reached (or this action would exceed it); nothing was sent. It resets at ${resetsAt}. The manual path keeps working.`;
    throw new AppError(409, 'cap_reached', message, {
      provider: r.provider,
      scope: 'workspace',
      period,
      ...figures[period],
      month,
      day,
      resetsAt,
      estimatedCostUsd: microToUsd(r.estimateMicro),
      ...figures,
    });
  }
  if (person) {
    const mine = await personDayTotals(tx, r.workspaceId, r.actorId, r.provider, r.now);
    if (wouldExceed(person.capMicro, mine, r.estimateMicro)) {
      const own = usagePeriod(person.capMicro, mine);
      const resetsAt = dayWindow(r.now).end.toISOString();
      throw new AppError(409, 'cap_reached',
        `Your own daily ${r.provider} limit for ${day} (UTC) is reached (or this action would exceed it); nothing was sent. `
        + `It resets at ${resetsAt}; the owner sets it on People. The manual path keeps working.`, {
          provider: r.provider,
          scope: 'person',
          period: 'daily',
          ...own,
          month,
          day,
          resetsAt,
          estimatedCostUsd: microToUsd(r.estimateMicro),
          person: own,
          monthly: usagePeriod(r.caps.monthly.capMicro, monthly),
          daily: usagePeriod(r.caps.daily.capMicro, daily),
        });
    }
  }
  if (r.consent) await checkCeiling(tx, r.consent, r.estimateMicro);
  await tx.insert(aiUsage).values({
    id: r.id, workspaceId: r.workspaceId, actorId: r.actorId, provider: r.provider, model: r.model, month,
    previewId: r.previewId, promptSha256: r.promptSha256, state: 'reserved', reservedMicroUsd: r.estimateMicro, createdAt: r.now,
    priceVersion: r.priceVersion, task: r.task, tier: r.tier,
    consentId: r.consent?.id ?? null, consentMode: r.consent?.mode ?? 'every_request',
  });
}

export async function settle(
  exec: Exec,
  id: string,
  outcome: {
    actualMicro: number; inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null; cacheWriteTokens: number | null;
    outcome: string;
  },
): Promise<void> {
  await exec.update(aiUsage).set({
    state: 'settled',
    actualMicroUsd: outcome.actualMicro,
    inputTokens: outcome.inputTokens,
    outputTokens: outcome.outputTokens,
    cacheReadTokens: outcome.cacheReadTokens,
    cacheWriteTokens: outcome.cacheWriteTokens,
    outcome: outcome.outcome,
    settledAt: new Date(),
  }).where(eq(aiUsage.id, id));
}
