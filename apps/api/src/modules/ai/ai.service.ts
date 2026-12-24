// #13 AI: HTTP-facing service for AI-assisted candidate extraction (ADR-0007, BUILD-BASELINE §4.2).
// The port does disclosure, caps and the provider call; this service turns returned candidates into
// candidate records (statementMode ai_extracted, stated by the AI actor for provider and model) and never
// confirms anything. Nothing in a provider answer can reach review state, approvals or other records.
// ADR-0019: `run` sends under the caller's own consent in one request; candidates are made exactly as for execute, stated
// by the AI actor whichever person's consent sent the request (the consent is on the call, never on the record).
// "What was sent" (`sent`) is rebuilt from the stored preview and answers with AI off.
// ADR-0018 §6: a reply that used a stored result makes its candidates exactly as a call does (candidates, stated by the AI
// actor of the provider and model that answered then), with the stored result and the date it answered in the version
// note and the audit; never for a source or record that became never send to AI after the stored result was claimed.
// A preview names a stored result only to a caller who may use AI (`ai_execute`).
// ADR-0020 §5: an Ask POII proposal a person proposes is written by insertAiCandidate too, the same path as these
// candidates (stated by the AI actor that answered, created by the person who pressed "Propose as candidate").
// ADR-0021, organising: the checked answer is stored as `suggested` rows through SuggestionsService.storeIn, attributed
// to the AI actor and never confirmed; a complete answer (or a reused result) also records its passages as covered, in
// the same transaction. A reused result is never applied to a source that became never send to AI.
// ADR-0025 §3: a candidate citing a file names its place (`locator.place`), worked out from the revision's map by the
// same rule as every other citation (domain/place.ts), never taken from the model; a candidate whose passage runs from
// one sheet into another is dropped. A text source's candidate is unchanged.
import { Inject, Injectable } from '@nestjs/common';
import type {
  AiExecuteRequest, AiExecuteResponse, AiOrganiseReply, AiPreviewRequest, AiPreviewResponse, AiRunRequest, AiSentView, AiStatusResponse,
  AiUsageResponse, RecordKind, RecordSummary, SuggestionDropReason,
} from '@poii/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { audit } from '../../common/audit.js';
import { AppError, badRequest } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { loadRevisionMaps } from '../../common/revision-maps.js';
import { AI_EXECUTION_PORT, DB, SETTINGS } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import { can, requireCapability, type AuthorizableActor } from '../../authorization/authorization.js';
import { capsInForce, ledgerUsage } from '../../ai/caps.js';
import { sentView } from '../../ai/disclosure-sent.js';
import { neverSendRecordIds } from '../../ai/disclosure.js';
import { runPreviewId } from '../../ai/execution.js';
import { recordCoverage } from '../../ai/organise.js';
import { microToUsd } from '../../ai/pricing.js';
import { reuseOfferView } from '../../ai/result-cache.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { actor, record, recordEvidence, source, sourceRevision } from '../../db/schema/index.js';
import type { ActorRow, Exec, RecordRow } from '../../db/types.js';
import { computeLocator } from '../../domain/locator.js';
import { crossesSheets, placeOf, type MapPart } from '../../domain/place.js';
import type { AiCapLeft, AiExecution, AiExecutionPort, AiPreview, AiProviderName } from '../../ports/ai-execution.js';
import { SuggestionsService, type StoreSuggestionsResult } from '../labels/suggestions.service.js';
import { appendVersion, toSummaries } from '../records/records.repository.js';

type PreviewInput = z.output<typeof AiPreviewRequest>;
type ExecuteInput = z.output<typeof AiExecuteRequest>;
type RunInput = z.output<typeof AiRunRequest>;

const PROVIDER_LABEL: Record<AiProviderName, string> = { anthropic: 'Anthropic', openai: 'OpenAI' };

const capLeft = (left: AiCapLeft) => ({ ...left, resetsAt: left.resetsAt.toISOString() });

/**
 * Executing spends provider budget: the `ai_execute` capability (authorization.ts) belongs to the owner's role, and to an
 * approver while the owner's AI allowance for them is on (ADR-0022); tokens may preview, never spend.
 */
export function requireAiExecute(who: AuthorizableActor): void {
  requireCapability(who, 'ai_execute');
}

