// The Reader's context in one call (owner's page budget, 21 Dec 2026: at most 6 calls in 2 rounds and 150 KB a page).
// Beside the text and its marks (`GET /v1/sources/:id/reading/page`), the Reader made 10 to 18 calls in up to five rounds:
// the filing, then what else is filed there; the labels; every current decision (to mark what was replaced, to offer
// what a decision replaces, and three for the pane); the open questions and the week's changes (three of each for the
// pane); the suggestions, then every actor to name who made them; and the open mark's record, the record a passage is
// added to, the label choices, a search and the Details' parts when asked. `GET /v1/sources/:id/reader` reads them at
// once on the server and sends only what the Reader shows.
import { Controller, Get, Headers, Inject, Optional, Param, Query } from '@nestjs/common';
import {
  AI_CONTEXT_HEADER, BrowseQuery, ChangesQuery, LINK_FIND_TITLES, ListAssignmentsQuery, ListSourcesQuery, ListLabelsQuery, ListLinksQuery, ListRecordsQuery, ListSuggestionsQuery, ReaderQuery,
  RecognitionQuery,
  REPLACE_FOUND, REPLACE_SHOWN, SearchQuery,
  type CurrentDecision, type PartProblem, type ReaderContextResponse, type RecordDetail, type RecordSummary, type ReplacedByEntry, type SourceDetail, type SourceFiling,
} from '@poii/contracts';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { aiContextRequested, aiNotAllowed } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { AppError } from '../../common/errors.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { parse } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { actor, record as recordTable, recordEvidence, sourceRevision } from '../../db/schema/index.js';
import { savedChatOf } from '../connector/capture-reader.js';
import { CaptureService } from '../connector/capture.service.js';
import { IdentityService } from '../identity/identity.service.js';
import { excerptOf, LabelsService } from '../labels/labels.service.js';
import { SuggestionsService } from '../labels/suggestions.service.js';
import { OrganiseService } from '../organise/organise.service.js';
import { RecordsService } from '../records/records.service.js';
import { SearchService } from '../search/search.service.js';
import { ViewsService, type DecisionsPage } from '../views/views.service.js';
import { LinksService } from './links.service.js';
import { RecognitionService } from './recognition.service.js';
import { SourcesService } from './sources.service.js';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** The open questions read for the pane (as many as the Reader read itself), and the week's changes. */
const QUESTIONS_READ = 50;
const CHANGES_READ = 30;
/** The label pick-list: the most used, with their broader topics (lib/labelling LABEL_CHOICES); and the source's own labels. */
const LABELS_READ = 100;
const ASSIGNMENTS_READ = 500;
const SUGGESTIONS_READ = 100;
/** How many labelled and suggested passages come with their words: the first ones in the text, the version read first. */
const PASSAGES_QUOTED = 100;
/** The confirmed records "Write a record" may say it replaces, as the Reader read them. */
const REPLACEABLE_READ = 200;

/** What a part's own endpoint would have answered, for a part that failed: the rest of the page still loads. */
function problemOf(error: unknown): PartProblem {
  if (error instanceof AppError) return { problem: { status: error.status, error: error.code, message: error.message } };
  throw error;
}
export const orProblem = <T>(work: Promise<T>): Promise<T | PartProblem> => work.catch(problemOf);

/**
 * What the decisions in force replaced, by id: each record a decision's chain replaced, and the one its approval names,
 * with the first decision that took its place. (A decision confirmed "as replacing" an earlier one names it in its
 * approval, not as its predecessor, so the record itself does not say it was replaced.)
 */
export function replacedByOf(current: readonly CurrentDecision[]): ReplacedByEntry[] {
  const out = new Map<string, ReplacedByEntry>();
  for (const d of current) {
    const by = { id: d.record.id, title: d.record.title };
    for (const r of d.replaced) if (!out.has(r.id)) out.set(r.id, { recordId: r.id, by });
    const named = d.approval?.antecedentRecordId;
    if (named && named !== d.record.id && !out.has(named)) out.set(named, { recordId: named, by });
  }
  return [...out.values()];
}

/** The decisions a record may replace (lib/replacing.ts `replaceChoices`): with words, those whose title holds each. */
export function replaceChoicesOf(current: readonly CurrentDecision[], recordId: string, query = ''): { total: number; shown: CurrentDecision[] } {
  const others = current.filter(d => d.record.id !== recordId);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { total: others.length, shown: others.slice(0, REPLACE_SHOWN) };
  return { total: others.length, shown: others.filter(d => words.every(w => d.record.title.toLowerCase().includes(w))).slice(0, REPLACE_FOUND) };
}

/** Where the Reader says the source is read (the web app's lib/files.ts `readingPlace`): its home project's folder or project. */
function placeOf(filing: SourceFiling): { folderId: string } | { projectId: string } | null {
  const project = filing.projects.find(p => p.isHome) ?? filing.projects[0];
  const folder = (project ? filing.folders.find(f => f.projectId === project.id) : undefined) ?? (project ? undefined : filing.folders[0]);
  if (folder) return { folderId: folder.id };
  return project ? { projectId: project.id } : null;
}

