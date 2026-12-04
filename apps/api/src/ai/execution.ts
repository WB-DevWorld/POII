// #13 AI: the gated provider execution behind the AI-execution port (ADR-0007).
//   preview: disclosure → the task's tier (or the one a person chose) → that tier's registration (refused when it is
//            unavailable; never another tier or model) → prompt → estimate at the current price table → stored
//            preview (no prompt text stored; the task, the tier and the price version) → audit (hash and ids).
//   execute: preview checks (the same provider, tier, model and price version) → disclosure again → rebuild the prompt
//            and prove it equals the preview (sha256) → reserve under the monthly and the daily cap in force (refuse:
//            nothing sent) → construct the provider client → send exactly the previewed text → settle from reported
//            usage, each part of the input at its own price (ADR-0018 §4) → audit → the reply's cost
//            (ADR-0015 §11: this call, the source's running total, and what is left today and this month).
//   run (ADR-0019 §5): under the caller's own consent (`once` or `standing`), both steps in one request, in this order:
//            the consent in force (409 consent_required) → disclosure (first check) → the scope, all but the ceiling
//            (409 consent_out_of_scope) → the preview stored with the consent → the execute path: disclosure again, the
//            rebuilt prompt proven by its sha256, then under the provider's lock the consent read again, the caps and the
//            ceiling (after the caps), then the send. The reply names the consent and what is left of it.
// Provider clients are created only inside execute, after disclosure and the cap have passed.
// ADR-0018 §6, reused results (result-cache.ts): after disclosure (and, under a consent, the scope) a preview looks up the
//            stored result for exactly the same text, model, output limit and instructions in the workspace and names it
//            (`reuse`). Using it (execute with `reuse: true`; run unless `reuse: false`) passes disclosure again, proves the
//            sha256, reads the material again under share locks, claims the preview and audits `ai.result_reused`: no
//            provider client, no reservation, no `ai_usage` row, no cap or ceiling used. Its candidates are anchored again
//            against the current text, and a suggestion the same model made before that a person rejected is left out.
//            A complete answer from the provider (`ok`, not stopped early) is stored in the settle transaction, replacing
//            the entry for its key ("Run again"); nothing else is ever stored.
import { and, eq, isNull } from 'drizzle-orm';
import { AppError, conflict, notFound } from '../common/errors.js';
import { audit } from '../common/audit.js';
import type { RequestContext } from '../common/request-context.js';
import { newId, sha256Hex } from '../common/util.js';
import type { Settings } from '../config.js';
import type { Db } from '../db/client.js';
import { aiPreview, aiResult } from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import type {
  AiConsentModeName, AiDefaultTierEstimate, AiExecution, AiExecutionPort, AiPreview, AiPreviewRequest, AiProviderClient, AiProviderName,
  AiProviderStatus, AiReplyCost, AiRunRequest, AiStatusInfo, AiTask, AiTier, AiUsageInfo, ProviderCallResult,
} from '../ports/ai-execution.js';
import { aiTasks, TASK_DEFAULT_TIER } from '../ports/ai-execution.js';
import { sendAllowance } from './allowance.js';
import { anchorCandidates } from './candidates.js';
import {
  capsInForce, currentMonth, dayTotals, dayWindow, ledgerUsage, lockProvider, monthResetsAt, monthTotals, reserve, settle, subjectTotals,
  usagePeriod,
} from './caps.js';
import {
  checkScope, consentCost, consentInForce, consentTotals, type ConsentMode, type ConsentReservation, type ConsentRow,
} from './consent.js';
import { aiNotAllowed, discloseForAi, type DisclosedMaterial } from './disclosure.js';
import {
  estimateInputTokens, microToUsd, PRICE_VERSION, reservationMicroUsd, settleMicroUsd, splitUsage, type ModelPrice,
} from './pricing.js';
import { buildPrompt, INSTRUCTIONS_VERSION } from './prompt.js';
import {
  findResult, linkInputs, materialStillAllowed, rejectedSuggestions, resultKey, reuseOffer, reuseUnavailable, storeResult, suggestionKey,
  type ResultMaterial,
} from './result-cache.js';
import { aiModelSettingName } from './settings.js';

/**
 * One provider's tier (ADR-0018 §2): what preview needs (model, price) and a factory used only by execute. Its caps are
 * read for the request's workspace on each call (caps.ts capsInForce: stored by the owner, or the settings); the caps are
 * per provider, whatever the tier.
 */
export interface ProviderRegistration {
  provider: AiProviderName;
  tier: AiTier;
  model: string;
  price: ModelPrice;
  /** Whether the request may write to the provider's prompt cache: the reservation then prices the input at the write price. */
  mayWriteCache: boolean;
  create: () => AiProviderClient;
}

