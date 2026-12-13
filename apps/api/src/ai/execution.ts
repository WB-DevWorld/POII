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
//   Ask POII (ADR-0020 §6, §7): previewAsk builds one chat turn's request (ask-request.ts: the person's flag, the
//            message check, retrieval in AI context, the history with what is never send to AI now left out, the trim),
//            then, under a consent, the scope with the chat as its subject; the preview stores the request's hash, never
//            its text, with the turn, the first turn sent and what was left out, and one `chat_material` row per new
//            item. sendAsk is the job's part: the preview checks, the request rebuilt from what is stored (disclosure
//            again on everything it holds, history included) and proven by its hash, then under the provider's lock the
//            consent again, the claim, the caps and the ceiling (the whole request at the cache-write price plus the whole
//            output limit), then one `answer` call with caching on and POII_AI_ASK_TIMEOUT_MS, and the settlement. The
//            answer goes back unchecked: the chat checks every citation before anything of it is saved.
// Provider clients are created only inside execute, after disclosure and the cap have passed.
// ADR-0018 §6, reused results (result-cache.ts): after disclosure (and, under a consent, the scope) a preview looks up the
//            stored result for exactly the same text, model, output limit and instructions in the workspace and names it
//            (`reuse`). Using it (execute with `reuse: true`; run unless `reuse: false`) passes disclosure again, proves the
//            sha256, reads the material again under share locks, claims the preview and audits `ai.result_reused`: no
//            provider client, no reservation, no `ai_usage` row, no cap or ceiling used. Its candidates are anchored again
//            against the current text, and a suggestion the same model made before that a person rejected is left out.
//            A complete answer from the provider (`ok`, not stopped early) is stored in the settle transaction, replacing
//            the entry for its key ("Run again"); nothing else is ever stored.
// ADR-0021, organising (`organise`): the same two steps, asking every time, for one part of one source's passages (the
// new ones, or all again) with the workspace's vocabulary (organise.ts). Disclosure at both steps also withholds every
// label, project and folder name attached to never-send material (disclosure.ts withheldNames); the preview stores ids,
// offsets and counts (`task_input`), from which execute rebuilds the text and proves it by its sha256. The provider is
// asked for the organising answer format (`extract` with ORGANISE_FORMAT; finding decisions' is CANDIDATES_FORMAT, and
// Ask POII's own `answer` call is unchanged); the answer is checked against the request and returned as items for the
// labels module to store as `suggested` rows. `POST /v1/ai/run` refuses it (`400 not_for_task`): under a consent,
// organising is always a run (ADR-0021 §9): `runOrganise` makes one part of one source of an `ai.organise_run` job, in
// the order of `run`, with the run's job in the scope check (a run approval covers only its own job's requests), the
// preview id derived from the job, the source and the part (a job taken over after a crash finds that preview claimed,
// 409 preview_used, and never sends it twice), and the passages' coverage read as it was when the run started.
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AppError, badRequest, conflict, notFound } from '../common/errors.js';
import { audit } from '../common/audit.js';
import type { RequestContext } from '../common/request-context.js';
import { newId, sha256Hex } from '../common/util.js';
import type { Settings } from '../config.js';
import type { Db } from '../db/client.js';
import {
  actor, aiPreview, aiResult, aiUsage, chat, chatMaterial, chatRead, chatRound, chatRoundReply, chatTurn, source, type ChatReadRow, type ChatRow,
  type ChatTurnRow,
} from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import type { SourceRow } from '../db/types.js';
import type {
  AiAskPreview, AiAskRequest, AiAskSent, AiAskSentItem, AiConsentModeName, AiDefaultTierEstimate, AiExecution, AiExecutionPort, AiOutcome, AiPreview,
  AiPreviewRequest, AiProviderClient, AiProviderName, AiProviderReply, AiProviderStatus, AiReplyCost, AiRunRequest, AiSpanTask, AiStatusInfo, AiSubject,
  AiTask, AiTier, AiToolCall, AiUsageInfo, AiWorkDecision, AiWorkEnd, AiWorkFrom, AiWorkLimits, AiWorkPreview, AiWorkRequest, AiWorkRoundCheck,
  AiWorkRoundChoice, AiWorkSent, OrganiseAnswer, OrganisePreviewInfo, OrganiseRunPartRequest, ProviderAnswerResult, ProviderCallResult,
  ProviderWorkResult,
} from '../ports/ai-execution.js';
import { aiTasks, TASK_DEFAULT_TIER, WORK_DEFAULT_TIER, WORK_TASK } from '../ports/ai-execution.js';
import { can } from '../authorization/authorization.js';
import { withMembership } from '../common/membership.js';
import { sendAllowance } from './allowance.js';
import { ASK_ANSWER_JSON_SCHEMA } from './ask-answer.js';
import { askRequestSha256, AskRebuildError, prepareAsk, rebuildAsk, requestChars, requestText, type PreparedAsk } from './ask-request.js';
import { anchorCandidates, CANDIDATES_FORMAT } from './candidates.js';
import {
  capsInForce, currentMonth, dayTotals, dayWindow, ledgerUsage, lockProvider, monthResetsAt, monthTotals, reserve, settle, subjectTotals,
  usagePeriod,
} from './caps.js';
import {
  checkScope, consentCost, consentInForce, consentTotals, type ConsentMode, type ConsentReservation, type ConsentRow,
} from './consent.js';
import { aiNotAllowed, assertOrganiseAllowed, discloseForAi, type DisclosedMaterial } from './disclosure.js';
import {
  ORGANISE_FORMAT, organiseAnswer, organiseInfo, organiseTaskInput, OrganiseUnavailable, planOrganise, rebuildOrganise, type OrganiseRebuilt,
  type OrganiseTaskInput,
} from './organise.js';
import {
  estimateInputTokens, microToUsd, PRICE_VERSION, reservationMicroUsd, settleMicroUsd, splitUsage, type ModelPrice,
} from './pricing.js';
import { buildPrompt, INSTRUCTIONS_VERSION, ORGANISE_INSTRUCTIONS_VERSION } from './prompt.js';
import {
  findResult, linkInputs, materialStillAllowed, rejectedSuggestions, resultKey, reuseOffer, reuseUnavailable, storeResult, suggestionKey,
  type ResultMaterial, type StoredOrganiseAnswer,
} from './result-cache.js';
import { aiModelSettingName } from './settings.js';
import { workAnswerSchema } from './work-answer-check.js';
import { LAST_READ_NOTE, WORK_INSTRUCTIONS_VERSION } from './work-prompt.js';
import { readViews } from './work-read-list.js';
import {
  countNeverSend, nextReadKeyNo, scopeVersion, serveRound, turnReads, withRevisionTexts, workScope, type ServedRound, type WorkScope,
} from './work-reads.js';
import { withRound } from './work-request.js';
import {
  attemptSpentMicro, lockChat, noteAfter, rebuildWorkFirst, rebuildWorkTurn, replyToolCalls, requestsBefore, type RebuiltWorkTurn,
} from './work-rounds.js';
import { WORK_TOOLS_VERSION } from './work-tools.js';
import {
  attachmentView, buildWorkRequest, planAttachments, readsAllowed, WORK_CANONICAL_VERSION, workEnvelopeSha256, WorkRebuildError, workRequestChars,
  workRequestSha256, workRequestText, workTaskInput, type BuiltWorkRequest, type PlannedAttachment, type WorkEnvelope, type WorkTaskInput,
} from './work-turn.js';

/** ADR-0024 §4: `chat_round.round_no` is at most 20; a turn's attempts number their rounds on from the last. */
const MAX_ROUND_NO = 20;
/** `chat_read.call_id` holds 1 to 200 characters; a provider's id outside that is not a request POII can answer. */
const MAX_CALL_ID_CHARS = 200;

/** Thrown to roll back the dry run of a round's check (ADR-0024 §3): nothing of it is kept. */
class DryRun extends Error {
  constructor(readonly value: unknown) {
    super('dry run');
  }
}

/** A refusal after which the turn cannot go on: the person's choice ends it (`failed` with this code). */
const turnEnds = (error: AppError): AppError => new AppError(error.status, error.code, error.message, { ...(error.details as object | undefined), turnEnds: true });

/** One round's reads decided by the person, and the request that would go next (ADR-0024 §3). */
interface PlannedRound {
  preview: PreviewRow;
  input: WorkTaskInput;
  reg: ProviderRegistration;
  rebuilt: RebuiltWorkTurn;
  roundRequest: AiWorkRequest;
  reply: AiProviderReply;
  calls: AiToolCall[];
  served: ServedRound;
  note: string | null;
  next: AiWorkRequest;
  index: number;
  spent: number;
}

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

/**
 * ADR-0018 §5 and ADR-0020 §7: an Ask POII request may write to the provider's cache, so its reservation prices the whole
 * request at the cache-write price (plus the whole output limit), and its estimate assumes no cache read.
 */
export const ASK_MAY_WRITE_CACHE = true;

/** The consent codes a run can be refused with; each refusal is audited as `ai.run_refused` (ADR-0019 §4). */
const CONSENT_CODES = new Set(['consent_required', 'consent_out_of_scope']);

/**
 * ADR-0021 §11: organising takes a source, a scope and a part, never a span, a revision or context records; finding
 * decisions takes no scope or part. 400 not_for_task otherwise, before anything is read.
 */
function checkTaskFields(task: AiTask, request: AiPreviewRequest): void {
  const given = (fields: Array<[string, boolean]>) => fields.filter(([, on]) => on).map(([name]) => name);
  if (task === 'organise') {
    const fields = given([
      ['revisionId', request.revisionId !== undefined], ['startChar', request.startChar !== undefined], ['endChar', request.endChar !== undefined],
      ['recordIds', (request.recordIds?.length ?? 0) > 0],
    ]);
    if (fields.length) {
      throw badRequest('not_for_task', 'Organising works on the passages of a source’s current revision; it takes no span, revision or context records', { task, fields });
    }
    return;
  }
  const fields = given([['scope', request.scope !== undefined], ['part', request.part !== undefined]]);
  if (fields.length) throw badRequest('not_for_task', 'Only organising takes a scope or a part', { task, fields });
}

/** What one request sends, whatever its task: the stored preview's fields, the text, and what a stored result is made from. */
interface Prepared {
  revisionId: string;
  startChar: number;
  endChar: number;
  recordIds: string[];
  recordVersions: Array<{ id: string; versionNo: number }>;
  instructionsVersion: number;
  promptText: string;
  taskInput: OrganiseTaskInput | null;
  organise: OrganisePreviewInfo | null;
}

/** ADR-0021: an organising request's span in its revision, from its first passage to its last (the preview row's span). */
const organiseSpan = (input: OrganiseTaskInput) => ({
  startChar: Math.min(...input.passages.map(p => p.start)), endChar: Math.max(...input.passages.map(p => p.end)),
});

/**
 * ADR-0019 §5, "retries never send twice": the id a run's preview gets from its Idempotency-Key, for this workspace and
 * person (an RFC 9562 version 8 UUID from a sha256). A retry while the first is still on its way finds that preview
 * claimed and is refused (409 preview_used); once the first has answered, the stored reply is replayed.
 */
export function runPreviewId(workspaceId: string, actorId: string, idempotencyKey: string): string {
  return derivedId(`poii.ai.run:${workspaceId}:${actorId}:${idempotencyKey}`);
}

