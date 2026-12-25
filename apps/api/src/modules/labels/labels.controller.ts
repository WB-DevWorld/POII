// Labels, assignments and rules (ADR-0015 §6).
import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Patch, Post, Query, Res } from '@nestjs/common';
import {
  AI_CONTEXT_HEADER, CreateAssignmentRequest, CreateLabelRequest, CreateRuleRequest, DecideAssignmentRequest, DecideSuggestionRequest,
  DecideSuggestionsRequest, ListAssignmentsQuery, ListLabelsQuery, ListSuggestionsQuery, MergeLabelRequest, UpdateLabelRequest, UpdateRuleRequest,
  WITHHELD_HEADER,
  type AssignmentView, type DecideSuggestionsResponse, type LabelView, type RuleRunResponse, type RuleUndoResponse, type RuleView,
  type SuggestionView, type SuggestionsResponse,
} from '@poii/contracts';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { LongDatabaseWork } from '../../common/long-database-work.js';
import { parseId } from '../../common/params.js';
import { Ctx, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { LabelsService } from './labels.service.js';
import { RulesService } from './rules.service.js';
import { SuggestionsService } from './suggestions.service.js';

@Controller('v1/labels')
export class LabelsController {
  constructor(@Inject(LabelsService) private readonly labels: LabelsService) {}

  /** The topic tree as SKOS, in Turtle. */
  @Get('topics.ttl')
  async skos(@Ctx() ctx: RequestContext, @Res({ passthrough: true }) res: PoiiResponse): Promise<string> {
    const body = await this.labels.topicsSkos(ctx);
    res.setHeader('content-type', 'text/turtle; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="poii-topics.ttl"');
    return body;
  }

  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<LabelView[]> {
    return this.labels.list(ctx, parse(ListLabelsQuery, query));
  }

  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<LabelView> {
    return this.labels.get(ctx, parseId(id));
  }

  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<LabelView> {
    requireCapability(ctx.actor, 'propose');
    return this.labels.create(ctx, parse(CreateLabelRequest, body));
  }

  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<LabelView> {
    requireCapability(ctx.actor, 'propose');
    return this.labels.update(ctx, parseId(id), parse(UpdateLabelRequest, body));
  }

  /** Merges this label into another of the same kind; returns the label it went into. */
  @Post(':id/merge')
  @HttpCode(200)
  merge(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<LabelView> {
    requireCapability(ctx.actor, 'manage_organising');
    return this.labels.merge(ctx, parseId(id), parse(MergeLabelRequest, body).into);
  }
}

@Controller('v1/assignments')
export class AssignmentsController {
  constructor(@Inject(LabelsService) private readonly labels: LabelsService) {}

  /** #18: in AI context, assignments on never-send sources and records are left out and counted in X-POII-Withheld. */
  @Get()
  async list(
    @Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<AssignmentView[]> {
    const ai = aiContextRequested(aiContext);
    const { items, withheld } = await this.labels.assignments(ctx, parse(ListAssignmentsQuery, query), ai);
    if (ai) res.setHeader(WITHHELD_HEADER, String(withheld));
    return items;
  }

  /** 201 when attached or suggested; 200 when it was already there (or a suggestion was confirmed). */
  @Post()
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse): Promise<AssignmentView> {
    requireCapability(ctx.actor, 'propose');
    const { view, created } = await this.labels.assign(ctx, parse(CreateAssignmentRequest, body));
    res.status(created ? 201 : 200);
    return view;
  }

  @Patch(':id')
  decide(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<AssignmentView> {
    requireCapability(ctx.actor, 'confirm');
    return this.labels.decide(ctx, parseId(id), parse(DecideAssignmentRequest, body));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    await this.labels.unassign(ctx, parseId(id));
  }
}

@Controller('v1/rules')
export class RulesController {
  constructor(@Inject(RulesService) private readonly rules: RulesService) {}

  @Get()
  list(@Ctx() ctx: RequestContext): Promise<RuleView[]> {
    return this.rules.list(ctx);
  }

  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<RuleView> {
    return this.rules.get(ctx, parseId(id));
  }

  /** 201. The rule applies at once to every source it matches. */
  @Post()
  @LongDatabaseWork()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<RuleRunResponse> {
    requireCapability(ctx.actor, 'manage_organising');
    return this.rules.create(ctx, parse(CreateRuleRequest, body));
  }

  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<RuleView> {
    requireCapability(ctx.actor, 'manage_organising');
    return this.rules.update(ctx, parseId(id), parse(UpdateRuleRequest, body));
  }

  @Post(':id/run')
  @LongDatabaseWork()
  @HttpCode(200)
  run(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<RuleRunResponse> {
    return this.rules.run(ctx, parseId(id));
  }

  @Post(':id/undo')
  @LongDatabaseWork()
  @HttpCode(200)
  undo(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<RuleUndoResponse> {
    return this.rules.undo(ctx, parseId(id));
  }

  /** Undoes the rule, then removes it. */
  @Delete(':id')
  @LongDatabaseWork()
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    await this.rules.remove(ctx, parseId(id));
  }
}

/**
 * Organising suggestions (ADR-0021): labels, new labels and filings waiting for a person with authority. Deciding
 * checks `confirm` before reading the body, so a viewer, a token or a connected assistant gets 403 whatever it sends.
 */
@Controller('v1/suggestions')
export class SuggestionsController {
  constructor(@Inject(SuggestionsService) private readonly suggestions: SuggestionsService) {}

  /** #18: in AI context, suggestions on never-send sources and records are left out and counted in X-POII-Withheld. */
  @Get()
  async list(
    @Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<SuggestionsResponse> {
    const ai = aiContextRequested(aiContext);
    const q = parse(ListSuggestionsQuery, query);
    const { withheld, ...page } = await this.suggestions.list(ctx, q, ai);
    if (ai) res.setHeader(WITHHELD_HEADER, String(withheld));
    return q.include === 'actors' ? { ...page, actors: await this.suggestions.namedActors(ctx, page.items) } : page;
  }

  /** Up to 200 decisions, each on its own; one result per decision. */
  @Post('decide')
  @HttpCode(200)
  decideMany(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<DecideSuggestionsResponse> {
    requireCapability(ctx.actor, 'confirm');
    return this.suggestions.decideMany(ctx, parse(DecideSuggestionsRequest, body).decisions);
  }

  /** Decides one new label or filing. */
  @Patch(':id')
  decide(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<SuggestionView> {
    requireCapability(ctx.actor, 'confirm');
    return this.suggestions.decide(ctx, parseId(id), parse(DecideSuggestionRequest, body).state);
  }
}
