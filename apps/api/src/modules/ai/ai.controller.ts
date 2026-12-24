// #13 AI endpoints (docs/api.md, "AI-assisted extraction"). With the `off` adapter every one answers 503 ai_disabled,
// except the caps and the usage (ADR-0015 §11), which the owner can read and set before AI is switched on, and, since
// ADR-0019, listing and withdrawing consents and "what was sent", since ADR-0022 the caller's own AI allowance, and
// (ADR-0021 §8) the cost of organising, and (ADR-0021 §2) the count of sources with passages not organised yet.
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import {
  AiCapChangeRequest, AiConsentGrantRequest, AiExecuteRequest, AiPreviewRequest, AiRunRequest, AiSetupQuery, ListFoldersQuery, OrganisePendingQuery,
  type AiCapsResponse, type AiSetupResponse,
  type AiConsentDetail, type AiConsentsResponse, type AiConsentView, type AiExecuteResponse, type AiPreviewResponse, type AiSentView,
  type AiOrganiseCostResponse, type AiStatusResponse, type AiUsageResponse, type MyAiAllowanceResponse, type OrganisePending,
  type OrganiseRunEstimate, type OrganiseRunStarted,
} from '@poii/contracts';
import { can, requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, headerValue, type PoiiRequest, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { OrganiseService } from '../organise/organise.service.js';
import { AiAllowanceService } from '../people/ai-allowance.service.js';
import { AiCapsService, CapPasswordRateLimited } from './ai-caps.service.js';
import { AiConsentService } from './ai-consent.service.js';
import { AiService, requireAiExecute } from './ai.service.js';
import { OrganiseRunService } from './organise-run.service.js';

@Controller('v1/ai')
export class AiController {
  constructor(
    @Inject(AiService) private readonly ai: AiService,
    @Inject(AiCapsService) private readonly caps: AiCapsService,
    @Inject(AiConsentService) private readonly consents: AiConsentService,
    @Inject(AiAllowanceService) private readonly allowance: AiAllowanceService,
    @Inject(OrganiseRunService) private readonly runs: OrganiseRunService,
    @Inject(OrganiseService) private readonly organise: OrganiseService,
  ) {}

  @Get('status')
  status(@Ctx() ctx: RequestContext): Promise<AiStatusResponse> {
    requireCapability(ctx.actor, 'read');
    return this.ai.status(ctx);
  }

  /**
   * What a page that asks with AI needs, in one call (AiSetupResponse): the status, the caller's consents and, asked for,
   * the projects and folders. Every part is null with AI off or without `ai_execute`; it never refuses a reader.
   */
  @Get('setup')
  async setup(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<AiSetupResponse> {
    requireCapability(ctx.actor, 'read');
    const { include } = parse(AiSetupQuery, query);
    if (!this.ai.enabled || !can(ctx.actor, 'ai_execute')) return { status: null, consents: null, folders: null };
    const [status, consents, folders, projects] = await Promise.all([
      this.ai.status(ctx),
      this.consents.list(ctx),
      include ? this.organise.listAllFolders(ctx, parse(ListFoldersQuery, {})) : null,
      include ? this.organise.listProjects(ctx) : null,
    ]);
    return { status, consents, folders: folders && projects ? { ...folders, projects } : null };
  }

  /** ADR-0015 §11: every cap in force, stored or from the settings. Answers with AI off too. */
  @Get('caps')
  listCaps(@Ctx() ctx: RequestContext): Promise<AiCapsResponse> {
    requireCapability(ctx.actor, 'read');
    return this.caps.list(ctx);
  }

  /** ADR-0015 §11: sets one cap. The owner only (`manage_caps`), with the password entered again. Answers with AI off too. */
  @Put('caps')
  async changeCap(
    @Ctx() ctx: RequestContext, @Body() body: unknown, @Req() req: PoiiRequest, @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<AiCapsResponse> {
    requireCapability(ctx.actor, 'manage_caps');
    try {
      return await this.caps.change(ctx, parse(AiCapChangeRequest, body), req);
    } catch (error) {
      if (error instanceof CapPasswordRateLimited) res.setHeader('retry-after', String(error.retryAfterSeconds));
      throw error;
    }
  }

  /**
   * ADR-0022: the caller's own AI allowance with their own figures for today, for an approver; `allowance` is null for
   * anyone whose AI does not come from one (the owner, a viewer, a token). Answers with AI off too.
   */
  @Get('allowance')
  myAllowance(@Ctx() ctx: RequestContext): Promise<MyAiAllowanceResponse> {
    requireCapability(ctx.actor, 'read');
    return this.allowance.mine(ctx);
  }

  /** The ledger against the caps in force, today and this month. Answers with AI off too (ADR-0015 §11). */
  @Get('usage')
  usage(@Ctx() ctx: RequestContext): Promise<AiUsageResponse> {
    requireCapability(ctx.actor, 'read');
    return this.ai.usage(ctx);
  }

  /** 201: a stored, expiring, single-use preview. Nothing is sent. */
  @Post('preview')
  preview(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<AiPreviewResponse> {
    requireCapability(ctx.actor, 'propose');
    return this.ai.preview(ctx, parse(AiPreviewRequest, body));
  }

  /** The stored preview with its exact text rebuilt and verified (409 when used, expired, stale or now never-send). */
  @Get('previews/:id')
  getPreview(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<AiPreviewResponse> {
    requireCapability(ctx.actor, 'read');
    return this.ai.getPreview(ctx, parseId(id));
  }

  /**
   * 200: the provider was called (see `outcome`); candidate records were created when it proposed any. `cost` is the
   * reply's cost, its source's running total and what is left today and this month (ADR-0015 §11).
   */
  @Post('execute')
  @HttpCode(200)
  execute(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<AiExecuteResponse> {
    requireAiExecute(ctx.actor);
    return this.ai.execute(ctx, parse(AiExecuteRequest, body));
  }

  /**
   * ADR-0019 §5: 200, preview and execute in one request under the caller's own consent (`consentId`); the reply of
   * execute. 409 consent_required or consent_out_of_scope (with `details.reason`) when the consent does not cover it;
   * nothing is sent then. Stored for Idempotency-Key replay (the reply carries no source text).
   */
  @Post('run')
  @HttpCode(200)
  run(@Ctx() ctx: RequestContext, @Body() body: unknown, @Req() req: PoiiRequest): Promise<AiExecuteResponse> {
    requireAiExecute(ctx.actor);
    return this.ai.run(ctx, parse(AiRunRequest, body), headerValue(req, 'idempotency-key'));
  }

  /**
   * ADR-0021 §2, §3: how many sources of a list (`?from=`, as a run takes it), of one source (`?from=source:<id>`, the
   * Reader's), or of the whole workspace, have passages not organised yet, with the never-send ones and those with
   * nothing new counted apart. Counts only; nothing is sent,
   * created or audited. Capability `read`, checked before the query is read (ADR-0022); answers with AI off.
   */
  @Get('organise/pending')
  organisePending(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<OrganisePending> {
    requireCapability(ctx.actor, 'read');
    return this.runs.pending(ctx, parse(OrganisePendingQuery, query).from);
  }

  /**
   * ADR-0021 §9: 202, starts an organising run (`ai.organise_run`) over a list fixed now, with an Idempotency-Key; its
   * progress and each source's outcome are read from `GET /v1/jobs/:id`, and `POST /v1/jobs/:id/cancel` stops it. The
   * capability (`ai_execute`, then the body) is checked by the service, so that every refusal is audited as the run's.
   */
  @Post('organise/runs')
  @HttpCode(202)
  startOrganiseRun(@Ctx() ctx: RequestContext, @Body() body: unknown, @Req() req: PoiiRequest): Promise<OrganiseRunStarted> {
    return this.runs.start(ctx, body, headerValue(req, 'idempotency-key'));
  }

  /**
   * ADR-0021 §8, §10: what starting this organising run would fix and reserve now (the list, what is left out, the upper
   * estimate, the vocabulary's counts, and its approval's default ceiling and end), for the run's approval form. The same
   * body and checks as starting it; nothing is created, sent or audited.
   */
  @Post('organise/estimate')
  @HttpCode(200)
  estimateOrganiseRun(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<OrganiseRunEstimate> {
    return this.runs.estimateRun(ctx, body);
  }

  /** ADR-0021 §8: the cost of organising per 100 conversations organised, from the ledger. Answers with AI off. */
  @Get('organise/cost')
  organiseCost(@Ctx() ctx: RequestContext): Promise<AiOrganiseCostResponse> {
    return this.runs.cost(ctx);
  }

  /** ADR-0019 §6: what was sent with this preview, rebuilt and shown only when its sha256 matches. Answers with AI off. */
  @Get('sent/:previewId')
  sent(@Ctx() ctx: RequestContext, @Param('previewId') previewId: string): Promise<AiSentView> {
    requireCapability(ctx.actor, 'read');
    return this.ai.sent(ctx, parseId(previewId));
  }

  /** ADR-0019 §9: the caller's consents, or everyone's with `manage_caps`, in force first. Answers with AI off. */
  @Get('consents')
  listConsents(@Ctx() ctx: RequestContext): Promise<AiConsentsResponse> {
    requireCapability(ctx.actor, 'read');
    return this.consents.list(ctx);
  }

  /** One consent and its uses, newest first: the caller's own, or anyone's with `manage_caps`. Answers with AI off. */
  @Get('consents/:id')
  getConsent(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<AiConsentDetail> {
    requireCapability(ctx.actor, 'read');
    return this.consents.get(ctx, parseId(id));
  }

  /**
   * 201: gives a consent (`ai_execute`; `standing` also `manage_caps` and the password entered again). Never stored for
   * Idempotency-Key replay: a standing grant carries the password.
   */
  @Post('consents')
  async grantConsent(
    @Ctx() ctx: RequestContext, @Body() body: unknown, @Req() req: PoiiRequest, @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<AiConsentView> {
    requireAiExecute(ctx.actor);
    try {
      return await this.consents.grant(ctx, parse(AiConsentGrantRequest, body), req);
    } catch (error) {
      if (error instanceof CapPasswordRateLimited) res.setHeader('retry-after', String(error.retryAfterSeconds));
      throw error;
    }
  }

  /** 204: withdraws a consent, the caller's own or (with `manage_caps`) anyone's; also when it has already ended. AI off too. */
  @Delete('consents/:id')
  @HttpCode(204)
  async withdrawConsent(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    await this.consents.withdraw(ctx, parseId(id));
  }
}