@Controller('v1/sources')
export class ReaderController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(OrganiseService) private readonly organise: OrganiseService,
    @Inject(LabelsService) private readonly labels: LabelsService,
    @Inject(SuggestionsService) private readonly suggestions: SuggestionsService,
    @Inject(ViewsService) private readonly views: ViewsService,
    @Inject(RecordsService) private readonly records: RecordsService,
    @Inject(SearchService) private readonly search: SearchService,
    @Inject(IdentityService) private readonly identity: IdentityService,
    @Inject(LinksService) private readonly links: LinksService,
    @Inject(RecognitionService) private readonly recognition: RecognitionService,
    /** There only while saving chats is on (ADR-0026). */
    @Optional() @Inject(CaptureService) private readonly capture?: CaptureService,
  ) {}

  @Get(':id/reader')
  async reader(
    @Ctx() ctx: RequestContext, @Param('id') rawId: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
  ): Promise<ReaderContextResponse> {
    requireCapability(ctx.actor, 'read');
    if (aiContextRequested(aiContext)) throw aiNotAllowed('The Reader is a person\'s page; an AI client reads the source itself', {});
    const id = parseId(rawId);
    const q = parse(ReaderQuery, query);
    const details = q.details === '1';
    // The filing first: it says the source exists (404 otherwise), and where the Reader shows what else is filed.
    const filing = await this.organise.sourceFiling(ctx, id);
    // The open mark's record: the mark is one of this source's passages of evidence.
    const markedRecord = q.mark
      ? (await this.db.orm.select({ recordId: recordEvidence.recordId }).from(recordEvidence).innerJoin(recordTable, eq(recordTable.id, recordEvidence.recordId))
        .where(and(eq(recordEvidence.id, q.mark), eq(recordTable.workspaceId, ctx.workspace.id))))[0]?.recordId
      : undefined;
    const place = placeOf(filing);
    const weekAgo = new Date(Date.now() - WEEK_MS).toISOString();
    const [links, recognition, nearby, assignments, suggested, current, questions, changes, record, labels, found, addTo, source, quoting, confirmed, everyone, byTitle, byText, linkTo, savedChat] = await Promise.all([
      this.links.forSource(ctx, id, parse(ListLinksQuery, {}), false).then(r => r.items),
      orProblem(this.recognition.recognise(ctx, id, parse(RecognitionQuery, { revisionId: q.revisionId }), false)),
      place ? this.organise.browse(ctx, parse(BrowseQuery, { ...place, limit: q.nearby }), false).then(({ withheld: _w, ...view }) => view) : null,
      this.labels.assignments(ctx, parse(ListAssignmentsQuery, { sourceId: id, limit: ASSIGNMENTS_READ }), false),
      this.suggestions.list(ctx, parse(ListSuggestionsQuery, { sourceId: id, limit: SUGGESTIONS_READ }), false),
      Promise.all([
        this.views.currentDecisionsPage(ctx, false, { limit: q.pictureShown }) as Promise<DecisionsPage<CurrentDecision>>,
        this.views.replacedBy(ctx, { sourceId: id }),
        markedRecord ? this.views.currentDecisionsAmong(ctx, [markedRecord]) : null,
        markedRecord ? this.views.replaceChoices(ctx, markedRecord, q.replace ?? '') : null,
      ]).then(([page, replacedBy, own, replaceChoices]) => ({
        total: page.total, shown: page.items, replacedBy, own: own?.among[0] ?? null, replaceChoices,
      })),
      this.records.list(ctx, parse(ListRecordsQuery, { kind: 'question', limit: QUESTIONS_READ }), false) as Promise<RecordSummary[]>,
      this.views.changes(ctx, parse(ChangesQuery, { since: weekAgo, limit: CHANGES_READ }), false),
      markedRecord ? orProblem(this.records.get(ctx, markedRecord, false) as Promise<RecordDetail>) : null,
      q.labels === '1' || details ? this.labels.list(ctx, parse(ListLabelsQuery, { limit: LABELS_READ, order: 'used', include: ['ancestors'] })) : null,
      q.find ? orProblem(this.search.search(ctx, parse(SearchQuery, { q: q.find, limit: 30 }), false)) : null,
      q.addTo ? orProblem(this.records.get(ctx, q.addTo, false) as Promise<RecordDetail>) : null,
      details ? this.sources.get(ctx, id, false) : null,
      details ? (this.sources.records(ctx, id, false) as Promise<RecordSummary[]>) : null,
      details ? (this.records.list(ctx, parse(ListRecordsQuery, { reviewState: 'confirmed', limit: REPLACEABLE_READ }), false) as Promise<RecordSummary[]>) : null,
      details ? this.identity.listActors(ctx) : null,
      q.linkq && !q.linkTo ? this.sources.list(ctx, parse(ListSourcesQuery, { archived: 'all', title: q.linkq, limit: LINK_FIND_TITLES })) : null,
      q.linkq && !q.linkTo ? orProblem(this.search.search(ctx, parse(SearchQuery, { q: q.linkq, limit: 20 }), false)) : null,
      q.linkTo ? this.sources.list(ctx, parse(ListSourcesQuery, { archived: 'all', ids: q.linkTo })).then(r => r[0] ?? null) : null,
      savedChatOf(this.db.orm, ctx.workspace.id, id, !!this.capture),
    ]);
    const { withheld: _w, ...suggestions } = suggested;

    // The names of who made, asked for and decided each suggestion, and who brought in each version (Details).
    const named = new Set<string>();
    for (const s of suggestions.items) for (const a of [s.madeByActorId, s.requestedByActorId, s.decidedByActorId]) if (a) named.add(a);
    for (const r of source?.revisions ?? []) if (r.createdByActorId) named.add(r.createdByActorId);
    const actors = named.size
      ? await this.db.orm.select({ id: actor.id, displayName: actor.displayName }).from(actor)
        .where(and(eq(actor.workspaceId, ctx.workspace.id), inArray(actor.id, [...named])))
      : [];

    const passageWords = await this.passageWords(id, q.revisionId, [
      ...assignments.items.filter(a => a.target === 'passage' && a.state === 'confirmed'), ...suggestions.items.filter(s => s.target === 'passage'),
    ]);

    const selectedId = markedRecord;
    const open = questions.filter(r => r.reviewState !== 'rejected' && !(r.reviewState === 'confirmed' && r.supersededByReviewState === 'confirmed'));
    const seen = new Set<string>();
    const perRecord = changes.filter(c => (seen.has(c.record.id) ? false : (seen.add(c.record.id), true)));
    return {
      filing,
      links,
      recognition,
      nearby,
      assignments: assignments.items,
      suggestions,
      passageWords,
      actors,
      decisions: {
        total: current.total,
        shown: current.shown,
        replacedBy: current.replacedBy,
        selected: selectedId ? current.own : null,
        replaceChoices: selectedId ? current.replaceChoices : null,
      },
      openQuestions: { total: open.length, shown: open.slice(0, q.pictureShown) },
      changed: { records: perRecord.length, latest: perRecord.slice(0, q.pictureShown) },
      record,
      labels,
      found,
      addTo,
      details: source && quoting && confirmed && everyone
        ? {
          ...detailsSource(source, q),
          quoting,
          replaceable: confirmed.filter(r => !r.supersededByRecordId).map(r => ({ id: r.id, title: r.title, kind: r.kind })),
          actors: everyone,
        }
        : null,
      linkFind: byTitle && byText ? { byTitle, byText } : null,
      linkTo,
      savedChat,
    };
  }

  /**
   * The words of labelled and suggested passages, so the Reader can quote them without the whole text: those in the
   * version read or the newest one, each once. Offsets count UTF-16 code units, so they are cut here, not in the database.
   */
  private async passageWords(
    sourceId: string, revisionId: string | undefined, passages: ReadonlyArray<{ revisionId: string | null; startChar: number | null; endChar: number | null }>,
  ): Promise<ReaderContextResponse['passageWords']> {
    if (!passages.some(p => p.revisionId)) return [];
    const newest = (await this.db.orm.select({ id: sourceRevision.id }).from(sourceRevision).where(eq(sourceRevision.sourceId, sourceId))
      .orderBy(desc(sourceRevision.revisionNo)).limit(1))[0]?.id;
    const wanted = new Map<string, { revisionId: string; startChar: number; endChar: number }>();
    for (const { revisionId: r, startChar, endChar } of passages) {
      if (r && startChar !== null && endChar !== null && (r === newest || r === revisionId)) wanted.set(`${r}:${startChar}:${endChar}`, { revisionId: r, startChar, endChar });
    }
    if (!wanted.size) return [];
    const quoted = [...wanted.values()]
      .sort((a, b) => Number(b.revisionId === (revisionId ?? newest)) - Number(a.revisionId === (revisionId ?? newest)) || a.startChar - b.startChar || a.endChar - b.endChar)
      .slice(0, PASSAGES_QUOTED);
    const texts = new Map((await this.db.orm.select({ id: sourceRevision.id, text: sourceRevision.contentText }).from(sourceRevision)
      .where(and(eq(sourceRevision.sourceId, sourceId), inArray(sourceRevision.id, [...new Set(quoted.map(w => w.revisionId))])))).map(r => [r.id, r.text]));
    return quoted.flatMap(w => {
      const text = texts.get(w.revisionId);
      return text === undefined ? [] : [{ ...w, text: excerptOf(text, w.startChar, w.endChar) }];
    });
  }
}

/** Details' source: without the newest version's text when the Reader asked so (`text=0`), which it never shows whole. */
export function detailsSource(source: SourceDetail, q: Pick<ReaderQuery, 'text'>): { source: SourceDetail; textLeftOut: boolean } {
  const leave = q.text === '0';
  return leave ? { source: { ...source, currentRevision: { ...source.currentRevision, contentText: '' } }, textLeftOut: true } : { source, textLeftOut: false };
}