/** An RFC 9562 version 8 UUID from the sha256 of `seed`: the same seed always gives the same id. */
export function derivedId(seed: string): string {
  const h = sha256Hex(seed).slice(0, 32).split('');
  h[12] = '8';
  h[16] = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  const x = h.join('');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

/** ADR-0021 §9: the preview id of one part of one source of an organising run, the same however often the job runs. */
export function organiseRunPreviewId(jobId: string, sourceId: string, part: number): string {
  return derivedId(`poii.ai.organise_run:${jobId}:${sourceId}:${part}`);
}

/** What a preview is made under: nothing (`every_request`), or the caller's consent in force. */
interface PreviewUnder {
  consent: ConsentRow | null;
  /** The preview's id, when the caller fixes it (a run with an Idempotency-Key). An unused one of the caller's is replaced. */
  previewId?: string;
  /** ADR-0021 §9: an organising run's request: its job (for the scope check) and the moment the run started (coverage). */
  run?: { jobId: string; coveredBefore: Date };
}

type PreviewRow = typeof aiPreview.$inferSelect;

/** A preview loaded for viewing or executing: its text rebuilt and proven, with what it was made from. */
interface Loaded {
  preview: PreviewRow;
  provider: AiProviderName;
  reg: ProviderRegistration;
  /** Never `ask`: a chat turn's preview is refused before it is loaded (`source_is_chat`). */
  task: AiSpanTask;
  /** Finding decisions: the disclosed span and context records. */
  material: DisclosedMaterial | null;
  /** Organising: what the preview stored and the request rebuilt from it. */
  organise: { input: OrganiseTaskInput; rebuilt: OrganiseRebuilt } | null;
  promptText: string;
  resultMaterial: ResultMaterial;
}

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
    ctx: RequestContext, provider: AiProviderName, subject: AiSubject, callMicro: number, basis: AiReplyCost['basis'],
    priceVersion: string, cacheReadTokens: number | null, consent: ConsentReservation | null,
  ): Promise<AiReplyCost | null> {
    try {
      const total = await subjectTotals(this.db.orm, ctx.workspace.id, subject);
      const left = await this.remaining(ctx, provider);
      // ADR-0019 §7: under a consent, what it has spent so far and what is left of its ceiling.
      const consentPart = consent ? consentCost(consent.ceilingMicro, await consentTotals(this.db.orm, consent.id)) : null;
      return {
        callUsd: microToUsd(callMicro),
        basis,
        priceVersion,
        cacheReadTokens,
        total: { ...subject, totalUsd: microToUsd(total.totalMicro), estimatedUsd: microToUsd(total.estimatedMicro), calls: total.calls },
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
    // ADR-0018 §1: the task decides the tier unless a person chose one; the tier's model is never swapped for another.
    const task: AiSpanTask = request.task ?? 'find_decisions';
    checkTaskFields(task, request);
    let material: DisclosedMaterial | null = null;
    let organiseSource: SourceRow | null = null;
    try {
      // Disclosure first: nothing else happens for a never-send source or record.
      if (task === 'organise') organiseSource = await assertOrganiseAllowed(this.db.orm, ctx.workspace.id, request.sourceId);
      else material = await discloseForAi(this.db.orm, { ...request, workspaceId: ctx.workspace.id }, this.settings.ai.maxInputChars);
    } catch (error) {
      if (error instanceof AppError && error.code === 'ai_not_allowed') {
        await audit(this.db.orm, ctx, 'ai.preview_refused', 'source', request.sourceId, {
          reason: 'ai_not_allowed', ...(error.details as Record<string, unknown>), requestedRecordIds: request.recordIds ?? [],
          ...(task === 'organise' ? { task } : {}), ...(consent ? consentFields : {}),
        });
      }
      throw error;
    }
    const sourceId = material ? material.source.id : organiseSource!.id;
    const defaultTier = TASK_DEFAULT_TIER[task];
    const tier = request.tier ?? defaultTier;
    if (consent) {
      // ADR-0019 §5 step 3: the scope, all but the ceiling (checked in the reservation, after the caps).
      const provider = request.provider ?? (consent.provider as AiProviderName);
      try {
        await checkScope(this.db.orm, consent, {
          provider, task, tier, model: this.settings.ai[provider].models[tier], sourceId, recordIds: material?.recordIds ?? [],
          runJobId: under.run?.jobId ?? null,
        });
      } catch (error) {
        await this.auditRunRefused(this.db.orm, ctx, sourceId, error, { consentMode, ...(under.run ? { runJobId: under.run.jobId } : {}) });
        throw error;
      }
    }
    const reg = this.registration(request.provider ?? (consent?.provider as AiProviderName | undefined), tier);
    let prepared: Prepared;
    if (material) {
      prepared = {
        revisionId: material.revisionId, startChar: material.startChar, endChar: material.endChar, recordIds: material.recordIds,
        recordVersions: material.records.map(r => ({ id: r.id, versionNo: r.versionNo })), instructionsVersion: INSTRUCTIONS_VERSION,
        promptText: buildPrompt(material.documentText, material.records, INSTRUCTIONS_VERSION), taskInput: null, organise: null,
      };
    } else {
      // ADR-0021 §3, §4: the part's passages and the vocabulary; parts stay under the model's long-prompt threshold.
      const plan = await planOrganise(this.db.orm, {
        workspaceId: ctx.workspace.id, source: organiseSource!, scope: request.scope ?? 'new', part: request.part ?? 1,
        maxInputChars: this.settings.ai.maxInputChars, longPromptTokens: reg.price.longContext?.overInputTokens ?? null,
        estimateTokens: estimateInputTokens, coveredBefore: under.run?.coveredBefore ?? null,
      });
      prepared = {
        revisionId: plan.revisionId, ...organiseSpan(plan.taskInput), recordIds: [], recordVersions: [],
        instructionsVersion: ORGANISE_INSTRUCTIONS_VERSION, promptText: plan.rebuilt.promptText, taskInput: plan.taskInput,
        organise: organiseInfo(plan.taskInput),
      };
    }
    const { instructionsVersion, recordVersions, promptText } = prepared;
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
        sourceId, revisionId: prepared.revisionId, startChar: prepared.startChar, endChar: prepared.endChar,
        recordIds: prepared.recordIds, promptSha256, promptChars: promptText.length, inputTokensEstimate, maxOutputTokens,
        estimatedCostMicroUsd: estimateMicro, expiresAt, priceVersion: PRICE_VERSION, task, tier,
        ...consentFields, instructionsVersion, recordVersions, taskInput: prepared.taskInput,
      });
      await audit(tx, ctx, 'ai.previewed', 'source', sourceId, {
        previewId, provider: reg.provider, model: reg.model, task, tier, priceVersion: PRICE_VERSION,
        revisionId: prepared.revisionId, startChar: prepared.startChar,
        endChar: prepared.endChar, recordIds: prepared.recordIds, promptSha256, promptChars: promptText.length,
        inputTokensEstimate, maxOutputTokens, estimatedCostUsd: microToUsd(estimateMicro),
        ...consentFields, instructionsVersion, recordVersions, storedResultId: stored?.id ?? null,
        // ADR-0021: counts only, never a name or a passage's text; and the organising run that made it.
        ...(prepared.organise ? { organise: prepared.organise } : {}),
        ...(under.run ? { runJobId: under.run.jobId } : {}),
        // Only ever AI-allowed material reaches this point; text is logged only when the owner opted in.
        ...(this.settings.ai.logRequestText ? { promptText } : {}),
      });
    });
    const cap = await this.remaining(ctx, reg.provider);
    return {
      previewId, provider: reg.provider, model: reg.model, task, tier, defaultTier, priceVersion: PRICE_VERSION,
      comparedToDefault: this.defaultTierEstimate(reg.provider, tier, defaultTier, inputTokensEstimate, maxOutputTokens),
      promptText, promptSha256, sourceId,
      revisionId: prepared.revisionId, startChar: prepared.startChar, endChar: prepared.endChar, recordIds: prepared.recordIds,
      inputTokensEstimate, maxOutputTokens, estimatedCostUsd: microToUsd(estimateMicro), remainingCapUsd: cap.monthly.remainingUsd,
      monthlyCapUsd: cap.monthly.capUsd, dailyCapUsd: cap.daily.capUsd, remainingDailyCapUsd: cap.daily.remainingUsd, expiresAt,
      reuse: stored ? reuseOffer(stored) : null,
      organise: prepared.organise,
    };
  }

  /** ADR-0018 §6: the key of the stored result for exactly what this preview sends. */
  private previewKey(preview: PreviewRow, task: AiSpanTask): string {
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
   * have been marked never-send since; for organising, also every name it holds), and rebuild to exactly the previewed
   * bytes (sha256).
   */
  private async loadPreview(ctx: RequestContext, previewId: string, purpose: 'view' | 'execute'): Promise<Loaded> {
    const preview = (await this.db.orm.select().from(aiPreview)
      .where(and(eq(aiPreview.id, previewId), eq(aiPreview.workspaceId, ctx.workspace.id))))[0];
    if (!preview) throw notFound('Preview');
    // ADR-0020 §6: a turn of an Ask POII chat is sent from its chat, by a job, never as a span.
    if (preview.task === 'ask') throw new AppError(409, 'source_is_chat', 'This preview is a turn of an Ask POII chat; it is sent from its chat');
    const { provider, reg } = this.usablePreview(preview);
    const task = (preview.task ?? 'find_decisions') as AiSpanTask;
    const refused = async (error: unknown) => {
      if (error instanceof AppError && error.code === 'ai_not_allowed') {
        await audit(this.db.orm, ctx, purpose === 'execute' ? 'ai.execute_refused' : 'ai.preview_refused', 'source', preview.sourceId, {
          previewId, reason: 'ai_not_allowed', ...(error.details as Record<string, unknown>),
          ...(preview.consentId ? { consentId: preview.consentId, consentMode: preview.consentMode } : {}),
        });
      }
      return error;
    };
    if (task === 'organise') return this.loadOrganise(ctx, preview, provider, reg, refused);
    let material: DisclosedMaterial;
    try {
      material = await discloseForAi(this.db.orm, {
        workspaceId: ctx.workspace.id, sourceId: preview.sourceId, revisionId: preview.revisionId, startChar: preview.startChar,
        endChar: preview.endChar, recordIds: preview.recordIds,
      }, this.settings.ai.maxInputChars);
    } catch (error) {
      throw await refused(error);
    }
    // Previews made before the instructions had a version used version 1 (prompt.ts).
    const promptText = buildPrompt(material.documentText, material.records, preview.instructionsVersion ?? 1);
    if (sha256Hex(promptText) !== preview.promptSha256) {
      throw conflict('preview_stale', 'The previewed material changed since the preview (a context record was edited); create a new preview');
    }
    return {
      preview, provider, reg, task, material, organise: null, promptText, resultMaterial: GatedAiExecution.materialOf(ctx.workspace.id, material),
    };
  }

  /**
   * ADR-0021: an organising preview again. Disclosure at the second step: the source may still go to AI and no name the
   * request holds is withheld now (409 ai_not_allowed). Then the text is rebuilt from `task_input`, the immutable revision
   * and the names as they are now; a name renamed, a passage re-indexed or anything gone is `preview_stale`.
   */
  private async loadOrganise(
    ctx: RequestContext, preview: PreviewRow, provider: AiProviderName, reg: ProviderRegistration, refused: (error: unknown) => Promise<unknown>,
  ): Promise<Loaded> {
    const input = organiseTaskInput(preview.taskInput);
    if (!input) throw conflict('preview_stale', 'This organising preview cannot be read any more; create a new preview');
    try {
      await assertOrganiseAllowed(this.db.orm, ctx.workspace.id, preview.sourceId, input);
    } catch (error) {
      throw await refused(error);
    }
    let rebuilt: OrganiseRebuilt;
    try {
      rebuilt = await rebuildOrganise(this.db.orm, ctx.workspace.id, preview.sourceId, preview.revisionId, input, preview.instructionsVersion ?? 1);
    } catch (error) {
      if (!(error instanceof OrganiseUnavailable)) throw error;
      throw conflict('preview_stale', 'A passage, label, project or folder of this preview is gone; create a new preview');
    }
    if (sha256Hex(rebuilt.promptText) !== preview.promptSha256) {
      throw conflict('preview_stale', 'A name, the title or a path in this preview changed since; create a new preview');
    }
    return {
      preview, provider, reg, task: 'organise', material: null, organise: { input, rebuilt }, promptText: rebuilt.promptText,
      resultMaterial: {
        workspaceId: ctx.workspace.id, sourceId: preview.sourceId, revisionId: preview.revisionId, startChar: preview.startChar,
        endChar: preview.endChar, records: [], passageIds: rebuilt.passages.map(p => p.id),
      },
    };
  }

  /**
   * A stored preview that can still be sent: unused, unexpired, and made with the provider configuration in force (the
   * same tier, model and price table).
   */
  private usablePreview(preview: PreviewRow): { provider: AiProviderName; reg: ProviderRegistration } {
    if (preview.executedAt) throw conflict('preview_used', 'This preview was already executed; create a new preview');
    if (preview.expiresAt.getTime() <= this.now().getTime()) throw conflict('preview_expired', 'This preview has expired; create a new preview');
    return this.configOf(preview);
  }

  /** The provider configuration a preview was made with, still in force: the same tier, model and price table. */
  private configOf(preview: PreviewRow): { provider: AiProviderName; reg: ProviderRegistration } {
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
    return { provider, reg };
  }

  /** The stored preview again, with its exact text rebuilt and verified. Sends nothing. */
  async getPreview(ctx: RequestContext, previewId: string): Promise<AiPreview> {
    const { preview, provider, reg, task, promptText, organise } = await this.loadPreview(ctx, previewId, 'view');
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
      organise: organise ? organiseInfo(organise.input) : null,
    };
  }

  /**
   * ADR-0019 §5: preview and execute in one request under the caller's own consent. The consent is checked first (an id
   * that is not the caller's, from their current membership and in force, is 409 consent_required), then disclosure, then
   * the scope; the preview is stored with the consent and executed through the same path as execute.
   */
  async run(ctx: RequestContext, request: AiRunRequest, options: { previewId?: string } = {}): Promise<AiExecution> {
    // ADR-0021 §9: under a consent, organising is always a run over a list of sources (its own job), never this path.
    if (request.task === 'organise') {
      throw badRequest('not_for_task', 'Organising is not sent through POST /v1/ai/run; ask every time (preview, then execute) for one source', { task: request.task });
    }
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
   * ADR-0021 §9: one part of one source of an organising run, under the run's consent, in the order of `run`: the
   * consent in force (409 consent_required), disclosure, the scope with the run's job (a run approval covers only its own
   * job's requests, for sources on its list), the preview with the id derived from the job, the source and the part (a
   * part already claimed is 409 preview_used: never sent twice), its passages as covered when the run started; then the
   * execute path, which uses a stored result for exactly this text when there is one.
   */
  async runOrganise(ctx: RequestContext, request: OrganiseRunPartRequest): Promise<AiExecution> {
    let consent: ConsentRow;
    try {
      consent = await consentInForce(this.db.orm, ctx, request.consentId, this.now());
    } catch (error) {
      await this.auditRunRefused(this.db.orm, ctx, request.sourceId, error, { runJobId: request.jobId });
      throw error;
    }
    const preview = await this.createPreview(ctx, {
      sourceId: request.sourceId, task: 'organise', provider: request.provider, tier: request.tier, scope: request.scope, part: request.part,
    }, { consent, previewId: request.previewId, run: { jobId: request.jobId, coveredBefore: request.coveredBefore } });
    return this.send(ctx, preview.previewId, 'preferred');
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
    const { preview, provider, reg, task, material, organise: organising, promptText } = loaded;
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
      result = await client.extract(promptText, {
        maxOutputTokens: preview.maxOutputTokens, timeoutMs: this.settings.ai.timeoutMs, format: organising ? ORGANISE_FORMAT : CANDIDATES_FORMAT,
      });
    } catch {
      result = { outcome: 'network_error', candidates: [], errors: ['The provider call failed unexpectedly; no candidates were created.'], usage: null, httpStatus: null, notBilled: false, stoppedEarly: false };
    }

    const complete = result.outcome === 'ok' && !result.stoppedEarly;
    const anchored = material ? anchorCandidates(material.documentText, material.startChar, result.candidates) : { candidates: [], errors: [] };
    // ADR-0021 §6: checked against the request; a malformed, truncated, refused or failed answer covers nothing (§3).
    const organise: OrganiseAnswer | null = organising
      ? organiseAnswer(organising.input, organising.rebuilt, result.outcome === 'ok' ? result.suggestions ?? [] : [], complete)
      : null;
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
      if (complete) {
        const answer = organising
          ? { candidates: [], errors: result.errors, suggestions: result.suggestions ?? [] } satisfies StoredOrganiseAnswer
          : { candidates: result.candidates, errors: result.errors };
        storedResultId = await tx.transaction(sp => storeResult(sp, {
          key, task, provider, model: reg.model, tier: reg.tier, instructionsVersion: preview.instructionsVersion ?? 1,
          maxOutputTokens: preview.maxOutputTokens, promptSha256: preview.promptSha256, priceVersion: PRICE_VERSION, costMicro: actualMicro,
          costBasis: result.usage ? 'reported' : 'estimate', previewId, actorId: ctx.actor.id, answer,
          material: loaded.resultMaterial, now: this.now(),
        })).catch(() => null);
      }
      await audit(tx, ctx, 'ai.executed', 'source', preview.sourceId, {
        previewId, ...consentFields, provider, model: reg.model, task, tier: reg.tier, priceVersion: PRICE_VERSION, revisionId: preview.revisionId,
        startChar: preview.startChar, endChar: preview.endChar,
        recordIds: preview.recordIds, promptSha256: preview.promptSha256, outcome: result.outcome, httpStatus: result.httpStatus,
        candidateCount: anchored.candidates.length, errors, ...tokens,
        // ADR-0021: counts only; the suggestions themselves are audited when stored.
        ...(organise ? { organise: organiseAudit(organise, result.suggestions?.length ?? 0) } : {}),
        // False when the provider did not say what it wrote to its cache: everything not read was settled as written.
        cacheWritesReported: result.usage ? result.usage.cacheWriteTokens !== null : null,
        costUsd: microToUsd(actualMicro), usageReported: result.usage !== null, storedResultId,
      });
    });
    const cost = await this.replyCost(ctx, provider, { kind: 'source', id: preview.sourceId }, actualMicro,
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
      organise,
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
  private async useStored(ctx: RequestContext, loaded: Loaded, key: string): Promise<AiExecution> {
    const { preview, provider, reg, task, material, organise: organising, promptText, resultMaterial } = loaded;
    const previewId = preview.id;
    const consentMode = preview.consentMode as AiConsentModeName;
    const consentFields = { consentId: preview.consentId, consentMode };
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
      const anchored = material ? anchorCandidates(material.documentText, material.startChar, row.result.candidates) : { candidates: [], errors: [] };
      const rejected = material ? await rejectedSuggestions(tx, ctx.workspace.id, provider, reg.model, material.revisionId) : new Set<string>();
      const candidates = anchored.candidates.filter(c => !rejected.has(suggestionKey(c.kind, c.startChar, c.endChar)));
      const leftOutRejected = anchored.candidates.length - candidates.length;
      // ADR-0021 §8: its suggestions pass the request's checks again, and the labels module's (a rejection since holds).
      const organise = organising
        ? organiseAnswer(organising.input, organising.rebuilt, (row.result as StoredOrganiseAnswer).suggestions ?? [], true)
        : null;
      await audit(tx, ctx, 'ai.result_reused', 'source', preview.sourceId, {
        previewId, ...consentFields, resultId: row.id, provider, model: reg.model, task, tier: reg.tier, revisionId: preview.revisionId,
        startChar: preview.startChar, endChar: preview.endChar, recordIds: preview.recordIds, promptSha256: preview.promptSha256,
        madeAt: row.createdAt.toISOString(), madeWithPreviewId: row.previewId, costThenUsd: microToUsd(row.costMicroUsd),
        priceVersion: row.priceVersion, candidateCount: candidates.length, leftOutRejected, costUsd: 0,
        ...(organise ? { organise: organiseAudit(organise, (row.result as StoredOrganiseAnswer).suggestions?.length ?? 0) } : {}),
      });
      return {
        offer: reuseOffer({ ...row, lastUsedAt: now }), candidates, leftOutRejected, errors: [...row.result.errors, ...anchored.errors], organise,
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
      organise: used.organise,
    };
  }

  // ----- Ask POII (ADR-0020 §6, §7) ------------------------------------------------------------------------------

  /** The chat, read only through its source of kind `chat` in this workspace (chat-views.ts chatWithSource). */
  private async askChat(ctx: RequestContext, chatId: string) {
    const row = (await this.db.orm.select({ chat, origin: source.origin }).from(chat)
      .innerJoin(source, and(eq(source.id, chat.sourceId), eq(source.kind, 'chat'), eq(source.workspaceId, chat.workspaceId)))
      .where(and(eq(chat.sourceId, chatId), eq(chat.workspaceId, ctx.workspace.id))))[0];
    if (!row) throw notFound('Chat');
    return row;
  }

  /**
   * ADR-0020 §6 and §7 with ADR-0019 §5 steps 1 to 4: the consent in force (when one is named), then the request with
   * disclosure of everything it holds (ask-request.ts prepareAsk: the person's flag, the message check, retrieval in AI
   * context, the history less what is never send to AI now, the trim), then the scope with the chat as its subject, then
   * the stored preview: the hash of the whole request (never its text), the turn, the first turn sent, what was left out,
   * one `chat_material` row per new item, and the turn's counts. The provider and tier are the chat's. Sends nothing.
   */
  async previewAsk(ctx: RequestContext, request: AiAskRequest): Promise<AiAskPreview> {
    const now = this.now();
    let consent: ConsentRow | null = null;
    if (request.consentId) {
      try {
        consent = await consentInForce(this.db.orm, ctx, request.consentId, now);
      } catch (error) {
        await this.auditRunRefused(this.db.orm, ctx, request.chatId, error, { task: 'ask', turnNo: request.turnNo });
        throw error;
      }
    }
    const consentMode: AiConsentModeName = consent ? (consent.mode as ConsentMode) : 'every_request';
    const consentFields = { consentId: consent?.id ?? null, consentMode };
    const { chat: chatRow, origin } = await this.askChat(ctx, request.chatId);
    const turn = (await this.db.orm.select().from(chatTurn)
      .where(and(eq(chatTurn.chatId, chatRow.sourceId), eq(chatTurn.turnNo, request.turnNo))))[0];
    if (!turn) throw notFound('Turn');
    let prepared: PreparedAsk;
    try {
      // Disclosure first: nothing else happens for a chat, a message or an item that is never send to AI.
      prepared = await prepareAsk(this.db.orm, {
        workspaceId: ctx.workspace.id, chat: chatRow, chatOrigin: origin ?? {}, turn, maxInputChars: this.settings.ai.maxInputChars,
      });
    } catch (error) {
      if (error instanceof AppError && error.code === 'ai_not_allowed') {
        await audit(this.db.orm, ctx, 'ai.preview_refused', 'source', chatRow.sourceId, {
          reason: 'ai_not_allowed', task: 'ask', turnNo: turn.turnNo, ...(error.details as Record<string, unknown>),
          ...(consent ? consentFields : {}),
        });
      }
      throw error;
    }
    const task = 'ask' as const;
    const defaultTier = TASK_DEFAULT_TIER[task];
    const tier = (chatRow.tier as AiTier | null) ?? defaultTier;
    const provider = (chatRow.provider as AiProviderName | null) ?? (consent?.provider as AiProviderName | undefined) ?? undefined;
    if (consent) {
      // ADR-0019 §5 step 3 and ADR-0020 §7: the scope, all but the ceiling, with the chat as the subject.
      const scopeProvider = provider ?? (consent.provider as AiProviderName);
      try {
        await checkScope(this.db.orm, consent, {
          provider: scopeProvider, task, tier, model: this.settings.ai[scopeProvider].models[tier], sourceId: chatRow.sourceId,
          recordIds: prepared.sentItems.flatMap(i => (i.record ? [i.record.recordId] : [])),
          chat: {
            scopeKind: chatRow.scopeKind as 'workspace' | 'source', scopeSourceId: chatRow.scopeSourceId,
            passageSourceIds: prepared.sentItems.flatMap(i => (i.passage ? [i.passage.sourceId] : [])),
          },
        });
      } catch (error) {
        await this.auditRunRefused(this.db.orm, ctx, chatRow.sourceId, error, { task, turnNo: turn.turnNo, consentMode });
        throw error;
      }
    }
    const reg = this.registration(provider, tier);
    const instructionsVersion = prepared.instructionsVersion;
    const promptSha256 = askRequestSha256(prepared.request);
    const promptChars = requestChars(prepared.request);
    const inputTokensEstimate = estimateInputTokens(requestText(prepared.request));
    const maxOutputTokens = this.settings.ai.maxOutputTokens;
    const estimateMicro = reservationMicroUsd(reg.price, inputTokensEstimate, maxOutputTokens, ASK_MAY_WRITE_CACHE);
    const previewId = newId();
    const expiresAt = new Date(now.getTime() + this.settings.ai.previewTtlSeconds * 1000);
    const itemKeys = prepared.newItems.map(n => n.key);
    await this.db.orm.transaction(async tx => {
      await tx.insert(aiPreview).values({
        id: previewId, workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, provider: reg.provider, model: reg.model,
        // The chat is the source; its revision and span are the person's message (ADR-0020 §10).
        sourceId: chatRow.sourceId, revisionId: turn.messageRevisionId, startChar: turn.messageStartChar, endChar: turn.messageEndChar,
        recordIds: [], promptSha256, promptChars, inputTokensEstimate, maxOutputTokens, estimatedCostMicroUsd: estimateMicro, expiresAt,
        priceVersion: PRICE_VERSION, task, tier: reg.tier, ...consentFields, instructionsVersion,
        chatTurnId: turn.id, historyFrom: prepared.historyFrom, leftOut: prepared.leftOut,
      });
      if (prepared.newItems.length) {
        await tx.insert(chatMaterial).values(prepared.newItems.map(n => ({
          id: newId(), chatTurnId: turn.id, previewId, itemKey: n.key, itemKind: n.found.kind, label: n.found.label,
          ...(n.found.kind === 'record'
            ? { recordId: n.found.recordId, recordVersionNo: n.found.versionNo }
            : { sourceId: n.found.sourceId, revisionId: n.found.revisionId, startChar: n.found.startChar, endChar: n.found.endChar }),
          textSha256: n.textSha256,
        })));
      }
      // What retrieval found and the request sends, per label, and the never-send matches left out (a count): the turn
      // shows the counts of its newest preview, which is the only one it can send.
      await tx.update(chatTurn).set({
        foundConfirmed: prepared.found.confirmed, foundReplaced: prepared.found.replaced, foundCandidate: prepared.found.candidate,
        foundSource: prepared.found.source, sentConfirmed: prepared.sent.confirmed, sentReplaced: prepared.sent.replaced,
        sentCandidate: prepared.sent.candidate, sentSource: prepared.sent.source, neverSendLeftOut: prepared.neverSendLeftOut,
        searchWords: prepared.words,
      }).where(and(eq(chatTurn.id, turn.id), inArray(chatTurn.state, ['unsent', 'failed'])));
      await audit(tx, ctx, 'ai.previewed', 'source', chatRow.sourceId, {
        previewId, provider: reg.provider, model: reg.model, task, tier: reg.tier, priceVersion: PRICE_VERSION, chatTurnId: turn.id,
        turnNo: turn.turnNo, revisionId: turn.messageRevisionId, historyFrom: prepared.historyFrom, leftOut: prepared.leftOut, itemKeys,
        promptSha256, promptChars, inputTokensEstimate, maxOutputTokens, estimatedCostUsd: microToUsd(estimateMicro),
        ...consentFields, instructionsVersion,
        // Only ever AI-allowed material reaches this point; text is logged only when the owner opted in.
        ...(this.settings.ai.logRequestText ? { system: prepared.request.system, messages: prepared.request.messages } : {}),
      });
    });
    const cap = await this.remaining(ctx, reg.provider);
    return {
      previewId, chatId: chatRow.sourceId, turnNo: turn.turnNo, provider: reg.provider, model: reg.model, task, tier: reg.tier, defaultTier,
      priceVersion: PRICE_VERSION, consentMode, consentId: consent?.id ?? null, request: prepared.request, promptSha256, promptChars,
      historyFrom: prepared.historyFrom, leftOut: prepared.leftOut,
      items: prepared.newItems.map(n => ({
        key: n.key, kind: n.found.kind, label: n.found.label,
        recordId: n.found.kind === 'record' ? n.found.recordId : null, recordVersionNo: n.found.kind === 'record' ? n.found.versionNo : null,
        sourceId: n.found.kind === 'passage' ? n.found.sourceId : null, revisionId: n.found.kind === 'passage' ? n.found.revisionId : null,
        startChar: n.found.kind === 'passage' ? n.found.startChar : null, endChar: n.found.kind === 'passage' ? n.found.endChar : null,
      })),
      hasHistory: prepared.hasHistory, inputTokensEstimate, maxOutputTokens, estimatedCostUsd: microToUsd(estimateMicro),
      remainingCapUsd: cap.monthly.remainingUsd, monthlyCapUsd: cap.monthly.capUsd, dailyCapUsd: cap.daily.capUsd,
      remainingDailyCapUsd: cap.daily.remainingUsd, expiresAt,
    };
  }

  /**
   * ADR-0020 §6, the job's part (ADR-0019 §5 steps 5 and 6). The preview checks (the caller's, unused, unexpired, the same
   * tier, model and price table); the request rebuilt from what is stored, with disclosure again on everything it holds
   * (409 ai_not_allowed, audited `ai.execute_refused`, nothing sent), and proven by its hash (409 preview_stale); then,
   * under the provider's lock, the consent read again, the preview claimed (409 preview_used: never sent twice), the caps
   * and the ceiling; then one `answer` call with caching on and POII_AI_ASK_TIMEOUT_MS; then the settlement and the cost
   * with the chat's running total. Not reused (ADR-0020 §4): every turn is a new call. The answer goes back unchecked.
   */
  async sendAsk(ctx: RequestContext, previewId: string): Promise<AiAskSent> {
    const preview = (await this.db.orm.select().from(aiPreview)
      .where(and(eq(aiPreview.id, previewId), eq(aiPreview.workspaceId, ctx.workspace.id))))[0];
    // Only the person who made it sends a chat's preview; another's id reveals nothing.
    if (!preview || preview.createdByActorId !== ctx.actor.id) throw notFound('Preview');
    if (preview.task !== 'ask' || !preview.chatTurnId) throw conflict('preview_stale', 'This preview is not a turn of an Ask POII chat');
    const { provider, reg } = this.usablePreview(preview);
    const task = 'ask' as const;
    const consentMode = preview.consentMode as AiConsentModeName;
    const consentFields = { consentId: preview.consentId, consentMode };
    let rebuilt: Awaited<ReturnType<typeof rebuildAsk>>;
    try {
      rebuilt = await rebuildAsk(this.db.orm, ctx.workspace.id, preview);
    } catch (error) {
      if (!(error instanceof AskRebuildError)) throw error;
      if (error.reason === 'never_send') {
        // ADR-0020 §8: something the request holds became never send to AI between the preview and the job.
        await audit(this.db.orm, ctx, 'ai.execute_refused', 'source', preview.sourceId, {
          previewId, reason: 'ai_not_allowed', task, chatTurnId: preview.chatTurnId, ...(preview.consentId ? consentFields : {}),
        });
        throw aiNotAllowed(`${error.message}; nothing was sent`, { previewId });
      }
      throw conflict('preview_stale', `The request can no longer be rebuilt as previewed (${error.message}); create a new preview`, { previewId });
    }
    if (askRequestSha256(rebuilt.request) !== preview.promptSha256) {
      throw conflict('preview_stale', 'The request changed since the preview; create a new preview', { previewId });
    }

    const usageId = newId();
    const now = this.now();
    const month = currentMonth(now);
    let consent: ConsentReservation | null = null;
    await this.db.orm.transaction(async tx => {
      await lockProvider(tx, provider);
      // ADR-0019 §4: read again under the provider's lock, which a withdrawal takes too.
      if (preview.consentId) {
        const row = await consentInForce(tx, ctx, preview.consentId, now);
        consent = { id: row.id, mode: row.mode as ConsentMode, ceilingMicro: row.ceilingMicroUsd };
      }
      // Never twice: the claim comes before the call, and a second job for the same preview stops here.
      const claimed = await tx.update(aiPreview).set({ executedAt: now })
        .where(and(eq(aiPreview.id, previewId), isNull(aiPreview.executedAt))).returning({ id: aiPreview.id });
      if (!claimed.length) throw conflict('preview_used', 'This preview was already sent; nothing was sent twice');
      const caps = (await capsInForce(tx, this.settings, ctx.workspace.id))[provider];
      await reserve(tx, {
        id: usageId, workspaceId: ctx.workspace.id, actorId: ctx.actor.id, provider, model: reg.model, now, previewId,
        promptSha256: preview.promptSha256, estimateMicro: preview.estimatedCostMicroUsd, caps, priceVersion: PRICE_VERSION, task, tier: reg.tier,
        consent,
      });
    }, { isolationLevel: 'read committed' }).catch(async error => {
      if (error instanceof AppError && error.code === 'cap_reached') {
        await audit(this.db.orm, ctx, 'ai.cap_reached', 'source', preview.sourceId, {
          previewId, provider, month, task, ...(preview.consentId ? consentFields : {}), ...(error.details as Record<string, unknown>),
        });
      }
      await this.auditRunRefused(this.db.orm, ctx, preview.sourceId, error, { previewId, task, consentMode });
      throw error;
    });

    let result: ProviderAnswerResult;
    try {
      result = await reg.create().answer(rebuilt.request, {
        maxOutputTokens: preview.maxOutputTokens, timeoutMs: this.settings.ai.askTimeoutMs, schema: ASK_ANSWER_JSON_SCHEMA, cache: ASK_MAY_WRITE_CACHE,
      });
    } catch {
      result = {
        outcome: 'network_error', text: null, errors: ['The provider call failed unexpectedly; nothing was answered.'], usage: null, httpStatus: null,
        notBilled: false, stoppedEarly: false,
      };
    }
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
    await this.db.orm.transaction(async tx => {
      await settle(tx, usageId, { actualMicro, ...tokens, outcome: result.outcome });
      await audit(tx, ctx, 'ai.executed', 'source', preview.sourceId, {
        previewId, ...consentFields, provider, model: reg.model, task, tier: reg.tier, priceVersion: PRICE_VERSION,
        chatTurnId: preview.chatTurnId, turnNo: rebuilt.turn.turnNo, revisionId: preview.revisionId, promptSha256: preview.promptSha256,
        outcome: result.outcome, httpStatus: result.httpStatus, stoppedEarly: result.stoppedEarly, errors: result.errors, ...tokens,
        cacheWritesReported: result.usage ? result.usage.cacheWriteTokens !== null : null,
        costUsd: microToUsd(actualMicro), usageReported: result.usage !== null,
      });
    });
    const cost = await this.replyCost(ctx, provider, { kind: 'chat', id: preview.sourceId }, actualMicro,
      result.usage ? 'reported' : result.notBilled ? 'not_billed' : 'estimate', PRICE_VERSION, tokens.cacheReadTokens, consent);
    return {
      previewId, chatId: preview.sourceId, turnNo: rebuilt.turn.turnNo, provider, model: reg.model, tier: reg.tier, ...consentFields,
      promptSha256: preview.promptSha256, outcome: result.outcome, answerText: result.text, errors: result.errors, items: rebuilt.sentItems,
      usage: {
        ...tokens, reservedUsd: microToUsd(preview.estimatedCostMicroUsd), costUsd: microToUsd(actualMicro), reconciled: result.usage !== null,
      },
      cost,
    };
  }

  // ----- "Work with a model" (ADR-0024 §2, §3, §4, §5, §11; §15 PR 4) -----------------------------------------------

  /** ADR-0024 §4: the limits of a turn, from the settings (defaults, owner to confirm). */
  private workLimits(): AiWorkLimits {
    const w = this.settings.ai.work;
    return {
      maxRounds: w.maxRounds, maxRequests: w.maxRequests, maxReadChars: w.maxReadChars, maxInputChars: w.maxInputChars,
      maxOutputTokens: this.settings.ai.maxOutputTokens,
    };
  }

  /** A round's own upper bound (ADR-0018 §4): the whole request at the cache-write price, plus the whole output limit. */
  private roundBound(reg: ProviderRegistration, text: string, maxOutputTokens: number): number {
    return reservationMicroUsd(reg.price, estimateInputTokens(text), maxOutputTokens, ASK_MAY_WRITE_CACHE);
  }

  /**
   * ADR-0024 §3, §4, §6 and §11 with ADR-0019 §5 steps 1 to 4: the consent in force (when one is named); then, holding the
   * chat's row (the turn's attachments get their keys and their rows once), the first request with disclosure of
   * everything it holds (work-turn.ts buildWorkRequest: the person's flag, the message, "Your own instructions", the
   * attachments, the history in one of its two forms less what is never send to AI now, the trim); then the scope check
   * under the consent (the scope version, `widened`, the turn limit); then the stored preview: the request's hash, never
   * its text, with the envelope and the turn limit, and the attachments' reads. A first round that cannot fit inside the
   * turn limit is 409 turn_limit_too_low. Sends nothing.
   */
  async previewWork(ctx: RequestContext, request: AiAskRequest): Promise<AiWorkPreview> {
    const now = this.now();
    let consent: ConsentRow | null = null;
    if (request.consentId) {
      try {
        consent = await consentInForce(this.db.orm, ctx, request.consentId, now);
      } catch (error) {
        await this.auditRunRefused(this.db.orm, ctx, request.chatId, error, { task: WORK_TASK, turnNo: request.turnNo });
        throw error;
      }
    }
    const consentMode: AiConsentModeName = consent ? (consent.mode as ConsentMode) : 'every_request';
    const consentFields = { consentId: consent?.id ?? null, consentMode };
    const { chat: chatRow } = await this.askChat(ctx, request.chatId);
    const turnLimitMicro = chatRow.turnLimitMicroUsd;
    if (chatRow.mode !== 'model' || turnLimitMicro === null) {
      throw badRequest('not_for_task', 'This chat answers from your records; it does not work with a model', { task: WORK_TASK });
    }
    const tier = (chatRow.tier as AiTier | null) ?? WORK_DEFAULT_TIER;
    const provider = (chatRow.provider as AiProviderName | null) ?? (consent?.provider as AiProviderName | undefined) ?? undefined;
    const reg = this.registration(provider, tier);
    const limits = this.workLimits();
    const previewId = newId();
    const expiresAt = new Date(now.getTime() + this.settings.ai.previewTtlSeconds * 1000);

    const made = await this.db.orm.transaction(async tx => {
      await tx.select({ id: chat.sourceId }).from(chat).where(eq(chat.sourceId, chatRow.sourceId)).for('update');
      const turn = (await tx.select().from(chatTurn).where(and(eq(chatTurn.chatId, chatRow.sourceId), eq(chatTurn.turnNo, request.turnNo))))[0];
      if (!turn) throw notFound('Turn');
      const scope = await scopeVersion(tx, chatRow.sourceId, null);
      if (!scope) throw conflict('chat_scope_gone', 'This chat has no scope to read in; choose what it may read in "Look in" first');
      const lastRound = (await tx.execute<{ n: number | null }>(sql`SELECT max(round_no) AS n FROM chat_round WHERE chat_turn_id = ${turn.id}::uuid`)).rows[0]?.n;
      const firstRoundNo = Number(lastRound ?? 0) + 1;
      if (firstRoundNo + limits.maxRounds - 1 > MAX_ROUND_NO) {
        throw conflict('chat_turn_answered', 'This message was sent as often as it may be; ask again in a new message', { turnNo: turn.turnNo });
      }
      let built: BuiltWorkRequest;
      let attachments: PlannedAttachment[];
      try {
        // Disclosure first: nothing else happens for a chat, a message, an attachment or a history that is never send to AI.
        attachments = await planAttachments(tx, {
          workspaceId: ctx.workspace.id, chatId: chatRow.sourceId, turn, limits, nextReadKeyNo: await nextReadKeyNo(tx, chatRow.sourceId), newId,
        });
        built = await buildWorkRequest(tx, {
          workspaceId: ctx.workspace.id, chat: chatRow, turn, provider: reg.provider, model: reg.model, limits, toolsVersion: WORK_TOOLS_VERSION,
          instructionsVersion: WORK_INSTRUCTIONS_VERSION, attachments, fixed: null,
        });
      } catch (error) {
        if (error instanceof AppError && error.code === 'ai_not_allowed') {
          await audit(this.db.orm, ctx, 'ai.preview_refused', 'source', chatRow.sourceId, {
            reason: 'ai_not_allowed', task: WORK_TASK, turnNo: turn.turnNo, ...(error.details as Record<string, unknown>), ...(consent ? consentFields : {}),
          });
        }
        throw error;
      }
      const text = workRequestText(built.request);
      const bound = this.roundBound(reg, text, limits.maxOutputTokens);
      if (bound > turnLimitMicro) {
        throw conflict('turn_limit_too_low', `This chat's limit per question (USD ${microToUsd(turnLimitMicro).toFixed(2)}) cannot pay for one round of this request (up to USD ${microToUsd(bound).toFixed(2)}); raise the limit, or ask with less attached`, {
          turnLimitUsd: microToUsd(turnLimitMicro), roundUsd: microToUsd(bound),
        });
      }
      if (consent) {
        try {
          await checkScope(tx, consent, {
            provider: reg.provider, task: WORK_TASK, tier, model: reg.model, sourceId: chatRow.sourceId, recordIds: [],
            work: { scopeVersionNo: scope.versionNo, scopeSha256: scope.scopeSha256, turnLimitMicroUsd: turnLimitMicro },
          });
        } catch (error) {
          await this.auditRunRefused(this.db.orm, ctx, chatRow.sourceId, error, { task: WORK_TASK, turnNo: turn.turnNo, consentMode });
          throw error;
        }
      }
      const promptSha256 = workRequestSha256(built.request);
      const promptChars = workRequestChars(built.request);
      const inputTokensEstimate = estimateInputTokens(text);
      const taskInput: WorkTaskInput = {
        kind: 'work', firstRoundNo, toolsVersion: WORK_TOOLS_VERSION, instructionsVersion: WORK_INSTRUCTIONS_VERSION, scopeVersionNo: scope.versionNo,
        scopeSha256: scope.scopeSha256, historyPlainTo: built.decisions.historyPlainTo, leftOutReads: built.decisions.leftOutReads,
        noteOnMessage: built.noteOnMessage, attachmentReadIds: attachments.map(a => a.row.id), limits,
      };
      const envelopeSha256 = workEnvelopeSha256(this.workEnvelope(chatRow, turn, taskInput, reg));
      const inserts = attachments.flatMap(a => (a.insert ? [a.insert] : []));
      if (inserts.length) await tx.insert(chatRead).values(inserts);
      await tx.insert(aiPreview).values({
        id: previewId, workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, provider: reg.provider, model: reg.model,
        // The chat is the source; its revision and span are the person's message (ADR-0020 §10).
        sourceId: chatRow.sourceId, revisionId: turn.messageRevisionId, startChar: turn.messageStartChar, endChar: turn.messageEndChar,
        recordIds: [], promptSha256, promptChars, inputTokensEstimate, maxOutputTokens: limits.maxOutputTokens, estimatedCostMicroUsd: bound, expiresAt,
        priceVersion: PRICE_VERSION, task: WORK_TASK, tier: reg.tier, ...consentFields, instructionsVersion: WORK_INSTRUCTIONS_VERSION,
        chatTurnId: turn.id, historyFrom: built.decisions.historyFrom, leftOut: built.decisions.leftOut, taskInput: { ...taskInput },
        envelopeSha256, turnLimitMicroUsd: turnLimitMicro, canonicalVersion: WORK_CANONICAL_VERSION,
      });
      await audit(tx, ctx, 'ai.previewed', 'source', chatRow.sourceId, {
        previewId, provider: reg.provider, model: reg.model, task: WORK_TASK, tier: reg.tier, priceVersion: PRICE_VERSION, chatTurnId: turn.id,
        turnNo: turn.turnNo, revisionId: turn.messageRevisionId, historyFrom: built.decisions.historyFrom, historyPlainTo: built.decisions.historyPlainTo,
        leftOut: built.decisions.leftOut, scopeVersionNo: scope.versionNo, attachments: attachments.length, promptSha256, promptChars,
        inputTokensEstimate, maxOutputTokens: limits.maxOutputTokens, estimatedCostUsd: microToUsd(bound), turnLimitUsd: microToUsd(turnLimitMicro),
        envelopeSha256, ...consentFields, instructionsVersion: WORK_INSTRUCTIONS_VERSION, toolsVersion: WORK_TOOLS_VERSION,
      });
      return { turn, built, attachments, promptSha256, promptChars, inputTokensEstimate, bound, envelopeSha256 };
    }, { isolationLevel: 'read committed' });
    const cap = await this.remaining(ctx, reg.provider);
    return {
      previewId, chatId: chatRow.sourceId, turnNo: made.turn.turnNo, provider: reg.provider, model: reg.model, task: WORK_TASK, tier: reg.tier,
      defaultTier: WORK_DEFAULT_TIER, priceVersion: PRICE_VERSION, consentMode, consentId: consent?.id ?? null, request: made.built.request,
      promptSha256: made.promptSha256, canonicalVersion: WORK_CANONICAL_VERSION, envelopeSha256: made.envelopeSha256, promptChars: made.promptChars,
      historyFrom: made.built.decisions.historyFrom, historyPlainTo: made.built.decisions.historyPlainTo, leftOut: made.built.decisions.leftOut,
      attachments: made.attachments.map(attachmentView), inputTokensEstimate: made.inputTokensEstimate, maxOutputTokens: limits.maxOutputTokens,
      estimatedCostUsd: microToUsd(made.bound), turnLimitUsd: microToUsd(turnLimitMicro), limits, remainingCapUsd: cap.monthly.remainingUsd,
      monthlyCapUsd: cap.monthly.capUsd, dailyCapUsd: cap.daily.capUsd, remainingDailyCapUsd: cap.daily.remainingUsd, expiresAt,
    };
  }

  /** ADR-0024 §11: the envelope a turn's later rounds are drawn from, as the preview binds it. */
  private workEnvelope(chatRow: ChatRow, turn: ChatTurnRow, input: WorkTaskInput, reg: ProviderRegistration): WorkEnvelope {
    return {
      chatId: chatRow.sourceId, turnId: turn.id, turnNo: turn.turnNo, scopeVersionNo: input.scopeVersionNo, scopeSha256: input.scopeSha256,
      toolsVersion: input.toolsVersion, instructionsVersion: input.instructionsVersion, provider: reg.provider, tier: reg.tier, model: reg.model,
      priceVersion: PRICE_VERSION, turnLimitMicroUsd: chatRow.turnLimitMicroUsd ?? 0, limits: input.limits,
    };
  }

  /** ADR-0024 §2 check 5, before every round: the person still is a member who may read and use AI. Null when so. */
  private async personMaySend(ctx: RequestContext): Promise<string | null> {
    const who = (await this.db.orm.select().from(actor).where(eq(actor.id, ctx.actor.id)))[0];
    if (!who || who.revokedAt) return 'actor_revoked';
    try {
      const acting = await withMembership(this.db.orm, who, ctx.workspace.id);
      return can(acting, 'read') && can(acting, 'ai_execute') ? null : 'forbidden';
    } catch (error) {
      return error instanceof AppError ? error.code : 'forbidden';
    }
  }

  /**
   * ADR-0024 §4: a turn whose preview an earlier run of its job claimed (or whose stretch after a check an earlier run
   * reserved). Its rounds are never sent again: a round without an end (sent, no reply recorded) counts at its upper
   * bound, as an unknown call does, and the open ledger row is settled at the sum of the rounds sent under it (from the
   * round whose request it names). The caller fails the turn (`interrupted`).
   */
  private async settleInterrupted(ctx: RequestContext, preview: PreviewRow, input: WorkTaskInput): Promise<void> {
    const now = this.now();
    await this.db.orm.transaction(async tx => {
      const rounds = await tx.select().from(chatRound)
        .where(and(eq(chatRound.chatTurnId, preview.chatTurnId!), sql`${chatRound.roundNo} >= ${input.firstRoundNo}`)).orderBy(chatRound.roundNo).for('update');
      for (const r of rounds) {
        if (r.endedAt) continue;
        await tx.update(chatRound).set({ endedAs: 'failed', endedAt: now, costMicroUsd: r.boundMicroUsd, costBasis: 'estimate' }).where(eq(chatRound.id, r.id));
      }
      const open = (await tx.select().from(aiUsage).where(and(eq(aiUsage.previewId, preview.id), eq(aiUsage.state, 'reserved'))).for('update'))[0];
      if (!open) return;
      const from = rounds.find(r => r.requestSha256 === open.promptSha256)?.roundNo ?? Number.MAX_SAFE_INTEGER;
      const under = rounds.filter(r => r.roundNo >= from);
      const total = under.reduce((n, r) => n + (r.endedAt ? r.costMicroUsd ?? r.boundMicroUsd : r.boundMicroUsd), 0);
      await settle(tx, open.id, { actualMicro: total, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, outcome: 'network_error' });
      await audit(tx, ctx, 'ai.turn_stopped', 'source', preview.sourceId, {
        previewId: preview.id, chatTurnId: preview.chatTurnId, task: WORK_TASK, code: 'interrupted', rounds: under.length,
        costUsd: microToUsd(total), consentId: preview.consentId, consentMode: preview.consentMode,
      });
    });
  }

  /** A work preview of this workspace made by the caller, with its stored input and turn limit. */
  private async workPreview(exec: Exec, ctx: RequestContext, previewId: string): Promise<{ preview: PreviewRow; input: WorkTaskInput; turnLimit: number }> {
    const preview = (await exec.select().from(aiPreview)
      .where(and(eq(aiPreview.id, previewId), eq(aiPreview.workspaceId, ctx.workspace.id))))[0];
    // Only the person who made it sends a chat's preview; another's id reveals nothing.
    if (!preview || preview.createdByActorId !== ctx.actor.id) throw notFound('Preview');
    const input = workTaskInput(preview.taskInput);
    const turnLimit = preview.turnLimitMicroUsd;
    if (preview.task !== WORK_TASK || !preview.chatTurnId || !input || turnLimit === null || !preview.envelopeSha256) {
      throw conflict('preview_stale', 'This preview is not a turn of a chat that works with a model');
    }
    return { preview, input, turnLimit };
  }

  /** ADR-0024 §11: the chat, the turn and the envelope the preview binds, unchanged. */
  private async boundTurn(exec: Exec, ctx: RequestContext, preview: PreviewRow, input: WorkTaskInput, reg: ProviderRegistration) {
    const { chat: chatRow } = await this.askChat(ctx, preview.sourceId);
    const turn = (await exec.select().from(chatTurn).where(eq(chatTurn.id, preview.chatTurnId!)))[0];
    if (!turn) throw notFound('Turn');
    if (workEnvelopeSha256(this.workEnvelope(chatRow, turn, input, reg)) !== preview.envelopeSha256) {
      throw conflict('preview_stale', 'The chat\'s model, limits or scope changed since the preview; create a new preview', { previewId: preview.id });
    }
    return { chatRow, turn };
  }

  /** A failed rebuild as the refusal the person sees: never send to AI (audited, nothing sent), else a stale preview. */
  private async rebuildRefused(exec: Exec, ctx: RequestContext, preview: PreviewRow, error: WorkRebuildError): Promise<AppError> {
    if (error.reason === 'never_send') {
      // ADR-0020 §8: something the request holds became never send to AI between the preview and now.
      await audit(exec, ctx, 'ai.execute_refused', 'source', preview.sourceId, {
        previewId: preview.id, reason: 'ai_not_allowed', task: WORK_TASK, chatTurnId: preview.chatTurnId,
        ...(preview.consentId ? { consentId: preview.consentId, consentMode: preview.consentMode } : {}),
      });
      return aiNotAllowed(`${error.message}; nothing was sent`, { previewId: preview.id });
    }
    return conflict('preview_stale', `The request can no longer be rebuilt as previewed (${error.message}); create a new preview`, { previewId: preview.id });
  }

  /**
   * ADR-0024 §2, §4, §5 and §11, the job's part of one turn (ADR-0019 §5 steps 5 and 6). The preview checks (the caller's,
   * unused, unexpired, the same tier, model and price table) and its envelope; the first request rebuilt from what is
   * stored, with disclosure again on everything it holds (409 ai_not_allowed, audited `ai.execute_refused`, nothing
   * sent), and proven by its hash (409 preview_stale); then, under the provider's lock, the consent again with its scope,
   * the claim (409 preview_used: never sent twice), and the turn limit reserved whole against the caps, the person's cap
   * and the ceiling. Then round after round: the person, the consent and disclosure again (the first request and this
   * turn's reads), the round's own bound against what the turn has settled, the request's hash stored before the call,
   * the call, the reply kept as received; the reads served (work-reads.ts) while the next round still fits, the last-read
   * note with the results of the round before the last. It stops at the round limit or the turn limit
   * (`ai.turn_stopped`), waits for the person under "Ask every time" (`to_check`), or ends with the answer (unchecked).
   * The ledger row is settled at the sum of the rounds.
   *
   * With `from` (§15 PR 6), after the person's check: every round so far rebuilt and proven (work-rounds.ts), the request
   * of round `from.roundNo` built from them and the reads the person decided, and compared with the one the person chose;
   * then the rest of the turn limit (what its rounds have not spent) is reserved as one more ledger row of this preview,
   * and the rounds go on from there, as above.
   */
  async sendWork(ctx: RequestContext, previewId: string, from?: AiWorkFrom): Promise<AiWorkSent> {
    const { preview, input, turnLimit } = await this.workPreview(this.db.orm, ctx, previewId);
    if (!from && preview.executedAt) {
      // Never twice: an earlier run of this job got as far as the claim.
      await this.settleInterrupted(ctx, preview, input);
      throw conflict('preview_used', 'This preview was already sent; nothing was sent twice');
    }
    if (from && !preview.executedAt) throw conflict('preview_stale', 'This turn was never sent; nothing goes on from a check');
    const { provider, reg } = from ? this.configOf(preview) : this.usablePreview(preview);
    const consentMode = preview.consentMode as AiConsentModeName;
    const consentFields = { consentId: preview.consentId, consentMode };
    const { chatRow, turn } = await this.boundTurn(this.db.orm, ctx, preview, input, reg);

    // Where the rounds start: the first request, or the one the person chose after a check.
    let request: AiWorkRequest;
    let items: AiAskSentItem[];
    let reads: ChatReadRow[];
    let startIndex = 1;
    let spentBefore = 0;
    let requestsUsed = 0;
    let rounds = 0;
    const claimSha256 = from ? from.requestSha256 : preview.promptSha256;
    if (!from) {
      let first: BuiltWorkRequest;
      try {
        first = await rebuildWorkFirst(this.db.orm, ctx.workspace.id, chatRow, turn, preview, input);
      } catch (error) {
        if (!(error instanceof WorkRebuildError)) throw error;
        throw await this.rebuildRefused(this.db.orm, ctx, preview, error);
      }
      if (workRequestSha256(first.request) !== preview.promptSha256) {
        throw conflict('preview_stale', 'The request changed since the preview; create a new preview', { previewId });
      }
      request = first.request;
      items = [...first.items];
      reads = await turnReads(this.db.orm, turn.id, input.firstRoundNo, input.attachmentReadIds);
    } else {
      // Never twice: a stretch of rounds an earlier run of this job reserved is settled, not sent again.
      const begun = await this.db.orm.select({ id: aiUsage.id }).from(aiUsage)
        .where(and(eq(aiUsage.previewId, previewId), eq(aiUsage.promptSha256, from.requestSha256)));
      const sentAlready = await this.db.orm.select({ id: chatRound.id }).from(chatRound)
        .where(and(eq(chatRound.chatTurnId, turn.id), eq(chatRound.roundNo, from.roundNo)));
      if (begun.length || sentAlready.length) {
        await this.settleInterrupted(ctx, preview, input);
        throw conflict('preview_used', 'This round was already sent; nothing was sent twice');
      }
      let rebuilt: RebuiltWorkTurn;
      try {
        rebuilt = await rebuildWorkTurn(this.db.orm, ctx.workspace.id, preview, { carryLast: true });
      } catch (error) {
        if (!(error instanceof WorkRebuildError)) throw error;
        throw await this.rebuildRefused(this.db.orm, ctx, preview, error);
      }
      const last = rebuilt.rounds.at(-1);
      if (!last || last.row.roundNo + 1 !== from.roundNo || !rebuilt.next || workRequestSha256(rebuilt.next) !== from.requestSha256) {
        throw conflict('preview_stale', 'The next request is not the one the person chose; nothing was sent', { previewId, roundNo: from.roundNo });
      }
      request = rebuilt.next;
      items = rebuilt.items;
      reads = rebuilt.attempt.reads;
      startIndex = from.roundNo - input.firstRoundNo + 1;
      rounds = startIndex - 1;
      spentBefore = attemptSpentMicro(rebuilt.attempt.rounds);
      requestsUsed = requestsBefore(reads, from.roundNo);
    }
    const scope = await workScope(this.db.orm, chatRow.sourceId, ctx.workspace.id, input.scopeVersionNo);
    if (!scope || scope.turn.scopeSha256 !== input.scopeSha256) {
      throw conflict('chat_scope_gone', 'The scope this turn was previewed with is gone; create a new preview', { previewId });
    }

    const usageId = newId();
    const now = this.now();
    const month = currentMonth(now);
    // ADR-0024 §4: the turn limit is the turn's upper bound, reserved whole before its first call; after a check, what
    // its rounds have not yet spent.
    const reservation = Math.max(0, turnLimit - spentBefore);
    let consent: ConsentReservation | null = null;
    await this.db.orm.transaction(async tx => {
      await lockProvider(tx, provider);
      // ADR-0019 §4: read again under the provider's lock, which a withdrawal takes too; ADR-0024 §3: with its scope.
      if (preview.consentId) {
        const row = await consentInForce(tx, ctx, preview.consentId, now);
        await checkScope(tx, row, {
          provider, task: WORK_TASK, tier: reg.tier, model: reg.model, sourceId: chatRow.sourceId, recordIds: [],
          work: { scopeVersionNo: input.scopeVersionNo, scopeSha256: input.scopeSha256, turnLimitMicroUsd: turnLimit },
        });
        consent = { id: row.id, mode: row.mode as ConsentMode, ceilingMicro: row.ceilingMicroUsd };
      }
      if (!from) {
        const claimed = await tx.update(aiPreview).set({ executedAt: now })
          .where(and(eq(aiPreview.id, previewId), isNull(aiPreview.executedAt))).returning({ id: aiPreview.id });
        if (!claimed.length) throw conflict('preview_used', 'This preview was already sent; nothing was sent twice');
      } else {
        // The claim after a check: one ledger row per stretch, named by the request it starts with (the provider's lock).
        const begun = await tx.select({ id: aiUsage.id }).from(aiUsage).where(and(eq(aiUsage.previewId, previewId), eq(aiUsage.promptSha256, claimSha256)));
        if (begun.length) throw conflict('preview_used', 'This round was already sent; nothing was sent twice');
      }
      const caps = (await capsInForce(tx, this.settings, ctx.workspace.id))[provider];
      await reserve(tx, {
        id: usageId, workspaceId: ctx.workspace.id, actorId: ctx.actor.id, provider, model: reg.model, now, previewId,
        promptSha256: claimSha256, estimateMicro: reservation, caps, priceVersion: PRICE_VERSION, task: WORK_TASK, tier: reg.tier, consent,
      });
    }, { isolationLevel: 'read committed' }).catch(async error => {
      if (error instanceof AppError && error.code === 'cap_reached') {
        await audit(this.db.orm, ctx, 'ai.cap_reached', 'source', preview.sourceId, {
          previewId, provider, month, task: WORK_TASK, ...(preview.consentId ? consentFields : {}), ...(error.details as Record<string, unknown>),
        });
      }
      await this.auditRunRefused(this.db.orm, ctx, preview.sourceId, error, { previewId, task: WORK_TASK, consentMode });
      throw error;
    });

    const limits = input.limits;
    const client = reg.create();
    let settled = 0;
    let end: AiWorkEnd = 'failed';
    let code: string | null = null;
    let lastOutcome: AiOutcome = 'ok';
    let answerText: string | null = null;
    const errors: string[] = [];
    const tokens = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    let allReported = true;
    let anyReported = false;

    // ADR-0024 §2 check 5 and §5, before every round: the person, the consent, and disclosure over everything it holds.
    const stopBefore = async (roundIndex: number): Promise<string | null> => {
      const person = await this.personMaySend(ctx);
      if (person) return person;
      if (preview.consentId) {
        try {
          await consentInForce(this.db.orm, ctx, preview.consentId, this.now());
        } catch (error) {
          return error instanceof AppError ? error.code : 'consent_required';
        }
      }
      if (roundIndex === 1) return null;
      try {
        const again = await rebuildWorkFirst(this.db.orm, ctx.workspace.id, chatRow, turn, preview, input);
        if (workRequestSha256(again.request) !== preview.promptSha256) return 'preview_stale';
      } catch (error) {
        if (error instanceof WorkRebuildError) return error.reason === 'never_send' ? 'ai_not_allowed' : 'preview_stale';
        if (error instanceof AppError) return error.code;
        throw error;
      }
      const flags = await readsAllowed(this.db.orm, ctx.workspace.id, chatRow.sourceId, reads.filter(r => r.roundNo > 0));
      if ([...flags.values()].some(f => f === false)) return 'ai_not_allowed';
      if ([...flags.values()].some(f => f !== true)) return 'source_gone';
      return null;
    };

    for (let index = startIndex; index <= limits.maxRounds; index++) {
      const roundNo = input.firstRoundNo + index - 1;
      const blocked = await stopBefore(index);
      if (blocked) {
        code = blocked;
        errors.push(blocked === 'ai_not_allowed'
          ? 'Something this turn holds is now marked never send to AI; nothing more was sent.'
          : 'A check before the next round refused it; nothing more was sent.');
        break;
      }
      const text = workRequestText(request);
      const bound = this.roundBound(reg, text, limits.maxOutputTokens);
      if (spentBefore + settled + bound > turnLimit || workRequestChars(request) > limits.maxInputChars) {
        if (index === 1) {
          code = 'turn_limit_too_low';
        } else {
          end = 'stopped';
          code = 'work_turn_limit';
        }
        break;
      }
      const requestSha256 = workRequestSha256(request);
      const roundId = newId();
      // The round is on record before it is sent: a run that stops half-way never sends it again (settleInterrupted).
      await this.db.orm.insert(chatRound).values({ id: roundId, chatTurnId: turn.id, workspaceId: ctx.workspace.id, roundNo, requestSha256, boundMicroUsd: bound });
      let result: ProviderWorkResult;
      try {
        // The answer format goes with the instructions' version, which the envelope binds (ADR-0024 §9: version 2 has a basis).
        result = await client.work(request, {
          maxOutputTokens: limits.maxOutputTokens, timeoutMs: this.settings.ai.askTimeoutMs, schema: workAnswerSchema(input.instructionsVersion),
          cache: ASK_MAY_WRITE_CACHE,
        });
      } catch {
        result = {
          outcome: 'network_error', reply: null, toolCalls: [], text: null, errors: ['The provider call failed unexpectedly; nothing was answered.'],
          usage: null, httpStatus: null, notBilled: false, stoppedEarly: false,
        };
      }
      rounds++;
      const split = result.usage ? splitUsage(result.usage) : null;
      const cost = result.usage ? settleMicroUsd(reg.price, result.usage) : result.notBilled ? 0 : bound;
      settled += cost;
      if (result.usage) {
        anyReported = true;
        tokens.inputTokens += result.usage.inputTokens;
        tokens.outputTokens += result.usage.outputTokens;
        tokens.cacheReadTokens += split?.cacheReadTokens ?? 0;
        tokens.cacheWriteTokens += split?.cacheWriteTokens ?? 0;
      } else if (!result.notBilled) {
        allReported = false;
      }
      lastOutcome = result.outcome;
      const badIds = result.toolCalls.some(c => c.callId.length < 1 || c.callId.length > MAX_CALL_ID_CHARS);
      let endedAs: 'reads' | 'answer' | 'limit' | 'failed';
      if (result.outcome !== 'ok' || (result.toolCalls.length > 0 && (!result.reply || badIds)) || (!result.toolCalls.length && !result.reply)) {
        endedAs = 'failed';
        code = result.outcome === 'ok' ? 'malformed' : result.outcome;
        errors.push(...result.errors);
      } else if (!result.toolCalls.length) {
        endedAs = 'answer';
      } else if (index === limits.maxRounds) {
        endedAs = 'limit';
      } else {
        endedAs = 'reads';
      }
      const itemsText = result.reply ? JSON.stringify(result.reply.items) : null;
      await this.db.orm.transaction(async tx => {
        await tx.update(chatRound).set({
          endedAs, endedAt: this.now(), replySha256: itemsText === null ? null : sha256Hex(itemsText),
          inputTokens: result.usage?.inputTokens ?? null, outputTokens: result.usage?.outputTokens ?? null,
          cacheReadTokens: split?.cacheReadTokens ?? null, cacheWriteTokens: split?.cacheWriteTokens ?? null,
          costMicroUsd: cost, costBasis: result.usage ? 'reported' : result.notBilled ? 'not_billed' : 'estimate',
        }).where(eq(chatRound.id, roundId));
        // The reply as received: what a later request of this chat sends back unchanged (ADR-0024 §11). Never shown.
        if (itemsText !== null) await tx.insert(chatRoundReply).values({ chatRoundId: roundId, itemsText });
        await audit(tx, ctx, 'ai.round_sent', 'source', preview.sourceId, {
          previewId, chatTurnId: turn.id, turnNo: turn.turnNo, roundNo, requestSha256, boundUsd: microToUsd(bound), endedAs, outcome: result.outcome,
          httpStatus: result.httpStatus, readRequests: result.toolCalls.length, costUsd: microToUsd(cost), usageReported: result.usage !== null,
          provider, model: reg.model, ...consentFields,
        });
      });
      if (endedAs === 'failed') break;
      if (endedAs === 'answer') {
        end = 'answer';
        answerText = result.text;
        if (result.stoppedEarly) errors.push(...result.errors);
        break;
      }
      if (endedAs === 'limit') {
        // ADR-0024 §4: the last reply still asked to read: the turn stops without an answer; the reads stay.
        end = 'stopped';
        code = 'work_round_limit';
        break;
      }
      const reply = result.reply!;
      const note = noteAfter(index, limits.maxRounds);
      const fits = this.roundFits(reg, text, reply, note, limits, spentBefore + settled, turnLimit);
      // ADR-0024 §2 check 5, for the reads: the person may still read and use AI.
      const person = await this.personMaySend(ctx);
      if (person) {
        code = person;
        break;
      }
      const hold = consentMode === 'every_request';
      const served = await this.db.orm.transaction(async tx => {
        await lockChat(tx, chatRow.sourceId);
        const done = await serveRound(tx, {
          ctx, scope, turnId: turn.id, turnNo: turn.turnNo, roundNo, calls: result.toolCalls, limits, requestsBefore: requestsUsed, fits, hold,
        });
        await countNeverSend(tx, turn.id, done.neverSendLeftOut);
        return done;
      });
      requestsUsed += result.toolCalls.length;
      reads.push(...served.rows);
      if (hold && served.waiting > 0) {
        // ADR-0024 §3, "Ask every time": every provider call is checked; the turn waits for the person.
        end = 'to_check';
        break;
      }
      items.push(...served.items);
      request = withRound(request, result, served.results, note);
    }

    // The ledger row: the sum of this stretch's rounds (an unknown one at its bound); the rest of the reservation is released.
    const reported = anyReported && allReported;
    const usageTokens = reported ? tokens : { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null };
    // This attempt's reads: the attachments its first request carried, and every read asked for since.
    const tally = reads;
    const readCounts = {
      whole: tally.filter(r => r.outcome === 'whole').length, part: tally.filter(r => r.outcome === 'part').length,
      refused: tally.filter(r => r.outcome === 'refused').length, waiting: tally.filter(r => r.outcome === null).length,
    };
    const turnSpent = spentBefore + settled;
    await this.db.orm.transaction(async tx => {
      await settle(tx, usageId, { actualMicro: settled, ...usageTokens, outcome: lastOutcome });
      await audit(tx, ctx, 'ai.executed', 'source', preview.sourceId, {
        previewId, ...consentFields, provider, model: reg.model, task: WORK_TASK, tier: reg.tier, priceVersion: PRICE_VERSION,
        chatTurnId: turn.id, turnNo: turn.turnNo, revisionId: preview.revisionId, promptSha256: claimSha256, outcome: lastOutcome, end, code,
        rounds, reads: readCounts, errors, ...usageTokens, costUsd: microToUsd(settled), turnLimitUsd: microToUsd(turnLimit), usageReported: reported,
        ...(from ? { fromRoundNo: from.roundNo, turnCostUsd: microToUsd(turnSpent) } : {}),
      });
      if (end === 'stopped') {
        await audit(tx, ctx, 'ai.turn_stopped', 'source', preview.sourceId, {
          previewId, chatTurnId: turn.id, turnNo: turn.turnNo, task: WORK_TASK, code, rounds, costUsd: microToUsd(turnSpent), turnLimitUsd: microToUsd(turnLimit),
          ...consentFields,
        });
      }
    });
    const cost = await this.replyCost(ctx, provider, { kind: 'chat', id: preview.sourceId }, settled,
      reported ? 'reported' : !anyReported && settled === 0 ? 'not_billed' : 'estimate', PRICE_VERSION, reported ? tokens.cacheReadTokens : null, consent);
    return {
      previewId, chatId: preview.sourceId, turnNo: turn.turnNo, provider, model: reg.model, tier: reg.tier, ...consentFields,
      promptSha256: preview.promptSha256, instructionsVersion: input.instructionsVersion, end, code, answerText, errors,
      items: await withRevisionTexts(this.db.orm, items), rounds, reads: readCounts,
      usage: { ...usageTokens, reservedUsd: microToUsd(reservation), costUsd: microToUsd(settled), reconciled: reported },
      cost,
    };
  }

  /**
   * ADR-0024 §4, while a round's reads are served: true when the next request still fits the turn's limits in characters
   * and money with these results (the round's request, its reply as received, the results and POII's note).
   */
  private roundFits(
    reg: ProviderRegistration, text: string, reply: AiProviderReply, note: string | null, limits: AiWorkLimits, spent: number, turnLimit: number,
  ): (results: string[]) => boolean {
    const base = `${text}\n${JSON.stringify(reply.items)}\n`;
    const baseBytes = Buffer.byteLength(base, 'utf8');
    return (results: string[]) => {
      const tail = [...results, ...(note ? [note] : [])].join('\n');
      if (base.length + tail.length > limits.maxInputChars) return false;
      const estimate = Math.ceil((baseBytes + Buffer.byteLength(tail, 'utf8')) / 2) + 400;
      return spent + reservationMicroUsd(reg.price, estimate, limits.maxOutputTokens, ASK_MAY_WRITE_CACHE) <= turnLimit;
    };
  }

  // ----- "Ask every time": the person's check of each round (ADR-0024 §3, §15 PR 6) ----------------------------

  /**
   * The newest round of a turn waiting for the person, with its reads decided as `choice` says, in `tx` (which holds the
   * chat's row lock), and the request that would go next. Every round so far is rebuilt and proven first; a turn that
   * cannot go on is refused with `details.turnEnds` (ai_not_allowed, preview_stale, chat_scope_gone).
   */
  private async planRound(tx: Exec, ctx: RequestContext, previewId: string, roundNo: number, choice: 'send' | 'without'): Promise<PlannedRound> {
    const { preview, input, turnLimit } = await this.workPreview(tx, ctx, previewId);
    const notWaiting = () => conflict('chat_round_not_waiting', 'No round of this turn waits for your check', { previewId, roundNo });
    if (!preview.executedAt) throw notWaiting();
    let reg: ProviderRegistration;
    let rebuilt: RebuiltWorkTurn;
    try {
      reg = this.configOf(preview).reg;
      const { turn } = await this.boundTurn(tx, ctx, preview, input, reg);
      if (turn.state !== 'to_check' || turn.previewId !== previewId) throw notWaiting();
      try {
        rebuilt = await rebuildWorkTurn(tx, ctx.workspace.id, preview);
      } catch (error) {
        if (!(error instanceof WorkRebuildError)) throw error;
        throw await this.rebuildRefused(tx, ctx, preview, error);
      }
    } catch (error) {
      if (error instanceof AppError && error.code !== 'chat_round_not_waiting' && error.status === 409) throw turnEnds(error);
      throw error;
    }
    const last = rebuilt.rounds.at(-1);
    const rows = rebuilt.attempt.reads.filter(r => r.roundNo === roundNo);
    if (!last || last.row.roundNo !== roundNo || last.row.endedAs !== 'reads' || !rebuilt.lastReply || !rows.some(r => r.outcome === null)) {
      throw notWaiting();
    }
    const calls = replyToolCalls(preview.provider, rebuilt.lastReply.items);
    if (!calls || calls.length !== rows.length) throw turnEnds(conflict('preview_stale', 'The reads of this round are not those its reply asked for', { previewId, roundNo }));
    const scope: WorkScope | null = await workScope(tx, rebuilt.chatRow.sourceId, ctx.workspace.id, input.scopeVersionNo);
    if (!scope || scope.turn.scopeSha256 !== input.scopeSha256) {
      throw turnEnds(conflict('chat_scope_gone', 'The scope this turn was previewed with is gone; send the message again', { previewId }));
    }
    const index = roundNo - input.firstRoundNo + 1;
    const note = noteAfter(index, input.limits.maxRounds);
    const spent = attemptSpentMicro(rebuilt.attempt.rounds);
    const fits = this.roundFits(reg, workRequestText(last.request), rebuilt.lastReply, note, input.limits, spent, turnLimit);
    const served = await serveRound(tx, {
      ctx, scope, turnId: rebuilt.turn.id, turnNo: rebuilt.turn.turnNo, roundNo, calls, limits: input.limits,
      requestsBefore: requestsBefore(rebuilt.attempt.reads, roundNo), fits, hold: false, decide: { choice, rows },
    });
    await countNeverSend(tx, rebuilt.turn.id, served.neverSendLeftOut);
    const next = withRound(last.request, { reply: rebuilt.lastReply, toolCalls: calls }, served.results, note);
    return { preview, input, reg, rebuilt, roundRequest: last.request, reply: rebuilt.lastReply, calls, served, note, next, index, spent };
  }

  async checkWorkRound(ctx: RequestContext, previewId: string, roundNo: number): Promise<AiWorkRoundCheck> {
    const dry = async <T>(choice: 'send' | 'without', read: (tx: Exec, plan: PlannedRound) => Promise<T>): Promise<T> => {
      try {
        await this.db.orm.transaction(async tx => {
          const owner = (await tx.select({ sourceId: aiPreview.sourceId }).from(aiPreview)
            .where(and(eq(aiPreview.id, previewId), eq(aiPreview.workspaceId, ctx.workspace.id))))[0];
          if (owner) await lockChat(tx, owner.sourceId);
          const plan = await this.planRound(tx, ctx, previewId, roundNo, choice);
          // Nothing of the dry run is kept: the reads it served, the keys and the audit go with the rollback.
          throw new DryRun(await read(tx, plan));
        });
      } catch (error) {
        if (error instanceof DryRun) return error.value as T;
        throw error;
      }
      throw new Error('unreachable');
    };
    const choiceOf = (plan: PlannedRound): AiWorkRoundChoice => ({
      requestSha256: workRequestSha256(plan.next),
      results: plan.served.results,
      note: plan.note,
      requestChars: workRequestChars(plan.next),
      estimatedCostUsd: microToUsd(this.roundBound(plan.reg, workRequestText(plan.next), plan.input.limits.maxOutputTokens)),
    });
    const send = await dry('send', async (tx, plan) => ({
      plan, choice: choiceOf(plan),
      asked: await readViews(tx, ctx.workspace.id, plan.rebuilt.chatRow.sourceId, plan.served.rows, plan.rebuilt.attempt.rounds, plan.input.firstRoundNo),
    }));
    const without = await dry('without', async (_tx, plan) => choiceOf(plan));
    const { plan } = send;
    const replyText = JSON.stringify(plan.reply.items);
    return {
      previewId, roundNo, requestSha256: workRequestSha256(plan.roundRequest), reply: { replySha256: sha256Hex(replyText), itemCount: plan.reply.items.length },
      asked: send.asked, send: send.choice, without, spentUsd: microToUsd(plan.spent), turnLimitUsd: microToUsd(plan.preview.turnLimitMicroUsd ?? 0),
      limits: plan.input.limits, roundsLeft: Math.max(0, plan.input.limits.maxRounds - plan.index),
    };
  }

  async decideWorkRound(tx: Exec, ctx: RequestContext, decision: AiWorkDecision): Promise<AiWorkFrom> {
    const plan = await this.planRound(tx, ctx, decision.previewId, decision.roundNo, decision.choice);
    const requestSha256 = workRequestSha256(plan.next);
    if (requestSha256 !== decision.requestSha256) {
      throw conflict('preview_stale', 'What this round would send changed since you checked it; check it again', {
        previewId: decision.previewId, roundNo: decision.roundNo,
      });
    }
    await audit(tx, ctx, 'ai.round_checked', 'source', plan.preview.sourceId, {
      previewId: decision.previewId, chatTurnId: plan.rebuilt.turn.id, turnNo: plan.rebuilt.turn.turnNo, roundNo: decision.roundNo, choice: decision.choice,
      reads: plan.served.rows.length, nextRequestSha256: requestSha256, consentMode: plan.preview.consentMode,
    });
    return { roundNo: decision.roundNo + 1, requestSha256 };
  }
}

/** ADR-0021: what the audit log keeps of an organising answer: counts and the part, never a name, a quote or a text. */
function organiseAudit(answer: OrganiseAnswer, returned: number) {
  return {
    scope: answer.scope, part: answer.part, parts: answer.parts, returned, checked: answer.items.length, dropped: answer.dropped,
    passages: answer.passageHashes.length, complete: answer.complete,
  };
}
