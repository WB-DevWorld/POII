// Home in one call (owner's page budget, 21 Dec 2026: at most 6 calls in 2 rounds and 150 KB a page). Home read nine
// lists itself, two of them only to count (every record waiting for review, every current decision: about 220 KB
// between them on a full workspace). `GET /v1/home` answers what Home shows, read at once on the server.
import { Controller, Get, Headers, Inject, Query } from '@nestjs/common';
import {
  AI_CONTEXT_HEADER, BrowseQuery, ChangesQuery, HomeQuery, ListChatsQuery, ListRecordsQuery, ListSuggestionsQuery, RecentQuery,
  type HomeResponse, type RecordSummary,
} from '@poii/contracts';
import { aiContextRequested, aiNotAllowed } from '../../ai/disclosure.js';
import { can, requireCapability, roleOf } from '../../authorization/authorization.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { DB, SETTINGS } from '../../common/tokens.js';
import { parse } from '../../common/util.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { AiService } from '../ai/ai.service.js';
import { ChatsService } from '../chats/chats.service.js';
import { IdentityService } from '../identity/identity.service.js';
import { ImportLibraryService } from '../import-library/import-library.service.js';
import { SuggestionsService } from '../labels/suggestions.service.js';
import { OrganiseService } from '../organise/organise.service.js';
import { RecordsService } from '../records/records.service.js';
import { ViewsService } from '../views/views.service.js';

/** A first visit's changes: those of the last seven days. */
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

@Controller('v1/home')
export class HomeController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(IdentityService) private readonly identity: IdentityService,
    @Inject(OrganiseService) private readonly organise: OrganiseService,
    @Inject(ViewsService) private readonly views: ViewsService,
    @Inject(ChatsService) private readonly chats: ChatsService,
    @Inject(ImportLibraryService) private readonly library: ImportLibraryService,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(SuggestionsService) private readonly suggestions: SuggestionsService,
    @Inject(RecordsService) private readonly records: RecordsService,
  ) {}

  @Get()
  async home(@Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined): Promise<HomeResponse> {
    requireCapability(ctx.actor, 'read');
    if (aiContextRequested(aiContext)) throw aiNotAllowed('Home is a person\'s page; an AI client reads the lists themselves', {});
    const q = parse(HomeQuery, query);
    const me = this.identity.me(ctx);
    const mayAsk = me.capabilities.canPropose && me.aiEnabled && can(ctx.actor, 'ai_execute');
    const previousVisitAt = await this.organise.previousVisitAt(ctx);
    const since = previousVisitAt ?? new Date(Date.now() - WEEK_MS).toISOString();
    const person = roleOf(ctx.actor) !== null;
    const workSince = new Date(Date.now() - q.workDays * 24 * 60 * 60 * 1000).toISOString();
    const [browsed, changes, decisionsTotal, chats, importBatches, aiStatus, waiting, opened, work] = await Promise.all([
      this.organise.browse(ctx, parse(BrowseQuery, { limit: previousVisitAt ? q.sinceVisitSourcesLimit : q.sourcesLimit }), false),
      this.views.changes(ctx, parse(ChangesQuery, { since, limit: previousVisitAt ? q.sinceVisitChangesLimit : q.changesLimit }), false),
      this.views.countCurrentDecisions(ctx),
      this.chats.list(ctx, parse(ListChatsQuery, { mine: '1', order: 'last_used', limit: q.chatsLimit }), false),
      me.capabilities.canPropose ? this.library.listBatches(ctx) : null,
      mayAsk ? this.ai.status(ctx) : null,
      this.suggestions.list(ctx, parse(ListSuggestionsQuery, { limit: 1 }), false),
      person ? this.organise.recent(ctx, parse(RecentQuery, { limit: String(q.openedLimit), extent: 'true' })) : null,
      me.capabilities.canPropose ? this.views.changes(ctx, parse(ChangesQuery, { since: workSince, mine: '1', limit: q.workLimit }), false) : null,
    ]);
    const openedRecordIds = new Set((opened?.items ?? []).filter(i => i.kind === 'record').map(i => i.id));
    const candidates = openedRecordIds.size
      ? (await this.records.list(ctx, parse(ListRecordsQuery, { reviewState: 'candidate', limit: 200 }))) as RecordSummary[]
      : [];
    const { withheld: _withheld, ...browse } = browsed;
    // The newest change of each record, newest first, as Home lists them; the first `changedShown` are shown.
    const seen = new Set<string>();
    const perRecord = changes.filter(c => (seen.has(c.record.id) ? false : (seen.add(c.record.id), true)));
    const latest = perRecord.slice(0, q.changedShown);
    const shown = latest.map(c => c.record.id);
    // Of the decisions in force only those Home shows: the changed and the opened ones, and the first stale ones.
    const decisions = await this.views.currentDecisionsAmong(ctx, [...shown, ...openedRecordIds], q.staleLimit);
    const byId = new Map(decisions.among.map(d => [d.record.id, d]));
    const listed = new Set(browse.items.map(i => i.source.id));
    const openedSources = (opened?.items ?? []).filter(i => i.kind !== 'record').map(i => i.id);
    const unknown = [...new Set([...chats.map(c => c.id), ...openedSources])].filter(id => !listed.has(id));
    const filings = unknown.length ? [...(await this.organise.filingOf(this.db.orm, ctx.workspace.id, unknown)).values()] : [];
    return {
      version: this.settings.version,
      previousVisitAt,
      browse,
      changed: { records: perRecord.length, decisions: perRecord.filter(c => c.record.kind === 'decision').length, latest },
      decisions: {
        total: decisionsTotal,
        stale: decisions.stale,
        forChanges: shown.flatMap(id => byId.get(id) ?? []),
      },
      chats,
      chatFilings: filings,
      importBatches,
      aiStatus,
      suggestionsWaiting: waiting.total,
      opened,
      work,
      openedRecords: {
        decided: decisions.among.filter(d => openedRecordIds.has(d.record.id)),
        waiting: candidates.filter(r => openedRecordIds.has(r.id)),
      },
    };
  }
}