/** Every available tier of every configured provider; a provider is listed only with at least one tier. */
export type ProviderRegistrations = Map<AiProviderName, Map<AiTier, ProviderRegistration>>;

const TIER_WORDS: Record<AiTier, string> = { small: 'small (Quick)', mid: 'mid (Standard)', top: 'top (Most capable)' };

/** The consent codes a run can be refused with; each refusal is audited as `ai.run_refused` (ADR-0019 §4). */
const CONSENT_CODES = new Set(['consent_required', 'consent_out_of_scope']);

/**
 * ADR-0019 §5, "retries never send twice": the id a run's preview gets from its Idempotency-Key, for this workspace and
 * person (an RFC 9562 version 8 UUID from a sha256). A retry while the first is still on its way finds that preview
 * claimed and is refused (409 preview_used); once the first has answered, the stored reply is replayed.
 */
export function runPreviewId(workspaceId: string, actorId: string, idempotencyKey: string): string {
  const h = sha256Hex(`poii.ai.run:${workspaceId}:${actorId}:${idempotencyKey}`).slice(0, 32).split('');
  h[12] = '8';
  h[16] = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  const x = h.join('');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

/** What a preview is made under: nothing (`every_request`), or the caller's consent in force. */
interface PreviewUnder {
  consent: ConsentRow | null;
  /** The preview's id, when the caller fixes it (a run with an Idempotency-Key). An unused one of the caller's is replaced. */
  previewId?: string;
}

type PreviewRow = typeof aiPreview.$inferSelect;

export class GatedAiExecution implements AiExecutionPort {
  readonly name = 'providers';
  readonly enabled = true;

  constructor(
    private readonly db: Db,
    private readonly settings: Settings,
    private readonly registrations: ProviderRegistrations,
    private readonly providerStatus: AiProviderStatus[],
    private readonly now: () => Date = () => new Date(),
  ) {}

  status(): AiStatusInfo {
    return {
      enabled: true,
      defaultProvider: this.defaultProvider(),
      priceVersion: PRICE_VERSION,
      tasks: aiTasks.map(task => ({ task, tier: TASK_DEFAULT_TIER[task] })),
      providers: this.providerStatus,
      previewTtlSeconds: this.settings.ai.previewTtlSeconds,
      maxInputChars: this.settings.ai.maxInputChars,
      maxOutputTokens: this.settings.ai.maxOutputTokens,
      logRequestText: this.settings.ai.logRequestText,
    };
  }

  async usage(ctx: RequestContext): Promise<AiUsageInfo> {
    return ledgerUsage(this.db.orm, this.settings, ctx.workspace.id, this.now());
  }

  /**
   * The monthly and daily caps in force for this provider in the request's workspace, what is left of each now, and
   * when each period starts again.
   */
  private async remaining(ctx: RequestContext, provider: AiProviderName) {
    const now = this.now();
    const caps = (await capsInForce(this.db.orm, this.settings, ctx.workspace.id))[provider];
    return {
      monthly: { ...usagePeriod(caps.monthly.capMicro, await monthTotals(this.db.orm, provider, currentMonth(now))), resetsAt: monthResetsAt(now) },
      daily: { ...usagePeriod(caps.daily.capMicro, await dayTotals(this.db.orm, provider, now)), resetsAt: dayWindow(now).end },
    };
  }

  /**
   * ADR-0015 §11, cost on every reply, read from the ledger once the call is settled: the call's cost, the running
   * total of the source it worked on, and what is left of the provider's caps now. Null when the ledger cannot be read:
   * the call is paid and settled by then, and its candidates must still be stored.
   */
  private async replyCost(
    ctx: RequestContext, provider: AiProviderName, sourceId: string, callMicro: number, basis: AiReplyCost['basis'],
    priceVersion: string, cacheReadTokens: number | null, consent: ConsentReservation | null,
  ): Promise<AiReplyCost | null> {
    try {
      const total = await subjectTotals(this.db.orm, ctx.workspace.id, { kind: 'source', id: sourceId });
      const left = await this.remaining(ctx, provider);
      // ADR-0019 §7: under a consent, what it has spent so far and what is left of its ceiling.
      const consentPart = consent ? consentCost(consent.ceilingMicro, await consentTotals(this.db.orm, consent.id)) : null;
      return {
        callUsd: microToUsd(callMicro),
        basis,
        priceVersion,
        cacheReadTokens,
        total: { kind: 'source', id: sourceId, totalUsd: microToUsd(total.totalMicro), estimatedUsd: microToUsd(total.estimatedMicro), calls: total.calls },
        daily: left.daily,
        monthly: left.monthly,
        consent: consentPart,
      };
    } catch {
      return null;
    }
  }

  /** ADR-0019 §4: a consent refusal is audited as `ai.run_refused` with its code and reason; never prompt text. */
  private async auditRunRefused(exec: Exec, ctx: RequestContext, sourceId: string, error: unknown, extra: Record<string, unknown> = {}) {
    if (!(error instanceof AppError) || !CONSENT_CODES.has(error.code)) return;
    await audit(exec, ctx, 'ai.run_refused', 'source', sourceId, { code: error.code, ...extra, ...(error.details as Record<string, unknown>) });
  }

  private defaultProvider(): AiProviderName | null {
    const wanted = this.settings.ai.defaultProvider;
    if (wanted && this.registrations.has(wanted)) return wanted;
    return [...this.registrations.keys()][0] ?? null;
  }

  /** True from the model's retirement date on (pricing.ts `retiresOn`): it cannot be used any more. */
  private retired(reg: ProviderRegistration): boolean {
    return reg.price.retiresOn !== undefined && this.now().toISOString().slice(0, 10) >= reg.price.retiresOn;
  }

  /** A provider's tier that can be used now, or undefined. */
  private tierOf(provider: AiProviderName, tier: AiTier): ProviderRegistration | undefined {
    const reg = this.registrations.get(provider)?.get(tier);
    return reg && !this.retired(reg) ? reg : undefined;
  }

  /**
   * The registration for a provider and tier. An unconfigured provider is `provider_unavailable`; a tier whose model
   * cannot be used is `tier_unavailable`. Never another tier or model in its place (ADR-0018 §2, §3).
   */
  private registration(provider: AiProviderName | undefined, tier: AiTier): ProviderRegistration {
    const name = provider ?? this.defaultProvider();
    const tiers = name ? this.registrations.get(name) : undefined;
    if (!name || !tiers) {
      throw conflict('provider_unavailable', `AI provider ${name ?? '(none)'} is not configured`, {
        configured: [...this.registrations.keys()],
      });
    }
    const reg = this.tierOf(name, tier);
    if (!reg) {
      const status = this.providerStatus.find(p => p.provider === name)?.tiers.find(t => t.tier === tier);
      const model = status?.model ?? tiers.get(tier)?.model ?? '(none)';
      const reason = tiers.get(tier) ? `model ${model} is past its retirement date` : status?.reason ?? `model ${model} has no price`;
      throw conflict('tier_unavailable',
        `The ${TIER_WORDS[tier]} tier of ${name} cannot be used: ${reason}. POII never moves a task to another tier or model by itself; `
        + `choose another tier, or the owner sets ${aiModelSettingName(name, tier)} to a model in the price table.`,
        { provider: name, tier, model, available: [...tiers.keys()].filter(t => this.tierOf(name, t)) });
    }
    return reg;
  }

  /** The same request at the task's own tier, for "about twice the cost"; null when that tier cannot be used. */
  private defaultTierEstimate(
    provider: AiProviderName, tier: AiTier, defaultTier: AiTier, inputTokensEstimate: number, maxOutputTokens: number,
  ): AiDefaultTierEstimate | null {
    if (tier === defaultTier) return null;
    const reg = this.tierOf(provider, defaultTier);
    if (!reg) return null;
    return {
      tier: defaultTier, model: reg.model,
      estimatedCostUsd: microToUsd(reservationMicroUsd(reg.price, inputTokensEstimate, maxOutputTokens, reg.mayWriteCache)),
    };
  }

  async preview(ctx: RequestContext, request: AiPreviewRequest): Promise<AiPreview> {
    return this.createPreview(ctx, request, { consent: null });
  }

  /**
   * ADR-0019 §5 steps 1 to 4 for every mode: disclosure, then (under a consent) the scope, then the prompt, its hash and
   * estimate, and the stored preview with the mode, the consent, the instructions' version and each context record's
   * version, so that "what was sent" can rebuild it (§6).
   */
  private async createPreview(ctx: RequestContext, request: AiPreviewRequest, under: PreviewUnder): Promise<AiPreview> {
    const consent = under.consent;
    const consentMode: AiConsentModeName = consent ? (consent.mode as ConsentMode) : 'every_request';
    const consentFields = { consentId: consent?.id ?? null, consentMode };
    let material: DisclosedMaterial;
    try {
      // Disclosure first: nothing else happens for a never-send source or record.
      material = await discloseForAi(this.db.orm, { ...request, workspaceId: ctx.workspace.id }, this.settings.ai.maxInputChars);
    } catch (error) {
      if (error instanceof AppError && error.code === 'ai_not_allowed') {
        await audit(this.db.orm, ctx, 'ai.preview_refused', 'source', request.sourceId, {
          reason: 'ai_not_allowed', ...(error.details as Record<string, unknown>), requestedRecordIds: request.recordIds ?? [],
          ...(consent ? consentFields : {}),
        });
      }
      throw error;
    }
    // ADR-0018 §1: the task decides the tier unless a person chose one; the tier's model is never swapped for another.
    const task: AiTask = request.task ?? 'find_decisions';
    const defaultTier = TASK_DEFAULT_TIER[task];
    const tier = request.tier ?? defaultTier;
    if (consent) {
      // ADR-0019 §5 step 3: the scope, all but the ceiling (checked in the reservation, after the caps).
      const provider = request.provider ?? (consent.provider as AiProviderName);
      try {
        await checkScope(this.db.orm, consent, {
          provider, task, tier, model: this.settings.ai[provider].models[tier], sourceId: material.source.id, recordIds: material.recordIds,
        });
      } catch (error) {
        await this.auditRunRefused(this.db.orm, ctx, material.source.id, error, { consentMode });
        throw error;
      }
    }
    const reg = this.registration(request.provider ?? (consent?.provider as AiProviderName | undefined), tier);
    const instructionsVersion = INSTRUCTIONS_VERSION;
    const recordVersions = material.records.map(r => ({ id: r.id, versionNo: r.versionNo }));
    const promptText = buildPrompt(material.documentText, material.records, instructionsVersion);
    const promptSha256 = sha256Hex(promptText);
    const inputTokensEstimate = estimateInputTokens(promptText);
    const maxOutputTokens = this.settings.ai.maxOutputTokens;
    const estimateMicro = reservationMicroUsd(reg.price, inputTokensEstimate, maxOutputTokens, reg.mayWriteCache);
    const previewId = under.previewId ?? newId();
    const expiresAt = new Date(this.now().getTime() + this.settings.ai.previewTtlSeconds * 1000);
    // ADR-0018 §6: only after disclosure (and the scope) has passed, the stored result for exactly this request.
    const stored = await findResult(this.db.orm, ctx.workspace.id, resultKey({
      task, provider: reg.provider, model: reg.model, maxOutputTokens, instructionsVersion, promptSha256,
    }), this.now());
    await this.db.orm.transaction(async tx => {
      if (under.previewId) {
        // A retry of a run with the same Idempotency-Key: an unused preview of the caller's is made again; one already
        // claimed (sent, or on its way) is never sent twice.
        const existing = (await tx.select({
          workspaceId: aiPreview.workspaceId, createdByActorId: aiPreview.createdByActorId, executedAt: aiPreview.executedAt,
        }).from(aiPreview).where(eq(aiPreview.id, previewId)).for('update'))[0];
        if (existing) {
          if (existing.executedAt || existing.workspaceId !== ctx.workspace.id || existing.createdByActorId !== ctx.actor.id) {
            throw conflict('preview_used', 'A request with this Idempotency-Key was already sent or is on its way; nothing was sent twice');
          }
          await tx.delete(aiPreview).where(eq(aiPreview.id, previewId));
        }
      }
      await tx.insert(aiPreview).values({
        id: previewId, workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, provider: reg.provider, model: reg.model,
        sourceId: material.source.id, revisionId: material.revisionId, startChar: material.startChar, endChar: material.endChar,
        recordIds: material.recordIds, promptSha256, promptChars: promptText.length, inputTokensEstimate, maxOutputTokens,
        estimatedCostMicroUsd: estimateMicro, expiresAt, priceVersion: PRICE_VERSION, task, tier,
        ...consentFields, instructionsVersion, recordVersions,
      });
      await audit(tx, ctx, 'ai.previewed', 'source', material.source.id, {
        previewId, provider: reg.provider, model: reg.model, task, tier, priceVersion: PRICE_VERSION,
        revisionId: material.revisionId, startChar: material.startChar,
        endChar: material.endChar, recordIds: material.recordIds, promptSha256, promptChars: promptText.length,
        inputTokensEstimate, maxOutputTokens, estimatedCostUsd: microToUsd(estimateMicro),
        ...consentFields, instructionsVersion, recordVersions, storedResultId: stored?.id ?? null,
        // Only ever AI-allowed material reaches this point; text is logged only when the owner opted in.
        ...(this.settings.ai.logRequestText ? { promptText } : {}),
      });
    });
    const cap = await this.remaining(ctx, reg.provider);
    return {
      previewId, provider: reg.provider, model: reg.model, task, tier, defaultTier, priceVersion: PRICE_VERSION,
      comparedToDefault: this.defaultTierEstimate(reg.provider, tier, defaultTier, inputTokensEstimate, maxOutputTokens),
      promptText, promptSha256, sourceId: material.source.id,
      revisionId: material.revisionId, startChar: material.startChar, endChar: material.endChar, recordIds: material.recordIds,
      inputTokensEstimate, maxOutputTokens, estimatedCostUsd: microToUsd(estimateMicro), remainingCapUsd: cap.monthly.remainingUsd,
      monthlyCapUsd: cap.monthly.capUsd, dailyCapUsd: cap.daily.capUsd, remainingDailyCapUsd: cap.daily.remainingUsd, expiresAt,
      reuse: stored ? reuseOffer(stored) : null,
    };
  }

  /** ADR-0018 §6: the key of the stored result for exactly what this preview sends. */
  private previewKey(preview: PreviewRow, task: AiTask): string {
    return resultKey({
      task, provider: preview.provider as AiProviderName, model: preview.model, maxOutputTokens: preview.maxOutputTokens,
      instructionsVersion: preview.instructionsVersion ?? 1, promptSha256: preview.promptSha256,
    });
  }

  /** ADR-0018 §6: what a stored result is made from, or used for: the preview's span and each context record's version. */
  private static materialOf(workspaceId: string, material: DisclosedMaterial): ResultMaterial {
    return {
      workspaceId, sourceId: material.source.id, revisionId: material.revisionId, startChar: material.startChar, endChar: material.endChar,
      records: material.records.map(r => ({ id: r.id, versionNo: r.versionNo })),
    };
  }

  /**
   * Loads a preview for viewing or executing: it must exist, be unused and unexpired, match the current
   * provider configuration (the same tier, model and price table), pass disclosure again (the source or a record may
   * have been marked never-send since), and rebuild to exactly the previewed bytes (sha256).
   */
  private async loadPreview(ctx: RequestContext, previewId: string, purpose: 'view' | 'execute') {
    const preview = (await this.db.orm.select().from(aiPreview)
      .where(and(eq(aiPreview.id, previewId), eq(aiPreview.workspaceId, ctx.workspace.id))))[0];
    if (!preview) throw notFound('Preview');
    if (preview.executedAt) throw conflict('preview_used', 'This preview was already executed; create a new preview');
    if (preview.expiresAt.getTime() <= this.now().getTime()) throw conflict('preview_expired', 'This preview has expired; create a new preview');
    const provider = preview.provider as AiProviderName;
    const tier = preview.tier as AiTier | null;
    const reg = tier ? this.tierOf(provider, tier) : undefined;
    if (!reg || reg.model !== preview.model) {
      throw conflict('preview_stale', 'The provider, tier or model configuration changed since the preview; create a new preview');
    }
    // ADR-0018 §4: a preview priced with another price table is refused, as a changed model is.
    if (preview.priceVersion !== PRICE_VERSION) {
      throw conflict('preview_stale',
        `The AI prices changed since the preview (it was priced as of ${preview.priceVersion ?? 'an earlier price table'}, the prices are now as of ${PRICE_VERSION}); create a new preview`,
        { priceVersion: preview.priceVersion, currentPriceVersion: PRICE_VERSION });
    }
    let material: DisclosedMaterial;
    try {
      material = await discloseForAi(this.db.orm, {
        workspaceId: ctx.workspace.id, sourceId: preview.sourceId, revisionId: preview.revisionId, startChar: preview.startChar,
        endChar: preview.endChar, recordIds: preview.recordIds,
      }, this.settings.ai.maxInputChars);
    } catch (error) {
      if (error instanceof AppError && error.code === 'ai_not_allowed') {
        await audit(this.db.orm, ctx, purpose === 'execute' ? 'ai.execute_refused' : 'ai.preview_refused', 'source', preview.sourceId, {
          previewId, reason: 'ai_not_allowed', ...(error.details as Record<string, unknown>),
          ...(preview.consentId ? { consentId: preview.consentId, consentMode: preview.consentMode } : {}),
        });
      }
      throw error;
    }
    // Previews made before the instructions had a version used version 1 (prompt.ts).
    const promptText = buildPrompt(material.documentText, material.records, preview.instructionsVersion ?? 1);
    if (sha256Hex(promptText) !== preview.promptSha256) {
      throw conflict('preview_stale', 'The previewed material changed since the preview (a context record was edited); create a new preview');
    }
    return { preview, provider, reg, task: (preview.task ?? 'find_decisions') as AiTask, material, promptText };
  }

  /** The stored preview again, with its exact text rebuilt and verified. Sends nothing. */
  async getPreview(ctx: RequestContext, previewId: string): Promise<AiPreview> {
    const { preview, provider, reg, task, promptText } = await this.loadPreview(ctx, previewId, 'view');
    const stored = await findResult(this.db.orm, ctx.workspace.id, this.previewKey(preview, task), this.now());
    const cap = await this.remaining(ctx, provider);
    const defaultTier = TASK_DEFAULT_TIER[task];
    return {
      previewId, provider, model: preview.model, task, tier: reg.tier, defaultTier, priceVersion: PRICE_VERSION,
      comparedToDefault: this.defaultTierEstimate(provider, reg.tier, defaultTier, preview.inputTokensEstimate, preview.maxOutputTokens),
      promptText, promptSha256: preview.promptSha256, sourceId: preview.sourceId,
      revisionId: preview.revisionId, startChar: preview.startChar, endChar: preview.endChar, recordIds: preview.recordIds,
      inputTokensEstimate: preview.inputTokensEstimate, maxOutputTokens: preview.maxOutputTokens,
      estimatedCostUsd: microToUsd(preview.estimatedCostMicroUsd), remainingCapUsd: cap.monthly.remainingUsd, monthlyCapUsd: cap.monthly.capUsd,
      dailyCapUsd: cap.daily.capUsd, remainingDailyCapUsd: cap.daily.remainingUsd, expiresAt: preview.expiresAt,
      reuse: stored ? reuseOffer(stored) : null,
    };
  }

  /**
   * ADR-0019 §5: preview and execute in one request under the caller's own consent. The consent is checked first (an id
   * that is not the caller's, from their current membership and in force, is 409 consent_required), then disclosure, then
   * the scope; the preview is stored with the consent and executed through the same path as execute.
   */
  async run(ctx: RequestContext, request: AiRunRequest, options: { previewId?: string } = {}): Promise<AiExecution> {
    const { consentId, ...previewRequest } = request;
    let consent: ConsentRow;
    try {
      consent = await consentInForce(this.db.orm, ctx, consentId, this.now());
    } catch (error) {
      await this.auditRunRefused(this.db.orm, ctx, request.sourceId, error);
      throw error;
    }
    const { reuse, ...previewOnly } = previewRequest;
    const preview = await this.createPreview(ctx, previewOnly, { consent, previewId: options.previewId });
    // ADR-0018 §6: under a consent a stored result is used unless the request says to run it again (`reuse: false`):
    // the consent is to send and to spend, and using a stored result does neither.
    return this.send(ctx, preview.previewId, reuse === false ? 'never' : 'preferred');
  }

  /**
   * Ask every time (ADR-0019 §1): the person saw the preview and chose. `reuse: true` uses the stored result the preview
   * named (409 reuse_unavailable when it is gone; nothing is sent then); left out or false sends the previewed text, at
   * the previewed price, and the answer replaces the stored result ("Run again").
   */
  async execute(ctx: RequestContext, previewId: string, options: { reuse?: boolean } = {}): Promise<AiExecution> {
    return this.send(ctx, previewId, options.reuse === true ? 'required' : 'never');
  }

  /**
   * The execute path of both modes. `required`: the stored result or 409 reuse_unavailable; `preferred`: the stored
   * result when there is one, otherwise the provider; `never`: the provider.
   */
  private async send(ctx: RequestContext, previewId: string, reuse: 'required' | 'preferred' | 'never'): Promise<AiExecution> {
    const loaded = await this.loadPreview(ctx, previewId, 'execute');
    const { preview, provider, reg, task, material, promptText } = loaded;
    const consentMode = preview.consentMode as AiConsentModeName;
    const consentFields = { consentId: preview.consentId, consentMode };
    const key = this.previewKey(preview, task);
    if (reuse !== 'never') {
      try {
        return await this.useStored(ctx, loaded, key);
      } catch (error) {
        // `preferred`: the entry went (expired, replaced, forgotten) between the lookup and the claim; send instead.
        if (!(reuse === 'preferred' && error instanceof AppError && error.code === 'reuse_unavailable')) throw error;
      }
    }

    const usageId = newId();
    const now = this.now();
    const month = currentMonth(now);
    let consent: ConsentReservation | null = null;
    await this.db.orm.transaction(async tx => {
      await lockProvider(tx, provider);
      // ADR-0019 §4: the consent is read again under the provider's lock, which a withdrawal takes too, so a withdrawal
      // committed before this point stops the request; one committed after it lets this call finish and be counted.
      if (preview.consentId) {
        const row = await consentInForce(tx, ctx, preview.consentId, now);
        consent = { id: row.id, mode: row.mode as ConsentMode, ceilingMicro: row.ceilingMicroUsd };
      }
      const claimed = await tx.update(aiPreview).set({ executedAt: now })
        .where(and(eq(aiPreview.id, previewId), isNull(aiPreview.executedAt))).returning({ id: aiPreview.id });
      if (!claimed.length) throw conflict('preview_used', 'This preview was already executed; create a new preview');
      // Read under the provider lock, which a cap change takes too: the caps in force at this moment apply.
      const caps = (await capsInForce(tx, this.settings, ctx.workspace.id))[provider];
      await reserve(tx, {
        id: usageId, workspaceId: ctx.workspace.id, actorId: ctx.actor.id, provider, model: reg.model, now, previewId,
        promptSha256: preview.promptSha256, estimateMicro: preview.estimatedCostMicroUsd, caps, priceVersion: PRICE_VERSION, task, tier: reg.tier,
        consent,
      });
    }, { isolationLevel: 'read committed' }).catch(async error => {
      if (error instanceof AppError && error.code === 'cap_reached') {
        await audit(this.db.orm, ctx, 'ai.cap_reached', 'source', preview.sourceId, {
          previewId, provider, month, ...(preview.consentId ? consentFields : {}), ...(error.details as Record<string, unknown>),
        });
      }
      await this.auditRunRefused(this.db.orm, ctx, preview.sourceId, error, { previewId, consentMode });
      throw error;
    });

    let result: ProviderCallResult;
    try {
      const client = reg.create();
      result = await client.extract(promptText, { maxOutputTokens: preview.maxOutputTokens, timeoutMs: this.settings.ai.timeoutMs });
    } catch {
      result = { outcome: 'network_error', candidates: [], errors: ['The provider call failed unexpectedly; no candidates were created.'], usage: null, httpStatus: null, notBilled: false, stoppedEarly: false };
    }

    const anchored = anchorCandidates(material.documentText, material.startChar, result.candidates);
    const errors = [...result.errors, ...anchored.errors];
    // Settle: reported usage when there is some, each part of the input at its own price (ADR-0018 §4); nothing when the
    // provider rejected the request with its error envelope; otherwise (transport failure, timeout, no envelope) the
    // reservation stays spent.
    const split = result.usage ? splitUsage(result.usage) : null;
    const actualMicro = result.usage
      ? settleMicroUsd(reg.price, result.usage)
      : result.notBilled ? 0 : preview.estimatedCostMicroUsd;
    const tokens = {
      inputTokens: result.usage?.inputTokens ?? null,
      outputTokens: result.usage?.outputTokens ?? null,
      cacheReadTokens: split?.cacheReadTokens ?? null,
      cacheWriteTokens: split?.cacheWriteTokens ?? null,
    };
    let storedResultId: string | null = null;
    await this.db.orm.transaction(async tx => {
      await settle(tx, usageId, { actualMicro, ...tokens, outcome: result.outcome });
      // ADR-0018 §6: only a complete answer is kept for reuse, as the provider returned it, replacing the entry for its key.
      // In a savepoint: a failure to store loses the entry, never the settlement.
      if (result.outcome === 'ok' && !result.stoppedEarly) {
        storedResultId = await tx.transaction(sp => storeResult(sp, {
          key, task, provider, model: reg.model, tier: reg.tier, instructionsVersion: preview.instructionsVersion ?? 1,
          maxOutputTokens: preview.maxOutputTokens, promptSha256: preview.promptSha256, priceVersion: PRICE_VERSION, costMicro: actualMicro,
          costBasis: result.usage ? 'reported' : 'estimate', previewId, actorId: ctx.actor.id,
          answer: { candidates: result.candidates, errors: result.errors },
          material: GatedAiExecution.materialOf(ctx.workspace.id, material), now: this.now(),
        })).catch(() => null);
      }
      await audit(tx, ctx, 'ai.executed', 'source', preview.sourceId, {
        previewId, ...consentFields, provider, model: reg.model, task, tier: reg.tier, priceVersion: PRICE_VERSION, revisionId: preview.revisionId,
        startChar: preview.startChar, endChar: preview.endChar,
        recordIds: preview.recordIds, promptSha256: preview.promptSha256, outcome: result.outcome, httpStatus: result.httpStatus,
        candidateCount: anchored.candidates.length, errors, ...tokens,
        // False when the provider did not say what it wrote to its cache: everything not read was settled as written.
        cacheWritesReported: result.usage ? result.usage.cacheWriteTokens !== null : null,
        costUsd: microToUsd(actualMicro), usageReported: result.usage !== null, storedResultId,
      });
    });
    const cost = await this.replyCost(ctx, provider, preview.sourceId, actualMicro,
      result.usage ? 'reported' : result.notBilled ? 'not_billed' : 'estimate', PRICE_VERSION, tokens.cacheReadTokens, consent);
    return {
      previewId, provider, model: reg.model, task, tier: reg.tier, sourceId: preview.sourceId, revisionId: preview.revisionId,
      recordIds: preview.recordIds, promptSha256: preview.promptSha256, promptChars: promptText.length, ...consentFields,
      outcome: result.outcome, candidates: anchored.candidates, errors,
      usage: {
        ...tokens, reservedUsd: microToUsd(preview.estimatedCostMicroUsd), costUsd: microToUsd(actualMicro), reconciled: result.usage !== null,
      },
      cost,
      reuse: null,
      storedResultId,
    };
  }

  /**
   * ADR-0018 §6: answers with the stored result instead of the provider. Disclosure has passed again and the rebuilt text
   * has been proven (loadPreview). In one transaction: the consent read again (a withdrawal stops a reuse too), and the
   * sender's AI allowance (ADR-0022: so does taking it away), the entry locked (409 reuse_unavailable when it is gone, and
   * the preview is left unused), the material read again under share locks
   * (a never-send change waits for this transaction, then deletes the entry), the preview claimed, this request's inputs
   * linked to the entry (so the strictest setting of every source and record it served wins), and `ai.result_reused`
   * audited. Nothing is reserved, sent, settled or counted against a cap or a ceiling.
   */
  private async useStored(
    ctx: RequestContext, loaded: Awaited<ReturnType<GatedAiExecution['loadPreview']>>, key: string,
  ): Promise<AiExecution> {
    const { preview, provider, reg, task, material, promptText } = loaded;
    const previewId = preview.id;
    const consentMode = preview.consentMode as AiConsentModeName;
    const consentFields = { consentId: preview.consentId, consentMode };
    const resultMaterial = GatedAiExecution.materialOf(ctx.workspace.id, material);
    const now = this.now();
    const used = await this.db.orm.transaction(async tx => {
      if (preview.consentId) await consentInForce(tx, ctx, preview.consentId, now);
      // ADR-0022: the sender's role and AI allowance read again, as a send reads them under its provider's lock (caps.ts).
      await sendAllowance(tx, { workspaceId: ctx.workspace.id, actorId: ctx.actor.id, provider, tier: reg.tier });
      const row = await findResult(tx, ctx.workspace.id, key, now, true);
      if (!row) throw reuseUnavailable({ previewId });
      if (!(await materialStillAllowed(tx, resultMaterial))) {
        throw aiNotAllowed('The source or a selected record is now marked never send to AI; nothing from it is used', {
          sourceId: preview.sourceId, recordIds: preview.recordIds,
        });
      }
      const claimed = await tx.update(aiPreview).set({ executedAt: now })
        .where(and(eq(aiPreview.id, previewId), isNull(aiPreview.executedAt))).returning({ id: aiPreview.id });
      if (!claimed.length) throw conflict('preview_used', 'This preview was already executed; create a new preview');
      await linkInputs(tx, row.id, resultMaterial);
      await tx.update(aiResult).set({ lastUsedAt: now }).where(eq(aiResult.id, row.id));
      // Anchored again against the current text: the sha256 proved it is the text the answer was made from.
      const anchored = anchorCandidates(material.documentText, material.startChar, row.result.candidates);
      const rejected = await rejectedSuggestions(tx, ctx.workspace.id, provider, reg.model, material.revisionId);
      const candidates = anchored.candidates.filter(c => !rejected.has(suggestionKey(c.kind, c.startChar, c.endChar)));
      const leftOutRejected = anchored.candidates.length - candidates.length;
      await audit(tx, ctx, 'ai.result_reused', 'source', preview.sourceId, {
        previewId, ...consentFields, resultId: row.id, provider, model: reg.model, task, tier: reg.tier, revisionId: preview.revisionId,
        startChar: preview.startChar, endChar: preview.endChar, recordIds: preview.recordIds, promptSha256: preview.promptSha256,
        madeAt: row.createdAt.toISOString(), madeWithPreviewId: row.previewId, costThenUsd: microToUsd(row.costMicroUsd),
        priceVersion: row.priceVersion, candidateCount: candidates.length, leftOutRejected, costUsd: 0,
      });
      return {
        offer: reuseOffer({ ...row, lastUsedAt: now }), candidates, leftOutRejected, errors: [...row.result.errors, ...anchored.errors],
      };
    }, { isolationLevel: 'read committed' }).catch(async error => {
      if (error instanceof AppError && error.code === 'ai_not_allowed') {
        await audit(this.db.orm, ctx, 'ai.execute_refused', 'source', preview.sourceId, {
          previewId, reason: 'ai_not_allowed', reuse: true, ...(error.details as Record<string, unknown>),
          ...(preview.consentId ? consentFields : {}),
        });
      }
      await this.auditRunRefused(this.db.orm, ctx, preview.sourceId, error, { previewId, consentMode });
      throw error;
    });
    return {
      previewId, provider, model: reg.model, task, tier: reg.tier, sourceId: preview.sourceId, revisionId: preview.revisionId,
      recordIds: preview.recordIds, promptSha256: preview.promptSha256, promptChars: promptText.length, ...consentFields,
      outcome: 'ok', candidates: used.candidates, errors: used.errors,
      usage: { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reservedUsd: 0, costUsd: 0, reconciled: false },
      cost: null,
      reuse: { ...used.offer, leftOutRejected: used.leftOutRejected },
      storedResultId: used.offer.resultId,
    };
  }
}