/** ADR-0018 §3, ADR-0022: choosing the top tier needs `ai_top_tier`: the owner, or an approver the owner allowed it. */
export function requireTopTier(who: AuthorizableActor): void {
  requireCapability(who, 'ai_top_tier');
}

@Injectable()
export class AiService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(AI_EXECUTION_PORT) private readonly ai: AiExecutionPort,
    @Inject(SuggestionsService) private readonly suggestions: SuggestionsService,
  ) {}

  /** The configuration, with the caps in force for this workspace (ADR-0015 §11: stored by the owner, or the settings). */
  /** Whether AI is on in this install (POII_AI_ENABLED and a provider that can be used). */
  get enabled(): boolean {
    return this.ai.enabled;
  }

  async status(ctx: RequestContext): Promise<AiStatusResponse> {
    requireCapability(ctx.actor, 'read');
    const status = this.ai.status();
    const caps = await capsInForce(this.db.orm, this.settings, ctx.workspace.id);
    return {
      ...status,
      providers: status.providers.map(p => ({
        ...p, monthlyCapUsd: microToUsd(caps[p.provider].monthly.capMicro), dailyCapUsd: microToUsd(caps[p.provider].daily.capMicro),
      })),
    };
  }

  /**
   * The ledger against the caps in force. With AI off it is read here, so the owner still sees what was spent and the
   * caps page shows the same figures before AI is switched on (ADR-0015 §11).
   */
  async usage(ctx: RequestContext): Promise<AiUsageResponse> {
    requireCapability(ctx.actor, 'read');
    const usage = this.ai.enabled ? await this.ai.usage(ctx) : await ledgerUsage(this.db.orm, this.settings, ctx.workspace.id, new Date());
    return { ...usage, monthResetsAt: iso(usage.monthResetsAt), dayResetsAt: iso(usage.dayResetsAt) };
  }

  async preview(ctx: RequestContext, input: PreviewInput): Promise<AiPreviewResponse> {
    requireCapability(ctx.actor, 'propose');
    // ADR-0018 §3: the top tier only when a person allowed to choose it does (`ai_top_tier`; ADR-0022).
    if (input.tier === 'top') requireTopTier(ctx.actor);
    return this.previewView(ctx, await this.ai.preview(ctx, input));
  }

  async getPreview(ctx: RequestContext, previewId: string): Promise<AiPreviewResponse> {
    requireCapability(ctx.actor, 'read');
    return this.previewView(ctx, await this.ai.getPreview(ctx, previewId));
  }

  /** ADR-0018 §6: stored results are shared among those who may use AI in the workspace; nobody else is told of one. */
  private previewView(ctx: RequestContext, preview: AiPreview): AiPreviewResponse {
    const reuse = preview.reuse && can(ctx.actor, 'ai_execute') ? { ...reuseOfferView(preview.reuse), reuseCostUsd: 0 as const } : null;
    return { ...preview, expiresAt: iso(preview.expiresAt), reuse };
  }

  /** Ask every time: `reuse: true` uses the stored result the preview named; otherwise the provider is called. */
  async execute(ctx: RequestContext, input: ExecuteInput): Promise<AiExecuteResponse> {
    requireAiExecute(ctx.actor);
    return this.reply(ctx, await this.ai.execute(ctx, input.previewId, { reuse: input.reuse === true }));
  }

  /**
   * ADR-0019 §5: preview and execute in one request under the caller's own consent. With an Idempotency-Key the preview's
   * id comes from it, so a retry while the first is on its way is refused (409 preview_used) and never sends twice.
   */
  async run(ctx: RequestContext, input: RunInput, idempotencyKey: string | undefined): Promise<AiExecuteResponse> {
    requireAiExecute(ctx.actor);
    if (input.tier === 'top') requireTopTier(ctx.actor);
    const previewId = idempotencyKey ? runPreviewId(ctx.workspace.id, ctx.actor.id, idempotencyKey) : undefined;
    return this.reply(ctx, await this.ai.run(ctx, input, { previewId }));
  }

  /** ADR-0019 §6: what was sent with a preview, rebuilt and proven by its sha256, or why it is not shown. AI off too. */
  async sent(ctx: RequestContext, previewId: string): Promise<AiSentView> {
    requireCapability(ctx.actor, 'read');
    return sentView(this.db.orm, ctx.workspace.id, previewId);
  }

  /** The reply of execute and run: the candidates stored, the cost, the consent used and how to see what was sent. */
  private async reply(ctx: RequestContext, result: AiExecution): Promise<AiExecuteResponse> {
    const { records, errors, organise } = result.task === 'organise'
      ? await this.storeOrganise(ctx, result)
      : { ...(await this.createCandidates(ctx, result)), organise: null };
    return {
      previewId: result.previewId,
      provider: result.provider,
      model: result.model,
      task: result.task,
      tier: result.tier,
      consentMode: result.consentMode,
      consentId: result.consentId,
      promptSha256: result.promptSha256,
      promptChars: result.promptChars,
      outcome: result.outcome,
      errors: [...result.errors, ...errors],
      records,
      usage: result.usage,
      cost: result.cost && {
        ...result.cost, daily: capLeft(result.cost.daily), monthly: capLeft(result.cost.monthly),
      },
      reuse: result.reuse && { ...reuseOfferView(result.reuse), reuseCostUsd: 0 as const },
      storedResultId: result.storedResultId,
      organise,
    };
  }

  /**
   * ADR-0021 §6, §3: an organising answer, stored as suggestions of the AI actor in one transaction with its coverage.
   * Nothing is confirmed and nothing else changes. The source is read under a share lock, so a change to never-send
   * either came first (and a reused result is not applied) or waits until this is stored. Organising runs store their
   * answers here too (organise-run.service.ts).
   */
  async storeOrganise(
    ctx: RequestContext, result: AiExecution,
  ): Promise<{ records: RecordSummary[]; errors: string[]; organise: z.infer<typeof AiOrganiseReply> | null }> {
    const answer = result.organise;
    if (!answer) return { records: [], errors: [], organise: null };
    const dropped: Partial<Record<SuggestionDropReason, number>> = { ...(answer.dropped as Partial<Record<SuggestionDropReason, number>>) };
    const reply = (stored: StoreSuggestionsResult['stored'], covered: number) => ({
      scope: answer.scope, part: answer.part, parts: answer.parts, suggestions: stored, dropped, covered,
    });
    if (!answer.items.length && !answer.complete) return { records: [], errors: [], organise: reply([], 0) };
    const reuse = result.reuse;
    let neverSend = false;
    const done = await this.db.orm.transaction(async tx => {
      const src = (await tx.select({ id: source.id, aiAllowed: source.aiAllowed }).from(source)
        .where(and(eq(source.id, result.sourceId), eq(source.workspaceId, ctx.workspace.id))).for('share'))[0];
      if (!src) return null;
      // ADR-0018 §6: a never-send source never receives a reused result.
      if (reuse && !src.aiAllowed) {
        neverSend = true;
        return null;
      }
      let stored: StoreSuggestionsResult['stored'] = [];
      if (answer.items.length) {
        const assistant = await this.assistantActor(tx, ctx, result.provider, result.model);
        const out = await this.suggestions.storeIn(tx, ctx, {
          sourceId: src.id, provider: result.provider, model: result.model, suggestedByActorId: assistant.id, previewId: result.previewId,
          resultId: reuse?.resultId ?? null, items: answer.items,
        });
        stored = out.stored;
        for (const [reason, n] of Object.entries(out.dropped) as Array<[SuggestionDropReason, number]>) dropped[reason] = (dropped[reason] ?? 0) + n;
      }
      const covered = answer.complete
        ? await recordCoverage(tx, {
          workspaceId: ctx.workspace.id, sourceId: src.id, actorId: ctx.actor.id, previewId: result.previewId, resultId: reuse?.resultId ?? null,
          hashes: answer.passageHashes, now: new Date(),
        })
        : 0;
      return { stored, covered };
    });
    if (neverSend) {
      return {
        records: [], errors: ['The source was marked never send to AI; no suggestions were stored from the stored result.'], organise: reply([], 0),
      };
    }
    if (!done) return { records: [], errors: ['The source was deleted while the provider answered; no suggestions were stored.'], organise: reply([], 0) };
    return { records: [], errors: [], organise: reply(done.stored, done.covered) };
  }

  private async createCandidates(ctx: RequestContext, result: AiExecution): Promise<{ records: RecordSummary[]; errors: string[] }> {
    if (!result.candidates.length) return { records: [], errors: [] };
    const reuse = result.reuse;
    let neverSend = false;
    let acrossSheets = 0;
    const rows = await this.db.orm.transaction(async tx => {
      acrossSheets = 0;
      // A reuse reads the source under a share lock, so a change to never-send either came first (and nothing is made) or
      // waits until these candidates exist (and they then inherit it, as every derived record does).
      const sourceQuery = tx.select().from(source).where(and(eq(source.id, result.sourceId), eq(source.workspaceId, ctx.workspace.id)));
      const src = (await (reuse ? sourceQuery.for('share') : sourceQuery))[0];
      const revision = (await tx.select({ id: sourceRevision.id, text: sourceRevision.contentText }).from(sourceRevision)
        .where(and(eq(sourceRevision.id, result.revisionId), eq(sourceRevision.sourceId, result.sourceId))))[0];
      if (!src || !revision) return null;
      // ADR-0018 §6: a never-send source or record never receives a reused result.
      if (reuse && result.recordIds.length) await tx.select({ id: record.id }).from(record).where(inArray(record.id, result.recordIds)).for('share');
      if (reuse && (!src.aiAllowed || (await neverSendRecordIds(tx, result.recordIds)).size)) {
        neverSend = true;
        return null;
      }
      const assistant = await this.assistantActor(tx, ctx, result.provider, result.model);
      const answered = reuse ? `; stored result ${reuse.resultId}, answered ${iso(reuse.madeAt)}` : '';
      // ADR-0025 §3: the map of a file's revision, read once for every candidate (none for a text revision). A passage
      // that runs from one sheet into another cannot be cited: that candidate is dropped and the others are made.
      const maps = await loadRevisionMaps(tx, [revision.id]);
      const map = maps.get(revision.id) ?? null;
      const created: RecordRow[] = [];
      for (const candidate of result.candidates) {
        if (crossesSheets(map, candidate.startChar, candidate.endChar)) {
          acrossSheets++;
          continue;
        }
        created.push(await insertAiCandidate(tx, ctx, {
          assistant, kind: candidate.kind, title: candidate.title, body: candidate.body, aiAllowed: src.aiAllowed,
          evidence: [{
            sourceId: src.id, revisionId: revision.id, revisionText: revision.text, startChar: candidate.startChar, endChar: candidate.endChar,
            role: 'primary',
          }],
          note: `AI extraction, preview ${result.previewId} (${result.provider} ${result.model}${answered})`,
          auditDetails: {
            previewId: result.previewId, provider: result.provider, model: result.model,
            ...(reuse ? { reusedResultId: reuse.resultId, answeredAt: iso(reuse.madeAt) } : {}),
          },
        }, maps));
      }
      return created;
    });
    if (neverSend) {
      return { records: [], errors: ['The source or a selected record was marked never send to AI; no candidates were made from the stored result.'] };
    }
    if (!rows) return { records: [], errors: ['The source or its revision was deleted while the provider answered; no candidates were stored.'] };
    const errors = acrossSheets
      ? [`${acrossSheets === 1 ? 'A candidate was' : `${acrossSheets} candidates were`} dropped: a quoted passage ran from one sheet into another, and a citation stays inside one sheet.`]
      : [];
    return { records: await toSummaries(this.db.orm, rows), errors };
  }

  private async assistantActor(tx: Exec, ctx: RequestContext, provider: AiProviderName, model: string): Promise<ActorRow> {
    return aiAssistantActor(tx, ctx, provider, model);
  }
}

