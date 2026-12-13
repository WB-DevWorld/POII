// ADR-0021 §9 (release one, step 7): organising runs. Under `once` and `standing`, organising is always a run: a background
// job (`ai.organise_run`, ADR-0017) over a list of sources fixed when a person starts it, one request at a time.
//
// Starting one (`POST /v1/ai/organise/runs`, `ai_execute`, with an Idempotency-Key): in one transaction, under the
// provider's lock, POII fixes the list (at most 200 sources still to do; never-send ones left out and listed), creates
// the job (its id derived from the Idempotency-Key, so a retry never starts a second run) and, without a consent named,
// the run's own approval: a `once` consent whose subject is the run (`run`, the job's id), naming `organise` at the run's
// tier, with a ceiling (by default the run's upper estimate, rounded up to the cent) and an expiry (24 hours). A consent
// named instead must be the caller's own standing approval, or a `once` approval of the run's one source.
//
// The job, source by source and part by part: the source is read again (never-send since the start: skipped and
// counted, never sent); each part goes through the port's `runOrganise` (ADR-0019 §5 steps 1 to 7 under the run's
// consent, disclosure at both steps), with its preview id derived from the job, the source and the part, so a job taken
// over after a crash finds an already claimed part `preview_used` and never sends it twice; the answer is stored as
// `suggested` rows (AiService.storeOrganise), never confirmed. Each source's outcome and the run's cost are kept in the
// job's result after every request. The run stops at a cap, at the ceiling, on a withdrawal or an expiry, on
// `out_of_credit`, or on a cancel; an error on one source does not stop it. At the end the run's own approval ends
// (`run_finished`); a cancel withdraws it (`withdrawn`, jobs.service.ts). Nothing in a source or an answer starts,
// widens or continues a run: only a person's request does.
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, ORGANISE_FROM_MAX_SOURCES, ORGANISE_RUN_JOB_KIND, ORGANISE_RUN_MAX_LISTED,
  ORGANISE_RUN_MAX_SOURCES,
  OrganiseRunRequest, type AiOrganiseCost, type AiOrganiseCostResponse, type OrganisePending, type OrganisePendingFrom,
  type OrganiseRunEstimate, type OrganiseRunFrom, type OrganiseRunRequestResult, type OrganiseRunResult, type OrganiseRunSource,
  type OrganiseRunSourceOutcome, type OrganiseRunStarted, type OrganiseRunStop,
} from '@poii/contracts';
import { and, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { aiDisabled } from '../../adapters/off.ai-execution.js';
import { lockProvider } from '../../ai/caps.js';
import { checkScope, consentInForce, consentOutOfScope, perRequestMaxMicro, type ConsentRow } from '../../ai/consent.js';
import { derivedId, organiseRunPreviewId } from '../../ai/execution.js';
import { ONE_SHOT_WRITES_CACHE } from '../../ai/factory.js';
import { organiseSizes } from '../../ai/organise.js';
import { microToUsd, PRICE_VERSION, priceOf, reservationMicroUsd, usdToMicro, type ModelPrice } from '../../ai/pricing.js';
import { can, requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { AI_EXECUTION_PORT, DB, SETTINGS } from '../../common/tokens.js';
import { iso, newId, parse } from '../../common/util.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { aiConsent, aiUsage, folder, importBatch, job, project, source } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { JobCancelled, JobRunner, type JobRun } from '../../jobs/job-runner.js';
import { aiProviderNames, aiTiers, TASK_DEFAULT_TIER, type AiExecution, type AiExecutionPort, type AiProviderName, type AiTier } from '../../ports/ai-execution.js';
import { OrganiseService } from '../organise/organise.service.js';
import { AiService, requireAiExecute, requireTopTier } from './ai.service.js';

type StartInput = z.output<typeof OrganiseRunRequest>;

/** The most sources a list given by `from` is read to (a folder, a project, a view or a batch): its newest 10,000. */
const FROM_MAX_SOURCES = ORGANISE_FROM_MAX_SOURCES;
const HOUR_MS = 3_600_000;
/** One cent in micro-USD: the smallest ceiling a consent can have. */
const CENT_MICRO = 10_000;

/**
 * ADR-0021 §3: true when source `s` has something to send under `scope`: its current revision has a passage that no
 * earlier organising request of that source covered (any passage under `all`), or is not indexed yet (its passages are
 * known when the run reaches it). One SQL expression on `s`, so a run's list (stillToDo) and the count of what is still
 * to do (pending) read exactly the same thing.
 */
function somethingToSend(scope: 'new' | 'all'): SQL {
  const uncovered = scope === 'all'
    ? sql`true`
    : sql`NOT EXISTS (SELECT 1 FROM organise_passage_done d WHERE d.source_id = s.id AND d.passage_sha256 = p.normalised_sha256)`;
  return sql`EXISTS (
    SELECT 1 FROM (SELECT r.id, r.normalised_sha256 FROM source_revision r WHERE r.source_id = s.id ORDER BY r.revision_no DESC LIMIT 1) rev
    WHERE rev.normalised_sha256 IS NULL OR EXISTS (SELECT 1 FROM source_passage p WHERE p.revision_id = rev.id AND ${uncovered}))`;
}

/** What the job holds, fixed when the run starts (ADR-0021 §9): the list, the provider, the tier, the scope and the consent. */
const RunPayload = z.object({
  v: z.literal(1),
  sourceIds: z.array(z.string()).min(1),
  provider: z.enum(aiProviderNames),
  tier: z.enum(aiTiers),
  model: z.string(),
  scope: z.enum(['new', 'all']),
  consentId: z.string(),
  runApproval: z.boolean(),
  neverSend: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
});
type RunPayload = z.infer<typeof RunPayload>;

/** The parts of a stored result the job reads back after a takeover. */
const Checkpoint = z.object({
  v: z.literal(1),
  stop: z.string().nullable(),
  sources: z.array(z.object({
    sourceId: z.string(),
    outcome: z.string(),
    reason: z.string().nullable(),
    parts: z.number().int().nonnegative(),
    requests: z.array(z.record(z.string(), z.unknown())),
    costUsd: z.number(),
  })),
}).passthrough();

/**
 * Ends an organising run's own approval (subject `run`, the job's id), under the provider's lock as a withdrawal is, so a
 * request reading its consent sees it in force or ended, never a mix: `run_finished` when the run has ended (POII ends it,
 * no `ended_by`), `withdrawn` when a person cancels the run. A standing or `once` approval the run used is never ended
 * here. Returns how many ended (0 or 1).
 */
export async function endRunApproval(tx: Exec, ctx: RequestContext, jobId: string, reason: 'run_finished' | 'withdrawn'): Promise<number> {
  const open = await tx.select({ id: aiConsent.id, provider: aiConsent.provider }).from(aiConsent).where(and(
    eq(aiConsent.workspaceId, ctx.workspace.id), eq(aiConsent.subjectKind, 'run'), eq(aiConsent.subjectId, jobId), isNull(aiConsent.endedAt),
  ));
  let n = 0;
  for (const row of open) {
    await lockProvider(tx, row.provider as AiProviderName);
    const ended = await tx.update(aiConsent).set({
      endedAt: new Date(), endedByActorId: reason === 'withdrawn' ? ctx.actor.id : null, endReason: reason,
    }).where(and(eq(aiConsent.id, row.id), isNull(aiConsent.endedAt))).returning();
    for (const e of ended) {
      n++;
      await audit(tx, ctx, 'ai.consent_ended', 'ai_consent', e.id, {
        reason, endedBy: reason === 'withdrawn' ? 'person' : 'poii', grantedByActorId: e.grantedByActorId, provider: e.provider, mode: e.mode,
        subject: { kind: 'run', id: jobId },
      });
    }
  }
  return n;
}

/** The source outcome its requests add up to: `failed` if any failed, `reused` if every one used an earlier answer. */
function outcomeOf(entry: OrganiseRunSource): { outcome: OrganiseRunSourceOutcome; reason: string | null } {
  if (!entry.requests.length) return { outcome: 'not_sent', reason: null };
  const failed = entry.requests.find(r => r.outcome !== null && r.outcome !== 'ok');
  if (failed) return { outcome: 'failed', reason: failed.outcome };
  if (entry.requests.every(r => r.status === 'reused')) return { outcome: 'reused', reason: null };
  return { outcome: 'sent', reason: null };
}

/** A refusal that stops the whole run, or one that ends only this source, or a part claimed before a takeover. */
type Verdict =
  | { kind: 'claimed' }
  | { kind: 'source'; outcome?: 'never_send'; reason?: string }
  | { kind: 'stop'; stop: OrganiseRunStop; details: Record<string, unknown> };

@Injectable()
export class OrganiseRunService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(AI_EXECUTION_PORT) private readonly ai: AiExecutionPort,
    @Inject(AiService) private readonly aiService: AiService,
    @Inject(OrganiseService) private readonly organise: OrganiseService,
    @Inject(JobRunner) private readonly runner: JobRunner,
  ) {}

  onModuleInit() {
    // ADR-0021 §9: `ai_execute` is checked again whenever the job runs, so a run of someone who lost it stops.
    this.runner.register(ORGANISE_RUN_JOB_KIND, 'ai_execute', run => this.handle(run));
  }

  // ----- starting a run -----------------------------------------------------------------------------------------------------

  /**
   * `POST /v1/ai/organise/runs`. Every refusal is audited (`ai.organise_run_refused`), as every run is. Only a person with
   * `ai_execute` starts a run: the owner, or an approver while the owner's AI allowance is on (ADR-0022); a token, a
   * viewer, an approver without the allowance and an assistant never. That is checked before the body is read, so they
   * are refused (403) whatever they send.
   */
  async start(ctx: RequestContext, body: unknown, idempotencyKey: string | undefined): Promise<OrganiseRunStarted> {
    let input: StartInput | null = null;
    try {
      requireAiExecute(ctx.actor);
      input = parse(OrganiseRunRequest, body);
      return await this.startRun(ctx, input, idempotencyKey);
    } catch (error) {
      if (error instanceof AppError) {
        const details = error.details && typeof error.details === 'object' ? error.details as Record<string, unknown> : {};
        await audit(this.db.orm, ctx, 'ai.organise_run_refused', 'job', null, {
          code: error.code, status: error.status, ...details, ...(input?.consentId ? { consentId: input.consentId } : {}),
        });
      }
      throw error;
    }
  }

  private async startRun(ctx: RequestContext, input: StartInput, idempotencyKey: string | undefined): Promise<OrganiseRunStarted> {
    if (!this.ai.enabled) throw aiDisabled();
    if (!idempotencyKey) {
      throw badRequest('invalid_idempotency_key', 'Starting an organising run needs an Idempotency-Key (1 to 200 characters), so that a retry never starts a second run');
    }
    const now = new Date();
    const workspaceId = ctx.workspace.id;
    const { consent, provider, tier, model, chosen, neverSend, nothingNew, remaining, estimate, ceilingMicro, expiresAt } = await this.plan(ctx, input, now);

    const jobId = derivedId(`poii.ai.organise_run:${workspaceId}:${ctx.actor.id}:${idempotencyKey}`);
    const consentId = consent?.id ?? newId();
    const payload: RunPayload = {
      v: 1, sourceIds: chosen, provider, tier, model, scope: input.scope, consentId, runApproval: !consent, neverSend: neverSend.length,
      estimatedCostUsd: microToUsd(estimate.micro),
    };
    await this.db.orm.transaction(async tx => {
      // The provider's lock: a grant and a withdrawal take it too, and two requests with the same key wait for each other.
      await lockProvider(tx, provider);
      if ((await tx.select({ id: job.id }).from(job).where(eq(job.id, jobId))).length) {
        throw conflict('conflict', 'A run with this Idempotency-Key was already started; it is never started twice', { jobId });
      }
      if (consent) {
        await consentInForce(tx, ctx, consent.id, now);
      } else {
        const tasks = [{ task: 'organise', tier, model }];
        await tx.insert(aiConsent).values({
          id: consentId, workspaceId, grantedByActorId: ctx.actor.id, mode: 'once', subjectKind: 'run', subjectId: jobId, provider, tasks,
          priceVersion: PRICE_VERSION, ceilingMicroUsd: ceilingMicro, createdAt: now, expiresAt,
        });
        await audit(tx, ctx, 'ai.consent_granted', 'ai_consent', consentId, {
          mode: 'once', subject: { kind: 'run', id: jobId }, provider, tasks, priceVersion: PRICE_VERSION,
          ceilingUsd: ceilingMicro === null ? null : microToUsd(ceilingMicro), expiresAt: expiresAt.toISOString(), replacesConsentId: null,
          sources: chosen.length,
        });
      }
      await tx.insert(job).values({
        id: jobId, workspaceId, createdByActorId: ctx.actor.id, kind: ORGANISE_RUN_JOB_KIND, payload, maxAttempts: 3,
      });
      await audit(tx, ctx, 'ai.organise_run_started', 'job', jobId, {
        consentId, runApproval: !consent, provider, tier, model, scope: input.scope, sourceIds: chosen, neverSend: neverSend.length,
        nothingNew, remaining, requests: estimate.requests, estimatedCostUsd: microToUsd(estimate.micro),
        ceilingUsd: ceilingMicro === null ? null : microToUsd(ceilingMicro), ...(input.from ? { from: input.from } : {}),
      });
    }, { isolationLevel: 'read committed' });

    return {
      jobId, consentId, runApproval: !consent, provider, tier, model, scope: input.scope, sourceIds: chosen,
      neverSend: neverSend.length, neverSendSourceIds: neverSend.slice(0, ORGANISE_RUN_MAX_LISTED), nothingNew, remaining,
      requests: estimate.requests, estimatedCostUsd: microToUsd(estimate.micro),
      ceilingUsd: ceilingMicro === null ? null : microToUsd(ceilingMicro), expiresAt: iso(expiresAt)!,
    };
  }

  /**
   * `POST /v1/ai/organise/estimate`: what starting this run would fix and reserve now, for its approval form (ADR-0021 §8,
   * §10). The same checks and refusals as starting it, with nothing created, sent or audited: `ai_execute` before the body
   * is read, as for starting it.
   */
  async estimateRun(ctx: RequestContext, body: unknown): Promise<OrganiseRunEstimate> {
    requireAiExecute(ctx.actor);
    const input = parse(OrganiseRunRequest, body);
    if (!this.ai.enabled) throw aiDisabled();
    const { provider, tier, model, chosen, neverSend, nothingNew, remaining, estimate, ceilingMicro, expiresAt } = await this.plan(ctx, input, new Date());
    return {
      provider, tier, model, scope: input.scope, sourceIds: chosen,
      neverSend: neverSend.length, neverSendSourceIds: neverSend.slice(0, ORGANISE_RUN_MAX_LISTED), nothingNew, remaining,
      requests: estimate.requests, estimatedCostUsd: microToUsd(estimate.micro), vocabulary: estimate.vocabulary,
      ceilingUsd: ceilingMicro === null ? null : microToUsd(ceilingMicro), expiresAt: iso(expiresAt)!,
    };
  }

  /**
   * What a run of `input` holds now (ADR-0021 §8, §9): the consent named, the provider and model, the list fixed (never-send
   * sources left out and listed; under `new`, those with nothing new left out), the upper estimate, and the ceiling and end
   * of its approval. Starting a run and its estimate both read it, so the form shows what starting it would fix.
   */
  private async plan(ctx: RequestContext, input: StartInput, now: Date) {
    const workspaceId = ctx.workspace.id;

    // A consent named: the caller's own, in force; a standing one, or a `once` one of the run's one source.
    let consent: ConsentRow | null = null;
    if (input.consentId) {
      consent = await consentInForce(this.db.orm, ctx, input.consentId, now);
      if (consent.subjectKind !== 'workspace' && consent.subjectKind !== 'source') {
        throw consentOutOfScope('subject', consent.id, { subject: { kind: consent.subjectKind, id: consent.subjectId } });
      }
    }
    const provider = input.provider ?? (consent?.provider as AiProviderName | undefined) ?? this.ai.status().defaultProvider;
    if (!provider) throw conflict('provider_unavailable', 'No AI provider is configured', { configured: [] });
    const tier: AiTier = input.tier ?? TASK_DEFAULT_TIER.organise;
    // ADR-0018 §3, ADR-0022 §4: the top tier only for a person allowed to choose it, as for a consent naming it.
    if (tier === 'top') requireTopTier(ctx.actor);
    const { model, price } = this.usableTier(provider, tier, now);

    // The list, fixed now: never-send sources left out and listed; under `new`, those with nothing new left out.
    const listed = input.sources ? [...new Set(input.sources)] : await this.listFrom(ctx, input.from!);
    const rows = listed.length
      ? await this.db.orm.select({ id: source.id, aiAllowed: source.aiAllowed }).from(source)
        .where(and(eq(source.workspaceId, workspaceId), inArray(source.id, listed)))
      : [];
    const byId = new Map(rows.map(r => [r.id, r]));
    if (input.sources) {
      const unknown = listed.filter(id => !byId.has(id));
      if (unknown.length) throw new AppError(404, 'not_found', 'Source not found', { sourceIds: unknown.slice(0, 20) });
    }
    const present = listed.filter(id => byId.has(id));
    const neverSend = present.filter(id => !byId.get(id)!.aiAllowed);
    const allowed = present.filter(id => byId.get(id)!.aiAllowed);
    const todo = await this.stillToDo(allowed, input.scope);
    const chosen = todo.slice(0, ORGANISE_RUN_MAX_SOURCES);
    const remaining = todo.length - chosen.length;
    const nothingNew = allowed.length - todo.length;
    if (!chosen.length) {
      throw conflict('nothing_new', 'Nothing on this list can be organised now: every source is never send to AI, has no text, or was organised before (ask for everything again with scope "all")', {
        listed: present.length, neverSend: neverSend.length, nothingNew,
      });
    }
    if (consent) {
      if (consent.subjectKind === 'source' && (chosen.length !== 1 || chosen[0] !== consent.subjectId)) {
        throw consentOutOfScope('subject', consent.id, {
          subject: { kind: 'source', id: consent.subjectId }, sourceIds: chosen.filter(id => id !== consent!.subjectId).slice(0, 20),
        });
      }
      await checkScope(this.db.orm, consent, { provider, task: 'organise', tier, model, sourceId: chosen[0]!, recordIds: [] });
    }

    // ADR-0021 §8: the run's upper estimate, the sum of the reservations its requests would make now.
    const estimate = await this.estimate(workspaceId, chosen, input.scope, provider, price);
    let ceilingMicro: number | null;
    let expiresAt: Date;
    if (consent) {
      ceilingMicro = consent.ceilingMicroUsd;
      expiresAt = consent.expiresAt;
    } else {
      // Default, owner to confirm: the upper estimate rounded up to the cent, within a consent's bounds.
      ceilingMicro = input.ceilingUsd !== undefined
        ? usdToMicro(input.ceilingUsd)
        : Math.min(usdToMicro(AI_CONSENT_MAX_CEILING_USD), Math.max(CENT_MICRO, Math.ceil(estimate.micro / CENT_MICRO) * CENT_MICRO));
      expiresAt = this.expiry(input.expiresAt, now);
    }
    return { consent, provider, tier, model, chosen, neverSend, nothingNew, remaining, estimate, ceilingMicro, expiresAt };
  }

  /** The provider's tier, when it can be used now (configured, priced, not retired); never another tier or model. */
  private usableTier(provider: AiProviderName, tier: AiTier, now: Date): { model: string; price: ModelPrice } {
    const status = this.ai.status().providers.find(p => p.provider === provider);
    if (!status?.configured) {
      throw conflict('provider_unavailable', `AI provider ${provider} is not configured`, {
        configured: this.ai.status().providers.filter(p => p.configured).map(p => p.provider),
      });
    }
    const t = status.tiers.find(x => x.tier === tier);
    const price = t?.available ? priceOf(provider, t.model, now) : null;
    if (!t || !price) {
      throw conflict('tier_unavailable', `The ${tier} tier of ${provider} cannot be used: ${t?.reason ?? `model ${t?.model ?? '(none)'} has no price`}`, {
        provider, tier, model: t?.model ?? null,
      });
    }
    return { model: t.model, price };
  }

  /** The run approval's end: 24 hours, or the one asked for, after now and within `once`'s longest (ADR-0019 §2). */
  private expiry(wanted: string | undefined, now: Date): Date {
    const hours = AI_CONSENT_EXPIRY_HOURS.once;
    if (wanted === undefined) return new Date(now.getTime() + hours.default * HOUR_MS);
    const at = new Date(wanted);
    const latest = now.getTime() + hours.max * HOUR_MS;
    if (at.getTime() <= now.getTime() || at.getTime() > latest) {
      throw badRequest('invalid_expiry', `A run's approval ends after now and at most ${hours.max / 24} days from now`, {
        expiresAt: wanted, latest: new Date(latest).toISOString(),
      });
    }
    return at;
  }

  /**
   * The requests the list needs now, each at its upper estimate (organise.ts organiseSizes, planned as each part will be).
   * A source not indexed yet counts as one request at the most one organising request can cost.
   */
  private async estimate(workspaceId: string, ids: string[], scope: 'new' | 'all', provider: AiProviderName, price: ModelPrice) {
    const rows = await this.db.orm.select().from(source).where(and(eq(source.workspaceId, workspaceId), inArray(source.id, ids)));
    const byId = new Map(rows.map(r => [r.id, r]));
    const longPromptTokens = price.longContext?.overInputTokens ?? null;
    const { sizes, vocabulary } = await organiseSizes(this.db.orm, {
      workspaceId, sources: ids.map(id => byId.get(id)!).filter(Boolean), scope, maxInputChars: this.settings.ai.maxInputChars, longPromptTokens,
    });
    const writes = ONE_SHOT_WRITES_CACHE[provider];
    let micro = 0;
    let requests = 0;
    for (const size of sizes) {
      if (size.notIndexed) {
        micro += perRequestMaxMicro(price, this.settings.ai, writes, 'organise');
        requests++;
        continue;
      }
      for (const tokens of size.partTokens) {
        micro += reservationMicroUsd(price, tokens, this.settings.ai.maxOutputTokens, writes);
        requests++;
      }
    }
    return { micro, requests, vocabulary };
  }

  // ----- the cost per 100 conversations ---------------------------------------------------------------------------------------

  /**
   * `GET /v1/ai/organise/cost` (ADR-0021 §8; ADR-0015's AI cost target): what organising cost per 100 sources sent for it,
   * from the ledger, for the last 30 days and since the start. Read with AI off too, as the usage is.
   */
  async cost(ctx: RequestContext): Promise<AiOrganiseCostResponse> {
    requireCapability(ctx.actor, 'read');
    const now = new Date();
    const from = new Date(now.getTime() - 30 * 24 * HOUR_MS);
    const [last30Days, sinceStart] = await Promise.all([this.costSince(ctx.workspace.id, from), this.costSince(ctx.workspace.id, null)]);
    return { asOf: iso(now)!, last30Days: { ...last30Days, from: iso(from)! }, sinceStart };
  }

  /**
   * The ledger's organising calls since `from` (all of them for null), each at the cost a reply shows (caps.ts usageCost):
   * settled from reported usage, else its reserved upper estimate. A call's source is its preview's; previews go with
   * their source, so calls for sources deleted since are counted apart and never divide the cost per source.
   */
  private async costSince(workspaceId: string, from: Date | null): Promise<AiOrganiseCost> {
    const rows = (await this.db.orm.execute<{ held: boolean; requests: number; sources: number; micro: string; estimated: string }>(sql`
      SELECT (p.id IS NOT NULL) AS held, count(*)::int AS requests, count(DISTINCT p.source_id)::int AS sources,
        coalesce(sum(CASE WHEN u.state = 'settled' AND u.actual_micro_usd IS NOT NULL THEN u.actual_micro_usd ELSE u.reserved_micro_usd END), 0)::text AS micro,
        coalesce(sum(CASE
          WHEN u.state <> 'settled' OR u.actual_micro_usd IS NULL THEN u.reserved_micro_usd
          WHEN u.input_tokens IS NULL THEN u.actual_micro_usd
          ELSE 0 END), 0)::text AS estimated
      FROM ai_usage u LEFT JOIN ai_preview p ON p.id = u.preview_id
      WHERE u.workspace_id = ${workspaceId} AND u.task = 'organise' ${from ? sql`AND u.created_at >= ${from}` : sql``}
      GROUP BY 1`)).rows;
    const held = rows.find(r => r.held);
    const gone = rows.find(r => !r.held);
    const micro = Number(held?.micro ?? 0);
    const sources = held?.sources ?? 0;
    return {
      sources, requests: held?.requests ?? 0, costUsd: microToUsd(micro), estimatedUsd: microToUsd(Number(held?.estimated ?? 0)),
      per100Usd: sources ? microToUsd((micro * 100) / sources) : null,
      deletedSources: { requests: gone?.requests ?? 0, costUsd: microToUsd(Number(gone?.micro ?? 0)) },
    };
  }

  /**
   * The sources of the list with something to send under `scope`, in the list's order: a current revision with a passage
   * not covered before (any passage under `all`), or one not indexed yet (its passages are known when the run reaches it).
   */
  private async stillToDo(ids: string[], scope: 'new' | 'all'): Promise<string[]> {
    if (!ids.length) return [];
    const todo = new Set<string>();
    for (let at = 0; at < ids.length; at += 1000) {
      const chunk = ids.slice(at, at + 1000);
      const result = await this.db.orm.execute<{ id: string }>(sql`
        SELECT s.id FROM source s
        WHERE s.id IN (${sql.join(chunk.map(id => sql`${id}`), sql`, `)}) AND ${somethingToSend(scope)}`);
      for (const row of result.rows) todo.add(row.id);
    }
    return ids.filter(id => todo.has(id));
  }

  /**
   * `GET /v1/ai/organise/pending` (ADR-0021 §2, §3): how many sources of `from` (a run's list, or one source as the
   * Reader counts it), or of the whole workspace without it, have passages not organised yet, as a run's list under `new` reads them (never-send ones left out and
   * counted apart; those with nothing new counted apart). Capability `read`, with AI on or off. One query after the
   * list's own check, whatever the list's size; it sends, creates and audits nothing, and names no source.
   *
   * A list is read as a run reads it (readOrder): its first FROM_MAX_SOURCES, newest first (a batch's first items), so the
   * counts never take in more than a run would. One more row is read to say whether the list goes on past them
   * (`limited`). The whole workspace is not a run's list: it is counted whole, and never `limited`.
   *
   * Each source's state is worked out once (MATERIALIZED: otherwise PostgreSQL repeats the check in every count), and a
   * never-send source is never checked. The check reads every passage of a source organised before, so its cost grows
   * with the passages listed.
   */
  async pending(ctx: RequestContext, from: OrganisePendingFrom | undefined): Promise<OrganisePending> {
    requireCapability(ctx.actor, 'read');
    const read = from ? this.readOrder(ctx, from, await this.fromIds(ctx, from), FROM_MAX_SOURCES + 1) : null;
    const row = (await this.db.orm.execute<{ sources: number; never_send: number; nothing_new: number; limited: boolean }>(sql`
      WITH ${read ? sql`r AS MATERIALIZED (${read}),` : sql``} t AS MATERIALIZED (
        SELECT CASE WHEN NOT s.ai_allowed THEN 2 WHEN ${somethingToSend('new')} THEN 1 ELSE 0 END AS state
        FROM source s
        WHERE s.workspace_id = ${ctx.workspace.id}${read ? sql` AND s.id IN (SELECT r.id FROM r WHERE r.n <= ${FROM_MAX_SOURCES})` : sql``}
      )
      SELECT count(*) FILTER (WHERE state = 1)::int AS sources, count(*) FILTER (WHERE state = 2)::int AS never_send,
        count(*) FILTER (WHERE state = 0)::int AS nothing_new,
        ${read ? sql`(SELECT count(*) FROM r) > ${FROM_MAX_SOURCES}` : sql`false`} AS limited
      FROM t`)).rows[0];
    return { sources: row?.sources ?? 0, neverSend: row?.never_send ?? 0, nothingNew: row?.nothing_new ?? 0, limited: row?.limited ?? false };
  }

  /**
   * The ids of the sources `from` names, as one SQL query (column `id`; unordered, unlimited, a source possibly more than
   * once), once `from` is found in this workspace: a folder and every folder below it, a project (everything filed in it,
   * its folders included), the items an import batch brought in (the caller's own batch, or any with `oversee_work`, as
   * the import library shows them), a saved view as Files and folders lists it, or (the count only) one source. An unknown
   * `from`, or another workspace's, is 404 as an unknown id is. readOrder orders and limits it as a run reads it.
   */
  private async fromIds(ctx: RequestContext, from: OrganisePendingFrom): Promise<SQL> {
    const workspaceId = ctx.workspace.id;
    switch (from.kind) {
      case 'folder': {
        const found = await this.db.orm.select({ id: folder.id }).from(folder).where(and(eq(folder.id, from.id), eq(folder.workspaceId, workspaceId)));
        if (!found.length) throw notFound('Folder');
        return sql`
          WITH RECURSIVE below(id) AS (
            SELECT ${from.id}::uuid
            UNION SELECT f.id FROM folder f JOIN below b ON f.parent_folder_id = b.id WHERE f.workspace_id = ${workspaceId}
          )
          SELECT fs.source_id AS id FROM folder_source fs WHERE fs.folder_id IN (SELECT id FROM below)`;
      }
      case 'project': {
        const found = await this.db.orm.select({ id: project.id }).from(project).where(and(eq(project.id, from.id), eq(project.workspaceId, workspaceId)));
        if (!found.length) throw notFound('Project');
        return sql`SELECT sp.source_id AS id FROM source_project sp WHERE sp.project_id = ${from.id}`;
      }
      case 'import_batch': {
        // The asker's own batches; `oversee_work` (the owner) sees every batch, as the import library does.
        const found = await this.db.orm.select({ id: importBatch.id }).from(importBatch).where(and(
          eq(importBatch.id, from.id), eq(importBatch.workspaceId, workspaceId),
          can(ctx.actor, 'oversee_work') ? undefined : eq(importBatch.createdByActorId, ctx.actor.id),
        ));
        if (!found.length) throw notFound('Import batch');
        return sql`SELECT i.source_id AS id FROM import_item i WHERE i.batch_id = ${from.id} AND i.import_status = 'imported' AND i.source_id IS NOT NULL`;
      }
      case 'view':
        // A saved view reads exactly as Files and folders shows it.
        return sql`SELECT ${source.id} AS id FROM ${source} WHERE ${eq(source.workspaceId, workspaceId)} AND ${await this.organise.viewCondition(ctx, from.view)}`;
      case 'source': {
        // The count only (a run takes one source as `sources`): the source itself, as a run of it would find it.
        const found = await this.db.orm.select({ id: source.id }).from(source).where(and(eq(source.id, from.id), eq(source.workspaceId, workspaceId)));
        if (!found.length) throw notFound('Source');
        return sql`SELECT ${from.id}::uuid AS id`;
      }
    }
  }

  /**
   * `from`'s list in the order a run reads it, to `limit` rows, as one SQL query: column `id`, and `n`, its place from 1.
   * Newest first as Files and folders lists them (`listed` is fromIds' query for `from`); a batch in its own order, item by
   * item (a source may come twice, an item may name none), as the import library lists them. listFrom reads it for a run
   * and pending counts the same rows, so the two never differ.
   */
  private readOrder(ctx: RequestContext, from: OrganisePendingFrom, listed: SQL, limit: number): SQL {
    if (from.kind === 'import_batch') {
      return sql`
        SELECT i.source_id AS id, row_number() OVER (ORDER BY i.position, i.id) AS n FROM import_item i
        WHERE i.batch_id = ${from.id} AND i.import_status = 'imported'
        ORDER BY n LIMIT ${limit}`;
    }
    return sql`
      SELECT s.id, row_number() OVER (ORDER BY s.created_at DESC, s.id DESC) AS n FROM source s
      WHERE s.workspace_id = ${ctx.workspace.id} AND s.id IN (${listed})
      ORDER BY n LIMIT ${limit}`;
  }

  /** The sources `from` names, as a run takes them: the first FROM_MAX_SOURCES in readOrder's order, each once. */
  private async listFrom(ctx: RequestContext, from: OrganiseRunFrom): Promise<string[]> {
    // fromIds finds `from` first (404 when unknown here).
    const read = this.readOrder(ctx, from, await this.fromIds(ctx, from), FROM_MAX_SOURCES);
    const rows = (await this.db.orm.execute<{ id: string | null }>(read)).rows;
    return [...new Set(rows.map(r => r.id).filter((id): id is string => !!id))];
  }

  // ----- the job ------------------------------------------------------------------------------------------------------------

  /**
   * The `ai.organise_run` job. Source by source and part by part, as described at the top of this file. A takeover after a
   * crash starts from the result kept after the last request; a part claimed since is found `preview_used` and never sent
   * again. Only an unexpected error (not a refusal) leaves the job to be retried; on its last attempt the run's own
   * approval ends first.
   */
  private async handle(run: JobRun): Promise<Record<string, unknown>> {
    const payload = RunPayload.parse(run.job.payload);
    const { ctx } = run;
    const jobId = run.job.id;
    const coveredBefore = run.job.startedAt ?? run.job.createdAt;
    const state = this.resume(run.job.result, payload);
    const save = async () => {
      this.summarise(state);
      await this.db.orm.update(job).set({ result: state as unknown as Record<string, unknown>, updatedAt: new Date() })
        .where(and(eq(job.id, jobId), eq(job.leaseOwner, run.job.leaseOwner ?? '')));
    };
    const total = state.sources.length;
    try {
      for (const [index, entry] of state.sources.entries()) {
        if (state.stop) break;
        if (entry.outcome !== 'not_sent') continue;
        if (await run.cancelled()) throw new JobCancelled();
        const stopped = await this.organiseSource(run, payload, entry, coveredBefore, save);
        if (stopped) {
          state.stop = stopped.stop;
          state.stopDetails = stopped.details;
        }
        Object.assign(entry, entry.outcome === 'not_sent' ? outcomeOf(entry) : {});
        await save();
        await run.progress(index + 1, total, `${index + 1} of ${total} sources`);
      }
      state.stop ??= 'finished';
      await save();
      await this.finish(ctx, jobId, state, 'run_finished');
      return state as unknown as Record<string, unknown>;
    } catch (error) {
      if (error instanceof JobCancelled) {
        state.stop = 'cancelled';
        state.stopDetails = null;
        for (const entry of state.sources) if (entry.outcome === 'not_sent') Object.assign(entry, outcomeOf(entry));
        await save();
        await this.finish(ctx, jobId, state, 'withdrawn');
        throw error;
      }
      if (run.job.attempts >= run.job.maxAttempts) {
        // The last attempt: the run is over, so its own approval ends; the job then fails with the error.
        await this.db.orm.transaction(tx => endRunApproval(tx, ctx, jobId, 'run_finished')).catch(() => undefined);
      }
      throw error;
    }
  }

  /** The result kept after the last request (a takeover), or a fresh one with every source `not_sent`. */
  private resume(stored: unknown, payload: RunPayload): OrganiseRunResult {
    const fresh: OrganiseRunResult = {
      v: 1, consentId: payload.consentId, runApproval: payload.runApproval, provider: payload.provider, tier: payload.tier, model: payload.model,
      scope: payload.scope, stop: null, stopDetails: null,
      sources: payload.sourceIds.map(sourceId => ({ sourceId, outcome: 'not_sent', reason: null, parts: 0, requests: [], costUsd: 0 })),
      neverSendAtStart: payload.neverSend,
      counts: { sent: 0, reused: 0, nothing_new: 0, never_send: 0, failed: 0, not_sent: payload.sourceIds.length },
      requests: 0, costUsd: 0, reusedSources: 0, estimatedCostUsd: payload.estimatedCostUsd,
    };
    const kept = Checkpoint.safeParse(stored);
    if (!kept.success || kept.data.sources.length !== fresh.sources.length
      || kept.data.sources.some((s, i) => s.sourceId !== fresh.sources[i]!.sourceId)) return fresh;
    return { ...fresh, ...(kept.data as unknown as OrganiseRunResult), stop: null, stopDetails: null };
  }

  /** The run's totals from its sources. */
  private summarise(state: OrganiseRunResult): void {
    const counts: OrganiseRunResult['counts'] = { sent: 0, reused: 0, nothing_new: 0, never_send: 0, failed: 0, not_sent: 0 };
    let requests = 0;
    let micro = 0;
    for (const s of state.sources) {
      counts[s.outcome]++;
      requests += s.requests.length;
      s.costUsd = microToUsd(s.requests.reduce((n, r) => n + usdToMicro(r.costUsd), 0));
      micro += usdToMicro(s.costUsd);
    }
    state.counts = counts;
    state.requests = requests;
    state.costUsd = microToUsd(micro);
    state.reusedSources = counts.reused;
  }

  /** Ends the run: its own approval ends (`run_finished`, or `withdrawn` on a cancel) and the end is audited. */
  private async finish(ctx: RequestContext, jobId: string, state: OrganiseRunResult, reason: 'run_finished' | 'withdrawn'): Promise<void> {
    await this.db.orm.transaction(async tx => {
      if (state.runApproval) await endRunApproval(tx, ctx, jobId, reason);
      await audit(tx, ctx, 'ai.organise_run_finished', 'job', jobId, {
        consentId: state.consentId, stop: state.stop, stopDetails: state.stopDetails, counts: state.counts, requests: state.requests,
        costUsd: state.costUsd, reusedSources: state.reusedSources,
      });
    }, { isolationLevel: 'read committed' });
  }

  /**
   * One source of the run, part by part. Returns the refusal that stops the whole run, or null. The entry gets its
   * outcome here when the source ends early (`nothing_new`, `never_send`, `failed`); otherwise the caller adds up its
   * requests.
   */
  private async organiseSource(
    run: JobRun, payload: RunPayload, entry: OrganiseRunSource, coveredBefore: Date, save: () => Promise<void>,
  ): Promise<{ stop: OrganiseRunStop; details: Record<string, unknown> } | null> {
    const { ctx } = run;
    const sourceId = entry.sourceId;
    const src = (await this.db.orm.select({ id: source.id, aiAllowed: source.aiAllowed }).from(source)
      .where(and(eq(source.id, sourceId), eq(source.workspaceId, ctx.workspace.id))))[0];
    if (!src) {
      Object.assign(entry, { outcome: 'failed', reason: 'not_found' });
      return null;
    }
    if (!src.aiAllowed) {
      await this.skipNeverSend(ctx, run.job.id, entry);
      return null;
    }
    for (let part = entry.requests.reduce((n, r) => Math.max(n, r.part), 0) + 1; ; part++) {
      if (part > 1 && await run.cancelled()) throw new JobCancelled();
      const previewId = organiseRunPreviewId(run.job.id, sourceId, part);
      let execution: AiExecution;
      try {
        execution = await this.ai.runOrganise(ctx, {
          sourceId, provider: payload.provider, tier: payload.tier, scope: payload.scope, part, consentId: payload.consentId, jobId: run.job.id,
          previewId, coveredBefore,
        });
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        const verdict = await this.verdict(run, error, sourceId);
        if (verdict.kind === 'claimed') {
          entry.requests.push(await this.claimedBefore(part, previewId));
          await save();
          continue;
        }
        if (verdict.kind === 'stop') return { stop: verdict.stop, details: verdict.details };
        if (verdict.outcome === 'never_send') await this.skipNeverSend(ctx, run.job.id, entry);
        else if (verdict.reason) Object.assign(entry, { outcome: 'failed', reason: verdict.reason });
        // Nothing (more) to send: without a request yet, `nothing_new`; otherwise its requests give the outcome.
        else if (!entry.requests.length) Object.assign(entry, { outcome: 'nothing_new', reason: null });
        return null;
      }
      const stored = await this.aiService.storeOrganise(ctx, execution);
      const reply = stored.organise;
      entry.parts = execution.organise?.parts ?? entry.parts;
      entry.requests.push({
        part, previewId, status: execution.reuse ? 'reused' : 'sent', outcome: execution.outcome, costUsd: execution.usage.costUsd,
        suggestions: reply?.suggestions.length ?? 0, dropped: Object.fromEntries(Object.entries(reply?.dropped ?? {}).filter(([, n]) => (n ?? 0) > 0)),
        covered: reply?.covered ?? 0,
      });
      await save();
      // ADR-0021 §9: the provider's account has no credit left; nothing more is sent.
      if (execution.outcome === 'out_of_credit') return { stop: 'out_of_credit', details: { provider: execution.provider, sourceId, previewId } };
      // A failed part (a provider error, a malformed or truncated answer) ends this source: its passages stay new, and
      // nothing more is spent on it in this run. The run goes on with the next source.
      if (execution.outcome !== 'ok' || part >= entry.parts) return null;
    }
  }

  /** ADR-0021 §9: a source marked never send to AI since the run started is skipped, never sent, and said so. */
  private async skipNeverSend(ctx: RequestContext, jobId: string, entry: OrganiseRunSource): Promise<void> {
    Object.assign(entry, { outcome: 'never_send', reason: null });
    await audit(this.db.orm, ctx, 'ai.organise_run_skipped', 'source', entry.sourceId, { jobId, reason: 'never_send' });
  }

  /** A part claimed before a takeover: what the ledger says of it (nothing when it used a stored result). Never sent again. */
  private async claimedBefore(part: number, previewId: string): Promise<OrganiseRunRequestResult> {
    const row = (await this.db.orm.select({
      outcome: aiUsage.outcome, actual: aiUsage.actualMicroUsd, reserved: aiUsage.reservedMicroUsd, state: aiUsage.state,
    }).from(aiUsage).where(eq(aiUsage.previewId, previewId)).orderBy(desc(aiUsage.createdAt)).limit(1))[0];
    const micro = row ? (row.state === 'settled' ? row.actual ?? row.reserved : row.reserved) : 0;
    return {
      part, previewId, status: 'sent_before', outcome: (row?.outcome ?? null) as OrganiseRunRequestResult['outcome'], costUsd: microToUsd(micro),
      suggestions: 0, dropped: {}, covered: 0,
    };
  }

  /** What a refusal of one request means for the run: stop it, end this source, or a part claimed before. */
  private async verdict(run: JobRun, error: AppError, sourceId: string): Promise<Verdict> {
    const details = (error.details && typeof error.details === 'object' ? error.details : {}) as Record<string, unknown>;
    // ADR-0022 §6: the person's AI allowance (or its top tier) was taken away, or they were removed: every request after
    // it would be refused the same way, so the run stops, as on a withdrawal; nothing more is sent.
    if (error.status === 403) return { kind: 'stop', stop: 'unavailable', details: { code: error.code, capability: details.capability ?? null } };
    switch (error.code) {
      case 'preview_used':
        return { kind: 'claimed' };
      case 'nothing_new':
      case 'invalid_part':
        // Nothing (more) to send for this source: its requests so far give its outcome, or `nothing_new` without any.
        return { kind: 'source' };
      case 'ai_not_allowed': {
        const src = (await this.db.orm.select({ aiAllowed: source.aiAllowed }).from(source).where(eq(source.id, sourceId)))[0];
        return src && !src.aiAllowed ? { kind: 'source', outcome: 'never_send' } : { kind: 'source', reason: error.code };
      }
      case 'cap_reached':
        // ADR-0022: `scope` says whose cap it was (the workspace's, or the person's own daily cap).
        return {
          kind: 'stop', stop: 'cap_reached',
          details: { period: details.period, provider: details.provider, resetsAt: details.resetsAt, scope: details.scope ?? 'workspace' },
        };
      case 'consent_out_of_scope':
        return details.reason === 'ceiling'
          ? { kind: 'stop', stop: 'ceiling', details: { ceilingUsd: details.ceilingUsd, spentUsd: details.spentUsd, remainingUsd: details.remainingUsd } }
          : { kind: 'stop', stop: 'out_of_scope', details: { reason: details.reason } };
      case 'consent_required': {
        if (details.reason === 'expired') return { kind: 'stop', stop: 'expired', details: { expiredAt: details.expiredAt } };
        if (details.endReason === 'never_send') {
          // A `once` approval of this source ended because the source was marked never send to AI.
          return { kind: 'source', outcome: 'never_send' };
        }
        // Withdrawn (a cancel withdraws the run's own approval too), replaced, or not the caller's any more.
        if (await run.cancelled()) throw new JobCancelled();
        return { kind: 'stop', stop: 'withdrawn', details: { reason: details.reason, endReason: details.endReason ?? null } };
      }
      case 'ai_disabled':
      case 'provider_unavailable':
      case 'tier_unavailable':
        return { kind: 'stop', stop: 'unavailable', details: { code: error.code } };
      default:
        // An error on one source does not stop the run (not_found, preview_stale, …).
        return { kind: 'source', reason: error.code };
    }
  }
}
