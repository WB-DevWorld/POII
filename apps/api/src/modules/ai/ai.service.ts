// #13 AI: HTTP-facing service for AI-assisted candidate extraction (ADR-0007, BUILD-BASELINE §4.2).
// The port does disclosure, caps and the provider call; this service turns returned candidates into
// candidate records (statementMode ai_extracted, stated by the AI actor for provider and model) and never
// confirms anything. Nothing in a provider answer can reach review state, approvals or other records.
// ADR-0019: `run` sends under the caller's own consent in one request; candidates are made exactly as for execute, stated
// by the AI actor whichever person's consent sent the request (the consent is on the call, never on the record).
// "What was sent" (`sent`) is rebuilt from the stored preview and answers with AI off.
import { Inject, Injectable } from '@nestjs/common';
import type {
  AiExecuteRequest, AiExecuteResponse, AiPreviewRequest, AiPreviewResponse, AiRunRequest, AiSentView, AiStatusResponse, AiUsageResponse,
  RecordSummary,
} from '@poii/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { audit } from '../../common/audit.js';
import type { RequestContext } from '../../common/request-context.js';
import { AI_EXECUTION_PORT, DB, SETTINGS } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import { requireCapability, type AuthorizableActor } from '../../authorization/authorization.js';
import { capsInForce, ledgerUsage } from '../../ai/caps.js';
import { sentView } from '../../ai/disclosure-sent.js';
import { runPreviewId } from '../../ai/execution.js';
import { microToUsd } from '../../ai/pricing.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { actor, record, recordEvidence, source, sourceRevision } from '../../db/schema/index.js';
import type { ActorRow, Exec, RecordRow } from '../../db/types.js';
import { computeLocator } from '../../domain/locator.js';
import type { AiCapLeft, AiExecution, AiExecutionPort, AiProviderName } from '../../ports/ai-execution.js';
import { appendVersion, toSummaries } from '../records/records.repository.js';

type PreviewInput = z.output<typeof AiPreviewRequest>;
type ExecuteInput = z.output<typeof AiExecuteRequest>;
type RunInput = z.output<typeof AiRunRequest>;

const PROVIDER_LABEL: Record<AiProviderName, string> = { anthropic: 'Anthropic', openai: 'OpenAI' };

const capLeft = (left: AiCapLeft) => ({ ...left, resetsAt: left.resetsAt.toISOString() });

/** Executing spends provider budget: the `ai_execute` capability (authorization.ts) belongs to the owner's role only (ADR-0016); tokens may preview, never spend. */
export function requireAiExecute(who: AuthorizableActor): void {
  requireCapability(who, 'ai_execute');
}

@Injectable()
export class AiService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(AI_EXECUTION_PORT) private readonly ai: AiExecutionPort,
  ) {}

  /** The configuration, with the caps in force for this workspace (ADR-0015 §11: stored by the owner, or the settings). */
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
    // ADR-0018 §3: the top tier only when a person who may spend chooses it (`ai_execute`; the owner today).
    if (input.tier === 'top') requireAiExecute(ctx.actor);
    const preview = await this.ai.preview(ctx, input);
    return { ...preview, expiresAt: iso(preview.expiresAt) };
  }

  async getPreview(ctx: RequestContext, previewId: string): Promise<AiPreviewResponse> {
    requireCapability(ctx.actor, 'read');
    const preview = await this.ai.getPreview(ctx, previewId);
    return { ...preview, expiresAt: iso(preview.expiresAt) };
  }

  async execute(ctx: RequestContext, input: ExecuteInput): Promise<AiExecuteResponse> {
    requireAiExecute(ctx.actor);
    return this.reply(ctx, await this.ai.execute(ctx, input.previewId));
  }

  /**
   * ADR-0019 §5: preview and execute in one request under the caller's own consent. With an Idempotency-Key the preview's
   * id comes from it, so a retry while the first is on its way is refused (409 preview_used) and never sends twice.
   */
  async run(ctx: RequestContext, input: RunInput, idempotencyKey: string | undefined): Promise<AiExecuteResponse> {
    requireAiExecute(ctx.actor);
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
    const { records, errors } = await this.createCandidates(ctx, result);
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
    };
  }

  private async createCandidates(ctx: RequestContext, result: AiExecution): Promise<{ records: RecordSummary[]; errors: string[] }> {
    if (!result.candidates.length) return { records: [], errors: [] };
    const rows = await this.db.orm.transaction(async tx => {
      const src = (await tx.select().from(source).where(and(eq(source.id, result.sourceId), eq(source.workspaceId, ctx.workspace.id))))[0];
      const revision = (await tx.select({ id: sourceRevision.id, text: sourceRevision.contentText }).from(sourceRevision)
        .where(and(eq(sourceRevision.id, result.revisionId), eq(sourceRevision.sourceId, result.sourceId))))[0];
      if (!src || !revision) return null;
      const assistant = await this.assistantActor(tx, ctx, result.provider, result.model);
      const created: RecordRow[] = [];
      for (const candidate of result.candidates) {
        const recordId = newId();
        const locator = computeLocator(revision.text, revision.id, candidate.startChar, candidate.endChar);
        const row = (await tx.insert(record).values({
          id: recordId, workspaceId: ctx.workspace.id, kind: candidate.kind, title: candidate.title, body: candidate.body,
          reviewState: 'candidate', lifecycleStatus: 'unknown', statedByActorId: assistant.id, statedRole: 'assistant',
          statementMode: 'ai_extracted', aiAllowed: src.aiAllowed, versionNo: 1, createdByActorId: ctx.actor.id,
        }).returning())[0]!;
        await tx.insert(recordEvidence).values({
          id: newId(), recordId, sourceId: src.id, originalSourceId: src.id, revisionId: revision.id, locator, role: 'primary', anchorResult: 'exact',
        });
        await appendVersion(tx, row, 'create', ctx.actor.id, `AI extraction, preview ${result.previewId} (${result.provider} ${result.model})`);
        await audit(tx, ctx, 'record.created', 'record', recordId, {
          kind: candidate.kind, evidenceCount: 1, statementMode: 'ai_extracted', previewId: result.previewId, provider: result.provider, model: result.model,
        });
        created.push(row);
      }
      return created;
    });
    if (!rows) return { records: [], errors: ['The source or its revision was deleted while the provider answered; no candidates were stored.'] };
    return { records: await toSummaries(this.db.orm, rows), errors: [] };
  }

  /** The ai_assistant actor for this provider and model, created on first use. Never holds authority. */
  private async assistantActor(tx: Exec, ctx: RequestContext, provider: AiProviderName, model: string): Promise<ActorRow> {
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
}