/** One AI candidate (insertAiCandidate): what it says, the AI actor that states it, and where it points. */
export interface AiCandidateInput {
  /** The ai_assistant actor of the provider and model that answered. It states the candidate; it never holds authority. */
  assistant: Pick<ActorRow, 'id' | 'kind'>;
  kind: RecordKind;
  title: string;
  body: string;
  /** Permissions pass down: false when any source the evidence cites is never send to AI now (read under a lock). */
  aiAllowed: boolean;
  /** Each span in an immutable revision; the first is normally the primary evidence. */
  evidence: Array<{
    sourceId: string; revisionId: string; revisionText: string; startChar: number; endChar: number; role: 'primary' | 'supporting';
  }>;
  /** The first version's note: ids, names and keys, never source text. */
  note: string;
  /** Added to the `record.created` audit event: ids, names and keys, never text. */
  auditDetails: Record<string, unknown>;
}

/**
 * The one path every AI candidate takes (ADR-0007; ADR-0020 §5): the candidates of finding decisions and the proposals of
 * Ask POII that a person proposes. A candidate, never confirmed: stated by the AI actor of the provider and model
 * (`statedRole` `assistant`, `statementMode` `ai_extracted`), created by the person whose request made it. No approval is
 * written here or anywhere an AI answer reaches; a person with authority confirms it later, elsewhere.
 *
 * ADR-0025 §3: a passage of a file names its place (`locator.place`), worked out from its revision's map as every
 * citation's is (records.service), never taken from the model; one that runs from one sheet into another is
 * `400 invalid_span`, from an AI as from a person. `maps` are the maps of the evidence's file revisions when the caller
 * has read them already (loadRevisionMaps); otherwise they are read here. A text revision has no map, and its locator
 * is unchanged.
 */
export async function insertAiCandidate(
  tx: Exec, ctx: RequestContext, input: AiCandidateInput, maps?: ReadonlyMap<string, readonly MapPart[]>,
): Promise<RecordRow> {
  if (input.assistant.kind !== 'ai_assistant') throw new AppError(500, 'internal', 'An AI candidate is stated by an ai_assistant actor');
  if (!input.evidence.length) throw new AppError(500, 'internal', 'An AI candidate cites at least one passage');
  const recordId = newId();
  const fileMaps = maps ?? await loadRevisionMaps(tx, input.evidence.map(e => e.revisionId));
  // Locators first: a span outside its revision, or from one sheet into another, is refused before anything is written.
  const evidence = input.evidence.map(e => {
    const locator = computeLocator(e.revisionText, e.revisionId, e.startChar, e.endChar);
    const map = fileMaps.get(e.revisionId);
    if (map) {
      if (crossesSheets(map, locator.startChar, locator.endChar)) {
        throw badRequest('invalid_span', 'A passage may not run from one sheet into another: cite each sheet on its own', {
          startChar: locator.startChar, endChar: locator.endChar,
        });
      }
      const place = placeOf(map, e.revisionText, locator.startChar, locator.endChar);
      if (place) locator.place = place;
    }
    return {
      id: newId(), recordId, sourceId: e.sourceId, originalSourceId: e.sourceId, revisionId: e.revisionId,
      locator, role: e.role, anchorResult: 'exact' as const,
    };
  });
  const row = (await tx.insert(record).values({
    id: recordId, workspaceId: ctx.workspace.id, kind: input.kind, title: input.title, body: input.body,
    reviewState: 'candidate', lifecycleStatus: 'unknown', statedByActorId: input.assistant.id, statedRole: 'assistant',
    statementMode: 'ai_extracted', aiAllowed: input.aiAllowed, versionNo: 1, createdByActorId: ctx.actor.id,
  }).returning())[0]!;
  await tx.insert(recordEvidence).values(evidence);
  await appendVersion(tx, row, 'create', ctx.actor.id, input.note);
  await audit(tx, ctx, 'record.created', 'record', recordId, {
    kind: input.kind, evidenceCount: evidence.length, statementMode: 'ai_extracted', ...input.auditDetails,
  });
  return row;
}

/**
 * The ai_assistant actor for this provider and model, created on first use. Never holds authority. It states the
 * candidates of finding decisions and writes the answers of Ask POII (ADR-0020 §1).
 */
export async function aiAssistantActor(tx: Exec, ctx: RequestContext, provider: AiProviderName, model: string): Promise<ActorRow> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.ai.actor:${ctx.workspace.id}`}))`);
  const existing = (await tx.select().from(actor).where(and(
    eq(actor.workspaceId, ctx.workspace.id), eq(actor.kind, 'ai_assistant'),
    sql`${actor.details}->>'aiProvider' = ${provider}`, sql`${actor.details}->>'aiModel' = ${model}`,
  )).orderBy(actor.createdAt).limit(1))[0];
  if (existing) return existing;
  const created = (await tx.insert(actor).values({
    id: newId(), workspaceId: ctx.workspace.id, kind: 'ai_assistant', displayName: `${PROVIDER_LABEL[provider]} ${model}`, authority: null,
    details: { aiProvider: provider, aiModel: model, createdBy: 'ai-execution' },
  }).returning())[0]!;
  await audit(tx, ctx, 'actor.created', 'actor', created.id, { kind: 'ai_assistant', aiProvider: provider, aiModel: model });
  return created;
}
