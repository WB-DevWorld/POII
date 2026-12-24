import type { Metadata } from 'next';
import { Fragment } from 'react';
import {
  recordKinds, type ActorView, type AssignmentView, type BrowseResponse, type LabelView, type LinkView,
  type PartProblem, type ReaderContextResponse, type ReadingBlock, type ReadingMark, type ReadingView, type RecognitionView, type RecordDetail, type RecordSummary,
  type SearchResponse, type SourceDetail, type SourceFiling, type SuggestionsResponse,
} from '@poii/contracts';
import { addEvidenceAction, confirmRecordAction, createRecordAction, markPassageAction, rejectRecordAction, setStatusAction } from '@/app/actions';
import { DraftForm } from '@/app/offline/DraftForm';
import { OfflineMark } from '@/app/offline/OfflineMark';
import { labelPassageAction } from '@/app/labels/actions';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { aiPageHref } from '@/app/ai/logic';
import { AddEvidenceForm } from '@/components/AddEvidenceForm';
import { CodeTag } from '@/components/Badges';
import { CandidateForm, CandidateTitle } from '@/components/CandidateForm';
import { Icon } from '@/components/Icon';
import { FileFacts, FileState, FileTechnical, FileText } from '@/components/FileParts';
import { PageNotice } from '@/components/PageNotice';
import { ReaderDetails } from '@/components/ReaderDetails';
import { RecordFields } from '@/components/RecordFields';
import { ReaderKeys, ReaderKeysHint } from '@/components/ReaderKeys';
import { RawExportView, RawViewsBar, askRawExport, openRawExport, rawLayoutClass, rawTextClass } from '@/components/RawExportViews';
import { PlainConfirmLead, ReplaceChoice, ReplaceEarlier } from '@/components/ReplaceChoice';
import { ReviewBar } from '@/components/ReviewBar';
import { SearchCutNotice } from '@/components/SearchCutNotice';
import { SelectToMark } from '@/components/SelectToMark';
import { LinksSummary } from '@/components/SourceLinks';
import { linkingOf, linkingQuery } from '@/lib/links';
import { markedText } from '@/components/MarkedText';
import { meTry } from '@/lib/me';
import { ASK_PINNED_MAX, askHref } from '@/lib/ai-ask';
import { SuggestionList } from '@/components/Suggestions';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry, query as apiQuery, type Result } from '@/lib/api';
import { fileKindWords, fileLayout, filePageWords, filePages, placeOf, placeWords } from '@/lib/file-parts';
import { filesHref, readingPlace, rowBadge } from '@/lib/files';
import { actorName, formatDay, formatTime, midSentence, searchCutAt } from '@/lib/format';
import { LABEL_CHOICES, labelChoicesPath, choiceValue, excerpt, labelKindGroups, passageHref, plural, readerLabels, type ReaderPassage } from '@/lib/labelling';
import {
  anchorResultTerms, assignmentMadeByTerms, browseViewTerms, changeKindTerms, codeTitle, labelKindTerms, labelOf, lifecycleStatusTerms, markStateTerms,
  recordKindPlurals, recordKindTerms, reviewStateTerms, statedRoleTerms, statementModeTerms,
} from '@/lib/labels';
import { markdownSpans } from '@/lib/markdown';
import { addToParam, first, type SearchParams } from '@/lib/notices';
import { draftSpec } from '@/lib/offline-drafts-forms';
import { offlinePerson } from '@/lib/offline-person';
import { recordDerived, sourceNotKept } from '@/lib/offline-store';
import { askedView, rawViewsOf } from '@/lib/raw-views';
import { readableAgainOf, readableCopyPath } from '@/lib/readable-copy';
import { replacedStateOf } from '@/lib/replacing';
import { detailsParam, versionRows, withReadingText, type VersionRow } from '@/lib/reader-details';
import { initials, panelParam, panelState, sizeWords, type PanelPart } from '@/lib/reader-panel';
import { passageExact, passageNotes, passageRequest, passageWhere, placePassage } from '@/lib/reader-passage';
import { sharingHref } from '@/lib/share-links';
import { actorNames } from '@/lib/suggestions';
import {
  MAX_PASSAGE, PAGE_WEIGHT, blockHasMark, coveringMark, filterParam, foldRuns, idParam, matchesFilter, outlineOf, pageOf, pageParam, readingPages,
  type MarkFilter, type PagePart, type Run,
} from '@/lib/reading';
import d from '@/components/ReaderDetails.module.css';
import p from '@/components/ReaderPassage.module.css';
import s from './reading.module.css';

// The reading view (ADR-0015 §3): a source read as a conversation or an article, with every record that quotes
// it marked where the passage sits. Everything is rendered on the server from the raw revision text, so it works
// without JavaScript, and nothing from the source is ever rendered as HTML.
//
// A mark says its kind and its state in words, in a tag after the quoted words (components/MarkedText.tsx); a kind is
// a plain word tag, a decision on the blue pair and every other kind on the neutral pair, with no shape (the owner's
// decision 7 of 2026-12-15). Never by colour alone.
//
// After the sketch "Reading a conversation, marks in place": in a conversation, each run of messages without a
// mark folds into one control that opens without JavaScript, and the counts in the header filter the marks
// (`?show=`): the list narrows, marks of other kinds go quiet in the text, and no text is ever hidden by a filter.
//
// The breadcrumb names where the source is filed (Files and folders › project › folder), and from 1920 px an
// extra column lists what else is in that folder, as in the sketch "Large screen: five panes", and under it the
// topics, tags and mentions on this source and on its passages (sketch 11). A passage picked with `?select=` and
// `label=1` opens "Label this passage" instead of "Mark this passage" (ADR-0015 §6); with `cite=1`, "Add as evidence
// to an existing record" (sketch 3). A document with headings lists its parts ("In this document"), and from 1920 px a
// fourth column shows the current picture (sketch 11). The keys J and K, [ and ], Escape and ? follow links the page
// already shows (components/ReaderKeys.tsx).
//
// From the first-use test (ADR-0015 step 9): a source with no marks yet says how to mark a decision and folds nothing
// away; a decision awaiting review asks "Does it replace an earlier decision?" before the plain Confirm whenever
// others count as decided (components/ReplaceChoice.tsx); and a decision an approval named as replaced reads Replaced.
//
// Organising suggestions (ADR-0021 §10), dashed and said in words: from 1920 px the topic pane lists the first few
// with Confirm and Reject; narrower, the header leads to them on the source's page. In the import review queue they
// sit in the review bar, with "Confirm all N for this conversation" beside "Done with this one".
//
// The one Reader (ADR-0023 §5): `?start=<a>&end=<b>` opens the Reader at a passage given by characters of the raw text,
// as every evidence link gives it (lib/reader-passage.ts): the page it starts on, the passage drawn with the marker,
// `#span` to scroll to.
//
// The New look's Reader (steps 3 to 5, choices 1 and 3): the head sits on the page (crumbs, title, one lead sentence,
// a line of tags and counts, "Details" and "Ask"), the marks are chips that filter, and the text is straight on the
// page, each message with an avatar. Beside the text on a desktop is one panel with three parts, "This passage",
// "Marks" and "Details" (lib/reader-panel.ts): each part a link (`?panel=`), so it works without JavaScript. On a
// tablet the panel is a sheet at the right edge, on a phone a sheet at the bottom; a link opens it and a link closes it.

/** How many neighbours the folder pane lists before it links to the folder itself. */
const NEARBY = 30;
/** How many passages the topic pane lists under one label before it leads to the label's page for the rest. */
const PASSAGES_SHOWN = 5;
/** How many organising suggestions the topic pane lists before it leads to the source's page for the rest. */
const SUGGESTIONS_SHOWN = 10;
/** How many items the current-picture pane lists under each heading before it leads to the picture. */
const PICTURE_SHOWN = 3;

export const metadata: Metadata = { title: 'Read' };

type Params = Promise<{ id: string }>;

/** `?select=<start>-<end>`: a passage picked by selecting text, within the text and short enough to quote. */
function selectParam(value: string | undefined, length: number): { start: number; end: number } | null {
  const m = /^(\d{1,9})-(\d{1,9})$/.exec(value ?? '');
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  return start < end && end <= length && end - start <= MAX_PASSAGE ? { start, end } : null;
}

/** Title for a new mark: the passage on one line, cut at a word near 160 characters. */
function titleFrom(passage: string): string {
  const flat = passage.replace(/\s+/g, ' ').trim();
  if (flat.length <= 160) return flat;
  const cut = flat.slice(0, 160);
  const space = cut.lastIndexOf(' ');
  return `${(space > 80 ? cut.slice(0, space) : cut).trim()}…`;
}

function speakerLabel(view: ReadingView, block: Extract<ReadingBlock, { type: 'message' }>): string {
  if (view.layout.format === 'claude_code_hook') return block.role === 'user' ? 'Prompt typed in Claude Code' : 'Claude Code';
  return block.speaker;
}

export default async function ReadPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { id } = await params;
  const sp = await searchParams;
  const revisionId = idParam(sp.revision);
  const markId = idParam(sp.mark);
  const reviewBatch = idParam(sp.review); // ADR-0015 §4: opened from the import review queue
  // The text with its marks, and beside it everything else the Reader shows (GET /v1/sources/:id/reader, owner's page
  // budget), both at once. What the context needs is read from the address alone: the open mark, the picked passage's
  // label choices or search, the record a passage is added to, and whether Details are likely open.
  const picked = /^\d{1,9}-\d{1,9}$/.test(first(sp.select) ?? '');
  const panelAsked = panelParam(first(sp.panel));
  const addToAsked = addToParam(sp.addTo);
  const detailsLikely = panelAsked === 'details' || (!panelAsked && !picked && !markId && !addToAsked && detailsParam(first(sp.details)));
  // Raw, Structure and Side by side read the raw export too: asked for beside them, and drawn further down.
  const asking = askRawExport(askedView(sp), id, revisionId);
  const [reading, context] = await Promise.all([
    apiTry<ReadingView>(`/v1/sources/${encodeURIComponent(id)}/reading${revisionId ? `?revisionId=${encodeURIComponent(revisionId)}` : ''}`),
    apiTry<ReaderContextResponse>(`/v1/sources/${encodeURIComponent(id)}/reader${apiQuery({
      revisionId,
      mark: picked ? undefined : markId,
      replace: picked ? undefined : (first(sp.replace) ?? '').trim().slice(0, 200) || undefined,
      labels: picked && first(sp.label) === '1' ? '1' : undefined,
      find: picked && first(sp.label) !== '1' && first(sp.cite) === '1' ? (first(sp.find) ?? '').trim().slice(0, 200) || undefined : undefined,
      addTo: addToAsked,
      details: detailsLikely ? '1' : undefined,
      // The text once a page (owner's page budget): Details' source comes without the text the reading already has.
      text: detailsLikely ? '0' : undefined,
      ...(detailsLikely ? linkingQuery(sp) : {}),
      pictureShown: PICTURE_SHOWN,
      nearby: NEARBY,
    })}`),
  ]);

  if (!reading.ok) {
    const gone = reading.problem.status === 404;
    return (
      <section>
        <h1>Read</h1>
        {gone ? (
          <p className="notice warn" role="status">
            This source or this version of it is not available. It may have been deleted.
          </p>
        ) : (
          <ProblemNotice problem={reading.problem} title="The source could not be loaded for reading." />
        )}
        <p>
          <a href="/files">All files and folders</a>
        </p>
      </section>
    );
  }

  const view = reading.data;
  const text = view.revision.contentText;
  const base = `/sources/${encodeURIComponent(view.source.id)}/read`;
  const show = filterParam(first(sp.show));
  // ADR-0023 §8: Read, Structure, Raw and Side by side for a conversation whose raw export is held (`?view=`).
  const rawViews = rawViewsOf(view, sp, base);
  const original = openRawExport(asking, rawViews, view.source.id, view.revision);
  /**
   * A link within this reading view. The filter carries over unless `show` names another one (null: every mark).
   * `select` picks a passage, as selecting it does (the "Mark this passage" card).
   */
  const href = (q: { mark?: string; page?: number; show?: MarkFilter | null; select?: { start: number; end: number } }) => {
    const query = new URLSearchParams();
    if (!view.revision.isCurrent) query.set('revision', view.revision.id);
    if (reviewBatch) query.set('review', reviewBatch); // stay in the import review queue
    const filter = q.show === undefined ? show : q.show;
    if (filter) query.set('show', filter);
    if (q.mark) query.set('mark', q.mark);
    if (q.select) query.set('select', `${q.select.start}-${q.select.end}`);
    if (q.page && q.page > 1) query.set('page', String(q.page));
    rawViews.keep(query);
    const qs = query.toString();
    return `${base}${qs ? `?${qs}` : ''}${q.mark ? `#mark-${q.mark}` : q.select ? '#new-mark' : ''}`;
  };

  const byId = new Map<string, ReadingMark>(view.marks.map(m => [m.evidenceId, m]));
  const newSpan = selectParam(first(sp.select), text.length);
  /** `?select=…&label=1`: the picked passage gets a label rather than a mark. */
  const labelling = !!newSpan && first(sp.label) === '1';
  /** `?select=…&cite=1`: the picked passage is added as evidence to a record that already exists (sketch 3). */
  const citing = !!newSpan && !labelling && first(sp.cite) === '1';
  const findQuery = citing ? (first(sp.find) ?? '').trim().slice(0, 200) : '';
  const selected = !newSpan && markId ? byId.get(markId) : undefined;
  // `?start=&end=`: a passage a link points to. A picked passage or an open mark comes first: they are what the
  // person is doing now, and their links leave the passage behind.
  const asked = !newSpan && !selected ? passageRequest(first(sp.start), first(sp.end), text.length) : ({ asked: false } as const);
  // `?addTo=<record>`: add a passage of this source to that record (the way a record's page asks for one).
  const addTo = addToParam(sp.addTo);
  // The panel: which part it shows, and whether it is open as a sheet on a phone or a tablet. `?details=1` is the way
  // the details opened before the panel had parts; it still opens them.
  const panel = panelState({
    panel: panelParam(first(sp.panel)),
    picking: !!newSpan,
    markOpen: !!selected,
    details: detailsParam(first(sp.details)),
    adding: !!addTo,
    passageAsked: asked.asked,
  });
  const detailsOpen = panel.part === 'details';
  const replaceQuery = selected ? (first(sp.replace) ?? '').trim().slice(0, 200) : '';
  // ADR-0025 §4: a file that is not text is laid out from its map, part by part (lib/file-parts.ts). Its text is not Markdown.
  const file = view.parts ? fileLayout(view.parts, text) : null;
  const layout = file?.layout ?? view.layout;
  const blocks = layout.blocks;
  // Markdown, styled but kept exactly as written (lib/markdown.ts).
  const md = file ? [] : markdownSpans(text);
  // Pages by size (lib/reading.ts readingPages): a mark or a picked passage opens the page it starts on. A file's pages
  // hold whole pages, sheets or slides while they fit, each under its heading.
  const filePageList = file?.paged ? filePages(view.parts ?? [], file, text, view.marks, PAGE_WEIGHT) : null;
  const pageList = filePageList ?? readingPages(blocks, text, view.marks, md, rawViews.textBudget);
  const pages = pageList.length;
  // The passage opens the page it starts on; `?page=` only moves along a passage that runs over several pages.
  const placed =
    asked.asked && asked.span
      ? placePassage(blocks, text, pageList, asked.span, first(sp.page) === undefined ? undefined : pageParam(first(sp.page), pages))
      : null;
  const page = selected
    ? pageOf(pageList, selected.startChar)
    : newSpan
      ? pageOf(pageList, newSpan.start)
      : placed
        ? placed.page
        : pageParam(first(sp.page), pages);
  const shown = pageList[page - 1]!.parts;
  const [me, person] = await Promise.all([meTry(), offlinePerson()]);
  const ctx = context.ok ? context.data : null;
  const part = <T,>(value: T | PartProblem | null | undefined): Result<T> | null =>
    value == null ? null : typeof value === 'object' && 'problem' in value
      ? { ok: false, problem: { code: value.problem.error, message: value.problem.message, status: value.problem.status } }
      : { ok: true, data: value as T };
  const lost = (): Result<never> => (context.ok ? { ok: false, problem: { code: 'not_loaded', message: 'Not loaded.' } } : context);
  // The open mark's record (null when no mark is open, or when the address named a passage the context did not foresee).
  const detail = selected ? part<RecordDetail>(ctx?.record) ?? (ctx ? await apiTry<RecordDetail>(`/v1/records/${encodeURIComponent(selected.recordId)}`) : lost()) : null;
  const filing: Result<SourceFiling> = ctx ? { ok: true, data: ctx.filing } : lost();
  const assignments: Result<AssignmentView[]> = ctx ? { ok: true, data: ctx.assignments } : lost();
  const labelChoices = labelling ? (ctx?.labels ? { ok: true as const, data: ctx.labels } : await apiTry<LabelView[]>(labelChoicesPath())) : null;
  const found = findQuery ? part<SearchResponse>(ctx?.found) ?? await apiTry<SearchResponse>(`/v1/search${apiQuery({ q: findQuery, limit: 30 })}`) : null;
  const organising: Result<SuggestionsResponse> = ctx ? { ok: true, data: ctx.suggestions } : lost();
  const addTarget = addTo ? part<RecordDetail>(ctx?.addTo) ?? lost() : null;
  // The links and "already in POII", for the line under the title and the Details folds.
  const linksRead: Result<LinkView[]> | undefined = ctx ? { ok: true, data: ctx.links } : undefined;
  const recognitionRead = ctx ? part<RecognitionView>(ctx.recognition) ?? undefined : undefined;
  // Only for the open "Details": the list of versions and the labels' passages are nowhere else, and "Write a record"
  // offers the confirmed records it can replace. Read with the context when the address said Details are open.
  const detailsPart = detailsOpen ? ctx?.details ?? null : null;
  const [sourceDetail, quotingRecords] = detailsOpen
    ? detailsPart
      ? [
        withReadingText(detailsPart, view.revision) ?? await apiTry<SourceDetail>(`/v1/sources/${encodeURIComponent(view.source.id)}`),
        { ok: true as const, data: detailsPart.quoting },
      ]
      : await Promise.all([
        apiTry<SourceDetail>(`/v1/sources/${encodeURIComponent(view.source.id)}`),
        apiTry<RecordSummary[]>(`/v1/sources/${encodeURIComponent(view.source.id)}/records`),
      ])
    : [null, null];
  const [replaceable, detailsActors] = detailsOpen
    ? detailsPart
      ? [detailsPart.replaceable, detailsPart.actors]
      : await Promise.all([
        apiTry<RecordSummary[]>('/v1/records?reviewState=confirmed&limit=200').then(r => (r.ok ? r.data.filter(x => !x.supersededByRecordId).map(x => ({ id: x.id, title: x.title, kind: x.kind })) : [])),
        apiTry<ActorView[]>('/v1/actors').then(r => (r.ok ? r.data : [])),
      ])
    : [[], []];
  // The decisions in force: how many and a few for the pane, what each replaced (lib/replacing.ts), the open mark's
  // record's own, and what it may replace. The API sends only these, never the whole list.
  const decisions = ctx?.decisions ?? null;
  const replacedNow = new Map<string, { record: { id: string; title: string } }>((decisions?.replacedBy ?? []).map(e => [e.recordId, { record: e.by }]));
  /** A mark's state: as its record says, and Replaced too for a confirmed decision that an approval replaced. */
  const stateOf = replacedStateOf(replacedNow);
  // Organising suggestions waiting on this source, and the names of who suggested and who asked.
  const suggested = organising.ok ? organising.data : { items: [], total: 0 };
  const names = actorNames(ctx?.actors ?? []);
  // The current picture, beside the marks from 1920 px (sketch 11): what is decided now, what is still open, and what
  // changed this week, a few of each, leading to the whole picture. None of it is needed to read.
  const picture = {
    decided: { total: decisions?.total ?? 0, shown: decisions?.shown ?? [] },
    open: { total: ctx?.openQuestions.total ?? 0, shown: ctx?.openQuestions.shown ?? [] },
    changed: { total: ctx?.changed.records ?? 0, shown: ctx?.changed.latest ?? [] },
  };
  const showPicture = picture.decided.total + picture.open.total + picture.changed.total > 0;
  // Where it is filed, what else is there, and its labels. None of it is needed to read, so a failure only leaves
  // it out.
  const topics = assignments.ok ? readerLabels(assignments.data, view.revision.id) : null;
  const labels = labelChoices?.ok ? labelChoices.data : [];
  const place = filing.ok ? readingPlace(filing.data) : null;
  const placeHref = place ? filesHref(place.folder ? { project: place.project.id, folder: place.folder.id } : { project: place.project.id }) : null;
  const nearby: Result<BrowseResponse> | null = place && ctx?.nearby ? { ok: true, data: ctx.nearby } : null;
  const canConfirm = me.ok && me.data.capabilities.canConfirm;
  const canPropose = me.ok && me.data.capabilities.canPropose;
  // ADR-0023 §8: a new readable copy from the raw export, offered when an older importer version made this one.
  const again = canPropose ? readableAgainOf(view) : null;
  // ADR-0020 §9: Ask POII about this source, or a passage of it: a source that may go to AI and is not a chat itself.
  const askable = canPropose && view.source.aiAllowed && view.source.kind !== 'chat';
  // Typed drafts (ADR-0015 §10): kept on the device when they cannot be sent, never for never-send material. A mark's
  // record whose details could not be loaded counts as never-send: its other evidence is not known.
  const neverSendSource = !view.source.aiAllowed;
  const markDraft = (form: 'record-confirm' | 'record-replace' | 'record-reject', recordId: string) =>
    draftSpec(person, form, [recordId], `record:${recordId}`, neverSendSource || (detail?.ok ? recordDerived(detail.data) : true));
  // The records the picked passage can be added to: those found by words, else those already marked in this source.
  // A confirmed record takes more evidence only from a person who may confirm; a rejected one is left out.
  const citable = (reviewState: string | null) => reviewState === 'candidate' || (reviewState === 'confirmed' && canConfirm);
  const citeChoices: Array<{ id: string; title: string; kind: string; reviewState: string }> = !citing
    ? []
    : findQuery
      ? found?.ok
        ? found.data.hits
            .filter(h => h.type === 'record' && citable(h.reviewState))
            .map(h => ({ id: h.id, title: h.title, kind: h.kind ?? 'decision', reviewState: h.reviewState ?? 'candidate' }))
        : []
      : [...new Map(view.marks.filter(m => citable(m.record.reviewState)).map(m => [m.recordId, m])).values()].map(m => ({
          id: m.recordId,
          title: m.record.title,
          kind: m.record.kind,
          reviewState: m.record.reviewState,
        }));
  // ADR-0015 §8 search at size: the search behind "Find the record" looked only at the first rankLimit passages
  // holding the words, as on the search page.
  const findCutAt = found?.ok ? searchCutAt(found.data) : null;
  // Fields that bring an action taken here back to this place (lib/reading.ts readingReturn). Acting on a mark
  // keeps the filter in use; saving a new mark does not, so the new mark never opens quiet under another kind.
  const back = (mark?: string) => (
    <>
      <input type="hidden" name="readSource" value={view.source.id} />
      {view.revision.isCurrent ? null : <input type="hidden" name="readRevision" value={view.revision.id} />}
      {mark ? <input type="hidden" name="readMark" value={mark} /> : null}
      {reviewBatch ? <input type="hidden" name="readReview" value={reviewBatch} /> : null}
      {mark && show ? <input type="hidden" name="readShow" value={show} /> : null}
    </>
  );
  // The assistant that wrote a conversation's assistant messages, as the importer or the hook recorded it.
  const assistant = (() => {
    const a = (view.source.origin as { attribution?: { assistant?: { actorId?: unknown; actorName?: unknown } } }).attribution?.assistant;
    return typeof a?.actorId === 'string' ? { id: a.actorId, name: typeof a.actorName === 'string' ? a.actorName : 'the assistant' } : null;
  })();
  const newSpeaker = newSpan
    ? blocks.find((b): b is Extract<ReadingBlock, { type: 'message' }> => b.type === 'message' && b.start <= newSpan.start && newSpan.end <= b.end)
    : undefined;
  const newKind = (recordKinds as readonly string[]).includes(first(sp.kind) ?? '') ? (first(sp.kind) as (typeof recordKinds)[number]) : 'decision';
  const messageCount = blocks.filter(b => b.type === 'message').length;
  const waiting = view.marks.filter(m => m.record.reviewState === 'candidate').length;
  /** The marks the filter keeps: the rail lists only these, and the others go quiet in the text. */
  const kept = (m: ReadingMark) => !show || matchesFilter(m, show);
  const listed = view.marks.filter(kept);
  // The list of marks pages with the text: this page's marks, then a link to each other page holding some.
  const pageOfMark = new Map(listed.map(m => [m, pageOf(pageList, m.startChar)]));
  const listedHere = listed.filter(m => pageOfMark.get(m) === page);
  const listedElsewhere = new Map<number, number>();
  for (const p of pageOfMark.values()) if (p !== page) listedElsewhere.set(p, (listedElsewhere.get(p) ?? 0) + 1);
  /** "In this document" (sketch 3): the headings of a document, each with the marks in its part. */
  const outline = outlineOf(layout, text, view.marks, pageList);
  /** ADR-0025 §3: where a passage of a file is ("page 4", "sheet Prices, B2:D9"), from its map; null for text. */
  const placeAt = (start: number, end: number) => placeOf(view.parts, text, start, end);

  /**
   * Where a labelled passage is, from the topic pane: the mark on it when there is one; else the passage picked, as
   * the label's own page links it; a passage too long to pick opens the page it starts on. A passage in another
   * version opens that version.
   */
  const passageLink = (p: ReaderPassage): { href: string; text: string } => {
    if (p.revisionId !== view.revision.id) {
      return { href: passageHref(view.source.id, p.revisionId, p.startChar, p.endChar), text: 'On a passage in another version' };
    }
    const quoted = `On a passage: “${excerpt(text, p.startChar, p.endChar, 80)}”`;
    const mark = coveringMark(view.marks, p.startChar, p.endChar);
    if (mark) return { href: href({ mark: mark.evidenceId }), text: quoted };
    if (selectParam(`${p.startChar}-${p.endChar}`, text.length)) return { href: href({ select: { start: p.startChar, end: p.endChar } }), text: quoted };
    return { href: href({ page: pageOf(pageList, p.startChar) }), text: quoted };
  };
  const suggestedCount = organising.ok ? suggested.total : (topics?.waiting ?? 0);
  const showTopics = (!!topics && topics.groups.length > 0) || suggestedCount > 0;
  // Where a decision on a suggestion comes back to: this version, and the review queue when reading from it.
  const readerBack = `${base}${[view.revision.isCurrent ? '' : `revision=${view.revision.id}`, reviewBatch ? `review=${reviewBatch}` : '']
    .filter(Boolean)
    .reduce((q, part, i) => `${q}${i ? '&' : '?'}${part}`, '')}`;
  const suggestionSource = { id: view.source.id, revisionId: view.revision.id, text };
  const showPlace = !!place && !!nearby?.ok && nearby.data.items.length > 0;

  // Folding (conversations only): a message is folded when nothing in it is marked and it does not hold the open
  // mark or the passage being marked, so whatever the address points at is always in view. A source with no mark at
  // all folds nothing: the folds are there to bring the marks together, and with none they hid the whole text from
  // someone reading it for the first time (first-use findings, ADR-0015 step 9).
  const held = [
    selected && ([selected.startChar, selected.endChar] as const),
    newSpan && ([newSpan.start, newSpan.end] as const),
    // The passage a link points to, or the nearest text when none of it is shown as text.
    placed && (placed.near ? placed.anchor !== null && ([placed.anchor, placed.anchor + 1] as const) : ([placed.span.start, placed.span.end] as const)),
  ].filter((h): h is readonly [number, number] => !!h);
  const foldable = (b: ReadingBlock) =>
    view.marks.length > 0 &&
    view.layout.kind === 'conversation' &&
    b.type === 'message' &&
    !blockHasMark(b, view.marks) &&
    !held.some(([start, end]) => start < b.end && end > b.start);

  // The text with its marks (components/MarkedText.tsx), the same renderer an Ask POII chat uses (ADR-0020 §9), with
  // each mark's state as this page reads it: Replaced too for a confirmed decision an approval replaced.
  const { renderLines, renderRange } = markedText({
    text, md, marks: view.marks, kept, stateOf, selectedId: selected?.evidenceId, markHref: m => href({ mark: m.evidenceId }),
    passage: placed ? { start: placed.span.start, end: placed.span.end, near: placed.near ? placed.anchor : null } : undefined,
    shown: shown.flatMap(part => part.block.ranges),
  });

  // The passage, for the notice in the header: its words as shown on this page, and what could not be shown exactly.
  const passageCut = asked.asked && !!asked.span && asked.cut;
  const passageQuote = placed ? titleFrom(placed.here.map(piece => text.slice(piece.start, piece.end)).join(' ')) : '';
  const passageSaid = placed ? passageNotes(placed, passageCut) : [];
  /** The marks on the passage a link points to, for "This passage" while nothing else is open. */
  const coveringHere = placed && !placed.near ? view.marks.filter(m => m.startChar < placed.span.end && m.endChar > placed.span.start) : [];
  const passagePlace = placed && !placed.near ? placeAt(placed.span.start, placed.span.end) : null;
  const passageIn = placed ? passageWhere(placed) || (passagePlace ? `on ${placeWords(passagePlace)}` : '') : '';
  /** The Reader at the same passage, on the page holding its part before or after this one. */
  const passageAt = (toPage: number) => {
    const query = new URLSearchParams();
    if (!view.revision.isCurrent) query.set('revision', view.revision.id);
    if (reviewBatch) query.set('review', reviewBatch);
    if (show) query.set('show', show);
    if (placed) {
      query.set('start', String(placed.span.start));
      query.set('end', String(placed.span.end));
    }
    if (toPage > 1) query.set('page', String(toPage));
    return `${base}?${query.toString()}#span`;
  };
  /**
   * This view as it is (the open mark or the picked passage, the passage a link points to, the page, the filter), with
   * the panel on a part, or with the panel closed (no part: the open mark and the picked passage are closed too).
   */
  const viewHref = (to: PanelPart | null) => {
    const query = new URLSearchParams();
    if (!view.revision.isCurrent) query.set('revision', view.revision.id);
    if (reviewBatch) query.set('review', reviewBatch);
    if (show) query.set('show', show);
    if (to && selected) query.set('mark', selected.evidenceId);
    if (to && addTo) query.set('addTo', addTo);
    if (to && newSpan) {
      query.set('select', `${newSpan.start}-${newSpan.end}`);
      if (labelling) query.set('label', '1');
      if (citing) query.set('cite', '1');
      if (findQuery) query.set('find', findQuery);
    }
    if (placed) {
      query.set('start', String(placed.span.start));
      query.set('end', String(placed.span.end));
    }
    if (page > 1) query.set('page', String(page));
    if (to) query.set('panel', to);
    const qs = query.toString();
    return `${base}${qs ? `?${qs}` : ''}${to ? '#reader-panel' : ''}`;
  };
  const panelHref = (to: PanelPart) => viewHref(to);
  /** The panel's "Details", without the anchor: links to one of its folds add their own (#labels, #suggested). */
  const detailsBase = viewHref('details').split('#')[0]!;
  const closeHref = viewHref(null);
  // "Write a record" (the old details page's form): several passages of this version, who said it, what it replaces.
  // Picking a passage reads the selection in the text; without JavaScript, its characters are typed.
  const writeRecord = detailsOpen ? (
    <>
      <CandidateForm
        action={createRecordAction}
        sourceId={view.source.id}
        revisionId={view.revision.id}
        content={text}
        initialSpan={placed && !placed.near ? placed.span : null}
        preId="reading-text"
        draft={draftSpec(person, 'source-record', [view.source.id], `source:${view.source.id}`, neverSendSource)}
      >
        <RecordFields
          idPrefix="cand"
          actors={detailsActors}
          defaults={{ kind: '' }}
          titleField={<CandidateTitle id="cand-title" />}
          // A new candidate cites this source, so this is the one source a competing time value can name here.
          conflictSources={[{ id: view.source.id, title: view.source.title }]}
        />
        {replaceable.length ? (
          <>
            <label htmlFor="cand-supersedes">Replaces an earlier record (optional)</label>
            <select id="cand-supersedes" name="supersedesRecordId" defaultValue="">
              <option value="">No, this is new</option>
              {replaceable.map(r => (
                <option key={r.id} value={r.id}>
                  {labelOf(recordKindTerms, r.kind)}: {r.title.length > 90 ? `${r.title.slice(0, 89)}…` : r.title}
                </option>
              ))}
            </select>
            <p className="hint">The earlier record stays current until this one is confirmed.</p>
          </>
        ) : null}
      </CandidateForm>
    </>
  ) : null;
  // The versions the panel lists (with the source's details, asked for above when the details are open).
  const versions: VersionRow[] | null = !detailsOpen
    ? null
    : sourceDetail
      ? sourceDetail.ok
        ? versionRows(sourceDetail.data.revisions, sourceDetail.data.currentRevision.id, view.revision.id)
        : null
      : versionRows([view.source.currentRevision], view.source.currentRevision.id, view.revision.id);
  /** The Reader at a version, the panel still open: the newest one needs no `revision`. */
  const versionHref = (v: VersionRow) => `${base}?${v.newest ? '' : `revision=${encodeURIComponent(v.id)}&`}panel=details`;

  /** A block, or the part of one longer than a page that this page shows (lib/reading.ts readingPages). */
  function renderBlock({ at, block, continued, continues }: PagePart) {
    const key = `b${at}`;
    const before = continued ? <p className={s.continued}>Continued from the previous page</p> : null;
    const after = continues ? <p className={s.continued}>Continues on the next page</p> : null;
    switch (block.type) {
      case 'message':
        return (
          <section key={key} className={s.message} data-testid="message" data-role={block.role}>
            <header className={s.messageHead}>
              {/* Who wrote it, at a glance (steps 3 to 5): initials for a person, a spark for an assistant. The name says it in words. */}
              {block.role === 'assistant' ? (
                <span className={s.avatar} data-assistant="" aria-hidden="true">
                  <Icon name="spark" />
                </span>
              ) : (
                <span className={s.avatar} aria-hidden="true">{initials(speakerLabel(view, block))}</span>
              )}
              <span className={s.speaker}>{speakerLabel(view, block)}</span>
              <span className={s.when}>{block.at ? formatTime(block.at) : 'time not recorded'}</span>
            </header>
            {before}
            <div className={s.flow}>{renderLines(block)}</div>
            {after}
          </section>
        );
      case 'heading': {
        const Tag = `h${Math.min(6, block.level + 1)}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
        // `part-<n>`: where "In this document" leads.
        const heading = (
          <Tag key={key} id={`part-${at}`} className={s.heading}>
            {renderLines(block)}
          </Tag>
        );
        return before || after ? <Fragment key={key}>{before}{heading}{after}</Fragment> : heading;
      }
      default: {
        const paragraph = (
          <p key={key} className={`${s.flow} ${block.type === 'note' ? s.note : s.paragraph}`}>
            {renderLines(block)}
          </p>
        );
        return before || after ? <Fragment key={key}>{before}{paragraph}{after}</Fragment> : paragraph;
      }
    }
  }

  /** A run of messages without marks, folded into one control. The messages are in the page, with their offsets. */
  function renderRun(run: Run<PagePart>) {
    if (!run.fold) return renderBlock(run.block);
    return (
      <details key={`fold${run.blocks[0]!.block.at}`} className={s.fold} data-testid="fold">
        <summary className={s.foldSummary}>
          <span>
            <span className={s.foldShow}>Show</span>
            <span className={s.foldHide}>Hide</span> {run.blocks.length} messages without marks
          </span>
        </summary>
        {run.blocks.map(b => renderBlock(b.block))}
      </details>
    );
  }

  // Previous and next move through the marks the filter keeps, unless the open mark is one it leaves out.
  const order = selected && listed.includes(selected) ? listed : view.marks;
  const position = selected ? order.indexOf(selected) : -1;
  const previous = position > 0 ? order[position - 1] : undefined;
  const next = position >= 0 && position + 1 < order.length ? order[position + 1] : undefined;
  // The keys (sketch 11) follow the links the page shows: J and K the next and previous mark (the first and the last
  // one when none is open), Escape the mark card's Close, [ and ] the neighbours listed in the folder pane.
  const siblings = nearby?.ok ? nearby.data.items.map(i => i.source.id) : [];
  const here = siblings.indexOf(view.source.id);
  const readHref = (sourceId: string | undefined) => (sourceId ? `/sources/${encodeURIComponent(sourceId)}/read` : undefined);
  const keyLinks = {
    next: selected ? (next ? href({ mark: next.evidenceId }) : undefined) : listed[0] ? href({ mark: listed[0].evidenceId }) : undefined,
    previous: selected
      ? previous
        ? href({ mark: previous.evidenceId })
        : undefined
      : listed.length
        ? href({ mark: listed[listed.length - 1]!.evidenceId })
        : undefined,
    close: panel.open ? closeHref : undefined,
    previousSource: here > 0 ? readHref(siblings[here - 1]) : undefined,
    nextSource: here >= 0 ? readHref(siblings[here + 1]) : undefined,
  };
  /** The block the open mark starts in: its message (number and time) for the "Where" row. */
  const selectedBlock = selected ? blocks.find(b => b.start <= selected.startChar && selected.startChar < b.end) : undefined;
  const alsoHere = selected
    ? view.marks.filter(m => m !== selected && m.startChar < selected.endChar && m.endChar > selected.startChar)
    : [];
  // "Does it replace an earlier decision?" (components/ReplaceChoice.tsx), for a decision that names none while others
  // are in force: asked before the plain Confirm while it awaits review; once it is confirmed on its own, the notice
  // "Choose which" leads back here (`?replace=`), where choosing confirms it again as replacing the earlier one.
  const selectedCurrent = selected ? decisions?.selected ?? undefined : undefined;
  const namesNone = !!selected && selected.record.kind === 'decision' && !selected.record.supersedesRecordId;
  const offer = selected && namesNone ? decisions?.replaceChoices ?? null : null;
  const askReplace = !!offer && offer.total > 0 && selected?.record.reviewState === 'candidate' && canConfirm;
  const askEarlier =
    !!offer && offer.total > 0 && first(sp.replace) !== undefined && !!selectedCurrent && !selectedCurrent.replaced.length &&
    !selectedCurrent.approval.antecedentRecordId && canPropose && canConfirm;
  const replaceHref = selected && namesNone ? `${href({ mark: selected.evidenceId }).split('#')[0]}&replace=#replace-earlier` : null;
  const replaceFind = {
    action: base,
    query: replaceQuery,
    hidden: {
      ...(view.revision.isCurrent ? {} : { revision: view.revision.id }),
      ...(reviewBatch ? { review: reviewBatch } : {}),
      ...(show ? { show } : {}),
      ...(selected ? { mark: selected.evidenceId } : {}),
    },
  };

  return (
    <div className={s.reader} data-testid="reader">
      {reviewBatch ? (
        <ReviewBar
          batchId={reviewBatch}
          sourceId={view.source.id}
          suggestions={{ ...suggested, names, canConfirm, back: readerBack, source: suggestionSource }}
        />
      ) : null}
      <header className={s.head} id="reader-head">
        <nav className={s.crumbs} aria-label="Where this source is" data-testid="reader-crumbs">
          {place ? (
            <>
              <a href="/files">Files and folders</a> <span aria-hidden="true">›</span>{' '}
              <a href={filesHref({ project: place.project.id })}>{place.project.name}</a>
              {place.folder ? (
                <>
                  {place.folder.path.slice(1, -1).map((name, i) => (
                    <span key={i}>
                      {' '}
                      <span aria-hidden="true">›</span> {name}
                    </span>
                  ))}{' '}
                  <span aria-hidden="true">›</span> <a href={placeHref ?? '/files'}>{place.folder.name}</a>
                </>
              ) : null}
            </>
          ) : (
            <>
              <a href="/files">Files and folders</a> <span aria-hidden="true">›</span>{' '}
              <a href={filesHref({ view: 'unfiled' })}>{labelOf(browseViewTerms, 'unfiled')}</a>
            </>
          )}
        </nav>
        <div className={s.headRow}>
          <div className={s.headText}>
            <h1>{view.source.title}</h1>
            {/* One sentence that says what this is (ADR-0023 §6), and a small line of tags and counts. */}
            <p className={s.lead} data-testid="reader-lead">
              {view.layout.kind === 'conversation'
                ? 'A conversation'
                : view.revision.reading && view.revision.original
                  ? `A file (${fileKindWords(view.revision.original.mediaType)})`
                  : 'A document'}{' '}
              brought in on {formatDay(view.source.createdAt)}, kept exactly as it arrived.
            </p>
            <p className={s.meta} data-testid="reader-summary">
              {view.source.archivedAt || !view.source.aiAllowed ? (
                <span className={s.headTags}>
                  {view.source.archivedAt ? <span className="tag" data-testid="reader-archived">Archived</span> : null}
                  {view.source.aiAllowed ? null : <span className="tag" data-testid="reader-never-send">Never sent to AI</span>}
                </span>
              ) : null}
              {view.layout.kind === 'conversation' ? `${plural(messageCount, 'message', 'messages')} · ` : ''}Version {view.revision.revisionNo}
              {view.revision.isCurrent ? '' : ' (an earlier version)'} · {sizeWords(view.revision.byteLength)} · {view.marks.length} marked{' '}
              {view.marks.length === 1 ? 'passage' : 'passages'}
              {waiting ? ` · ${waiting} waiting for review` : ''}
              <LinksSummary
                sourceId={view.source.id}
                revisionId={view.revision.isCurrent ? undefined : view.revision.id}
                hrefOf={anchor => `${detailsBase}&fold=${anchor}#${anchor}`}
                loaded={linksRead && recognitionRead ? { links: linksRead, recognition: recognitionRead } : undefined}
              />
            </p>
          </div>
          <p className={s.headActions}>
            {/* The panel's parts are links: they work without JavaScript. Beside the text on a desktop the panel is
                always there and "Details" turns it to its details; on a phone or a tablet it opens the panel as a sheet.
                "Marks" is only for those: on a desktop the marks are already beside the text. */}
            <a className={`button secondary ${s.ghost}`} href={panelHref('details')} data-testid="reader-details-open" aria-current={panel.part === 'details' ? 'true' : undefined}>
              <Icon name="panel" />
              Details<span className="visually-hidden"> of this source</span>
            </a>
            {view.marks.length ? (
              <a className={`button secondary ${s.ghost} ${s.toList}`} href={panelHref('marks')} data-testid="reader-to-list">
                Marks <span className={s.bubble}>{view.marks.length}</span>
              </a>
            ) : null}
            {askable ? (
              // ADR-0020 §9: a chat about this source alone ("One source"); it answers without AI too. The page's one
              // main button.
              <a className="button" href={askHref({ source: view.source.id })} data-testid="reader-ask">
                <Icon name="chat" />
                Ask POII about this source
              </a>
            ) : null}
          </p>
        </div>
        {view.revision.reading ? <FileState sourceId={view.source.id} revision={view.revision} parts={view.parts ?? []} /> : null}
        <OfflineMark item={`source:${view.source.id}`} notKept={sourceNotKept(view.source, text.length)} />
        <RawViewsBar views={rawViews} again={again ? { href: readableCopyPath(view.source.id), from: again.from, to: again.to } : null} />
        {view.marks.length ? (
          // Each count is a filter: a link, so it works without JavaScript; the one in use is aria-current, drawn as the
          // pressed chip. The kinds and "Awaiting review" in words, with the count in a bubble.
          <ul className={s.counts} aria-label="Show marks" data-testid="reader-counts">
            <li className={s.count}>
              <a className="chip" href={href({ page, show: null })} aria-current={show ? undefined : 'true'} data-show="all">
                All marks <span className={s.bubble}>{view.marks.length}</span>
              </a>
            </li>
            {(['decision', 'requirement', 'fact', 'question'] as const).map(k => {
              const n = view.marks.filter(m => m.record.kind === k).length;
              return n || show === k ? (
                <li key={k} className={s.count} data-kind={k}>
                  <a className="chip" href={href({ page, show: k })} aria-current={show === k ? 'true' : undefined} data-show={k}>
                    {recordKindPlurals[k]} <span className={s.bubble}>{n}</span>
                  </a>
                </li>
              ) : null;
            })}
            {waiting || show === 'waiting' ? (
              <li className={s.count} data-state="candidate">
                <a className="chip" href={href({ page, show: 'waiting' })} aria-current={show === 'waiting' ? 'true' : undefined} data-show="waiting">
                  Awaiting review <span className={s.bubble}>{waiting}</span>
                </a>
              </li>
            ) : null}
          </ul>
        ) : null}
        {canPropose && text && !view.marks.length ? (
          // Nothing is marked yet, and with AI off nothing suggests anything: say how, on every screen size, above the
          // text. It goes once something is marked; after that, how to mark is said under the text.
          <p className={s.markHint} data-testid="mark-hint">
            To mark a decision, select its words and choose <strong>Decision</strong>.
          </p>
        ) : null}
        {suggestedCount && !reviewBatch ? (
          // Under 1920 px the topic pane is not shown; this leads to the suggestions in the panel's Details. Dashed, and
          // said in words, like every suggestion.
          <p className={s.suggestedLink}>
            <a href={`${detailsBase}&fold=labels#suggested`} data-testid="reader-suggested">
              {plural(suggestedCount, 'suggestion', 'suggestions')} for labels and folders waiting
            </a>
          </p>
        ) : null}
        {/* After acting on a mark, its outcome shows in the mark's card, beside what to do next (below). */}
        {selected ? null : <PageNotice notice={sp.notice} />}
        {view.revision.isCurrent ? null : (
          <p className="notice warn" role="status">
            You are reading version {view.revision.revisionNo}. <a href={base}>Read the newest version</a>
          </p>
        )}
        {asked.asked && placed ? (
          // The passage a link points to (`?start=&end=`): what is highlighted, where, and, when it cannot be shown
          // exactly as the link names it, why, in plain words. The links work without JavaScript.
          <div
            className={`notice${passageExact(placed, passageCut) ? '' : ' warn'} ${p.notice}`}
            role="status"
            data-testid="passage-notice"
            data-exact={passageExact(placed, passageCut) ? 'true' : 'false'}
          >
            {placed.near ? (
              <strong>The passage this link points to cannot be highlighted.</strong>
            ) : (
              <>
                <strong>The passage this link points to is highlighted{passageIn ? ` ${passageIn}` : ''}:</strong>{' '}
                <span className={p.words} data-testid="passage-words">“{passageQuote}”</span>
              </>
            )}
            {passageSaid.map(note => (
              <p key={note} data-testid="passage-note">{note}</p>
            ))}
            {placed.earlierPage ? (
              <p data-testid="passage-note">
                The passage began on the page before this one. <a href={passageAt(placed.earlierPage)}>Go to the part before</a>
              </p>
            ) : null}
            {placed.laterPage ? (
              <p data-testid="passage-note">
                The passage goes on on the next page. <a href={passageAt(placed.laterPage)} data-testid="passage-rest">Go on to the rest of it</a>
              </p>
            ) : null}
            <p className={p.links}>
              {placed.anchor !== null ? (
                <a href="#span" data-testid="passage-jump">{placed.near ? 'Jump to the nearest place' : 'Jump to the passage'}</a>
              ) : null}
              <a href={href({ page })} data-testid="passage-clear">Read without the highlight</a>
            </p>
          </div>
        ) : asked.asked ? (
          <div className={`notice warn ${p.notice}`} role="status" data-testid="passage-notice" data-exact="false">
            <strong>The passage this link points to is not in this version.</strong> It may come from another version of this source.
            {view.source.revisionCount > 1 ? (
              <p className={p.links}>
                <a href={panelHref('details')}>See the versions of this source</a>
              </p>
            ) : null}
          </div>
        ) : null}
      </header>

      <div className={[s.layout, rawLayoutClass(rawViews)].filter(Boolean).join(' ')}>
        {(showPlace || showTopics) && !rawViews.wide ? (
          // Only on very wide screens (reading.module.css): one sticky column beside the text. Everywhere else the
          // breadcrumb leads to the same folder, and the source's page lists its labels.
          <div className={s.side} data-testid="reader-side">
            {showPlace && place && nearby?.ok ? (
              <nav className={s.place} aria-labelledby="reader-place-title" data-testid="reader-place">
                <h2 id="reader-place-title" className={s.placeTitle}>{place.folder?.name ?? place.project.name}</h2>
                <ol className={s.placeList}>
                  {nearby.data.items.map(({ source }) => (
                    <li key={source.id}>
                      <a href={`/sources/${encodeURIComponent(source.id)}/read`} aria-current={source.id === view.source.id ? 'page' : undefined}>
                        <span className={s.placeItem}>{source.title}</span>
                        <span className={s.placeMeta} data-tone={rowBadge(source).tone}>
                          {formatDay(source.createdAt)} · {rowBadge(source).text}
                        </span>
                      </a>
                    </li>
                  ))}
                </ol>
                {nearby.data.total > nearby.data.items.length ? (
                  <a className={s.placeMore} href={placeHref ?? '/files'}>All {nearby.data.total} in {place.folder?.name ?? place.project.name}</a>
                ) : (
                  <a className={s.placeMore} href={placeHref ?? '/files'}>Open in Files and folders</a>
                )}
              </nav>
            ) : null}
            {showTopics ? (
              <section id="reader-topics" className={s.topics} aria-labelledby="reader-topics-title" data-testid="reader-topics">
                <h2 id="reader-topics-title" className={s.placeTitle}>Topics and tags</h2>
                {topics?.groups.length ? (
                  topics.groups.map(group => (
                    <div key={group.kind} className={s.topicGroup} data-testid="reader-topic-group" data-label-kind={group.kind}>
                      <h3 className={s.topicKind} data-code={group.kind} title={codeTitle(labelKindTerms, group.kind)}>
                        {labelKindGroups.find(g => g.kind === group.kind)?.heading} · {group.labels.length}
                      </h3>
                      <ul className={s.topicList}>
                        {group.labels.map(entry => (
                          <li key={entry.label.id} className={s.topic} data-testid="reader-topic" data-label={entry.label.id}>
                            <a className={s.topicName} href={`/labels/${entry.label.id}`}>
                              {entry.label.name}
                            </a>
                            {entry.onSource ? (
                              <span className={s.topicWhere} data-testid="reader-topic-source">
                                On this source
                                {entry.byRule ? (
                                  <>
                                    {' '}
                                    <CodeTag terms={assignmentMadeByTerms} code="rule" testId="by-rule" />
                                  </>
                                ) : null}
                              </span>
                            ) : null}
                            {entry.passages.slice(0, PASSAGES_SHOWN).map(p => {
                              const link = passageLink(p);
                              return (
                                <a
                                  key={`${p.revisionId}:${p.startChar}:${p.endChar}`}
                                  className={s.topicPassage}
                                  href={link.href}
                                  data-testid="reader-topic-passage"
                                >
                                  {link.text}
                                </a>
                              );
                            })}
                            {entry.passages.length > PASSAGES_SHOWN ? (
                              <a className={s.topicPassage} href={`/labels/${entry.label.id}`}>
                                {plural(entry.passages.length - PASSAGES_SHOWN, 'more passage', 'more passages')}
                              </a>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))
                ) : (
                  <p className={s.topicWhere}>No label is on it yet.</p>
                )}
                {suggested.items.length && !reviewBatch ? (
                  <div className={s.topicSuggested} data-testid="reader-suggestions">
                    <h3 className={s.topicKind}>Suggested · {suggested.total}</h3>
                    <SuggestionList
                      groups={[{ key: 'reader', items: suggested.items.slice(0, SUGGESTIONS_SHOWN) }]}
                      names={names}
                      canConfirm={canConfirm}
                      back={readerBack}
                      hash="reader-topics"
                      label="Suggestions for this source"
                      source={suggestionSource}
                      compact
                    />
                  </div>
                ) : null}
                {suggestedCount ? (
                  <a className={s.placeMore} href={`${detailsBase}&fold=labels#labels`} data-testid="reader-topics-waiting">
                    {plural(suggestedCount, 'suggestion', 'suggestions')} waiting
                  </a>
                ) : null}
              </section>
            ) : null}
          </div>
        ) : null}
        <div className={[s.textCol, rawTextClass(rawViews)].filter(Boolean).join(' ')}>
          {rawViews.replacesText ? null : <article className={s.text} id="reading-text" aria-label="Source text" data-testid="reading-text" data-kind={view.layout.kind}>
            {filePageList ? (
              <FileText parts={view.parts ?? []} page={filePageList[page - 1]!} renderBlock={renderBlock} renderRange={renderRange} />
            ) : shown.length ? (
              foldRuns(shown, part => foldable(part.block)).map(renderRun)
            ) : (
              <p className="hint">{view.revision.reading ? 'There is no text from this file to show.' : 'This version has no text to show.'}</p>
            )}
            {pages > 1 ? (
              <nav className={s.pager} aria-label="Pages of this source">
                {page > 1 ? <a href={href({ page: page - 1 })}>{filePageList ? 'Earlier in the file' : 'Previous page'}</a> : <span />}
                <span data-testid="reader-page">
                  {filePageList ? filePageWords(view.parts ?? [], filePageList[page - 1]!) : `Page ${page} of ${pages}`}
                </span>
                {page < pages ? <a href={href({ page: page + 1 })}>{filePageList ? 'Later in the file' : 'Next page'}</a> : <span />}
              </nav>
            ) : null}
          </article>}
          <RawExportView views={rawViews} revision={view.revision} original={original} />
          {canPropose && view.marks.length ? (
            // How marking works (steps 3 to 5), under the text, once something is marked.
            <p className={s.howTo} data-testid="reader-how">
              To mark something, select its words and choose what they are: a decision, a requirement, a fact or an open
              question. Or give the words a label, or add them to a record you already have. With a keyboard: Tab to the
              text, choose words with the arrow keys (Shift selects more), then Tab to the choices. The{' '}
              {view.layout.kind === 'conversation' ? 'conversation' : 'document'} itself never changes. Works with AI
              switched off.
            </p>
          ) : null}
        </div>

        <aside
          className={s.rail}
          id="reader-panel"
          aria-label="This source: the passage, the marks and the details"
          data-testid="reader-panel"
          data-open={panel.open ? 'true' : 'false'}
          data-part={panel.part}
        >
          <div className={s.panelTop}>
            <nav className={s.seg} aria-label="Parts of the panel" data-testid="panel-parts">
              <a href={panelHref('passage')} aria-current={panel.part === 'passage' ? 'true' : undefined} data-part="passage">
                This passage
              </a>
              <a href={panelHref('marks')} aria-current={panel.part === 'marks' ? 'true' : undefined} data-part="marks">
                Marks <span className={s.bubble}>{view.marks.length}</span>
              </a>
              <a href={panelHref('details')} aria-current={panel.part === 'details' ? 'true' : undefined} data-part="details">
                Details<span className="visually-hidden"> of this source</span>
              </a>
            </nav>
            {panel.open ? (
              // Only on a phone or a tablet, where the panel is a sheet over the page: on a desktop it stays beside the text.
              <a className={s.close} href={closeHref} aria-label="Close the panel" data-testid="panel-close">
                <Icon name="close" />
              </a>
            ) : null}
          </div>
          {detailsOpen ? (
            <ReaderDetails
              view={view}
              versions={versions}
              versionsProblem={sourceDetail && !sourceDetail.ok ? sourceDetail.problem : undefined}
              versionHref={versionHref}
              aiHref={
                canPropose && me.ok && me.data.aiEnabled && view.source.aiAllowed
                  ? aiPageHref(view.source.id, placed && !placed.near ? { start: placed.span.start, end: placed.span.end } : {})
                  : null
              }
              shareHref={me.ok && me.data.allowed?.includes('share') ? sharingHref({ kind: 'conversation', targetId: view.source.id }) : null}
              detail={sourceDetail?.ok ? sourceDetail.data : null}
              actors={detailsOpen ? detailsActors : undefined}
              searchParams={sp}
              writeRecord={writeRecord}
              revisionDraft={draftSpec(person, 'source-revision', [view.source.id], `source:${view.source.id}`, neverSendSource)}
              citing={quotingRecords}
              loaded={{
                labels: ctx?.labels
                  ? { assignments, labels: { ok: true, data: ctx.labels }, suggestions: organising, filing: ctx.filing }
                  : undefined,
                links: ctx?.links,
                linking: ctx && detailsLikely ? linkingOf(ctx) : undefined,
                recognition: recognitionRead,
              }}
              addPassageHref={recordId => `${base}?${view.revision.isCurrent ? '' : `revision=${encodeURIComponent(view.revision.id)}&`}addTo=${recordId}#add-evidence`}
              facts={view.revision.reading ? <FileFacts sourceId={view.source.id} revision={view.revision} /> : undefined}
              technical={view.revision.reading ? <FileTechnical revision={view.revision} codeClass={d.code ?? ''} /> : undefined}
            />
          ) : null}
          {panel.part === 'passage' && addTo ? (
            // `?addTo=<record>` (from a record's page, or the open mark's "Add another passage to this record"): pick a
            // passage of this version by selecting it, or, without JavaScript, by its characters.
            <div className={s.card} data-testid="panel-add-evidence">
              {addTarget && !addTarget.ok ? (
                <ProblemNotice problem={addTarget.problem} title="The record to add a passage to could not be loaded." />
              ) : null}
              {addTarget?.ok && addTarget.data.reviewState === 'rejected' ? (
                <p className="notice warn" role="status">
                  <a href={`/records/${addTarget.data.id}`}>{addTarget.data.title}</a> was rejected, so no more evidence can be added to it.
                </p>
              ) : null}
              {addTarget?.ok && addTarget.data.reviewState !== 'rejected' ? (
                <AddEvidenceForm
                  action={addEvidenceAction}
                  record={{ id: addTarget.data.id, title: addTarget.data.title }}
                  tags={<><CodeTag terms={recordKindTerms} code={addTarget.data.kind} /> <CodeTag terms={reviewStateTerms} code={addTarget.data.reviewState} /></>}
                  sourceId={view.source.id}
                  revisionId={view.revision.id}
                  content={text}
                  initialSpan={placed && !placed.near ? placed.span : null}
                  preId="reading-text"
                />
              ) : null}
              <p className={s.cardNav}>
                <a className={`button secondary ${s.ghost}`} href={closeHref}>Cancel</a>
              </p>
            </div>
          ) : null}
          {panel.part === 'passage' && !newSpan && !selected && !addTo ? (
            // Nothing open: what this part is for, and, when a link points to a passage, that passage and its marks.
            <div className={s.passageEmpty} data-testid="panel-passage-empty">
              {placed && !placed.near ? (
                <>
                  <h2 className={s.partTitle}>The passage this link points to</h2>
                  <p className={s.from}>
                    <span className={s.fromLead}>From the words: </span>
                    <mark className={s.fromWords}>{passageQuote}</mark>
                  </p>
                  {coveringHere.length ? (
                    <ul className={s.markList}>
                      {coveringHere.map(m => (
                        <li key={m.evidenceId}>
                          <a href={href({ mark: m.evidenceId })}>{m.record.title}</a>{' '}
                          <span className={s.rowTags}>
                            <span className="tag kind" data-code={m.record.kind} title={codeTitle(recordKindTerms, m.record.kind)}>
                              {labelOf(recordKindTerms, m.record.kind)}
                            </span>
                            <span className="tag" data-state={stateOf(m)}>{labelOf(markStateTerms, stateOf(m))}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : canPropose && selectParam(`${placed.span.start}-${placed.span.end}`, text.length) ? (
                    <p className={s.cardLinks}>
                      <a href={href({ select: placed.span })}>Mark this passage</a>
                    </p>
                  ) : null}
                </>
              ) : (
                <p className={s.partLead}>
                  {view.marks.length
                    ? 'Open a mark in the text, or one in the list of marks, to see it here with what can be done with it.'
                    : 'Nothing in this version is marked yet.'}
                  {canPropose ? ' Select words in the text to mark them.' : ''}
                </p>
              )}
            </div>
          ) : null}
          {panel.part === 'passage' && newSpan && labelling ? (
            <section className={s.card} id="new-label" data-testid="new-label" aria-labelledby="new-label-title">
              <h2 id="new-label-title" className={s.cardTitle}>Label this passage</h2>
              <blockquote className={s.quote}>{text.slice(newSpan.start, newSpan.end)}</blockquote>
              {canPropose ? (
                <ActionForm action={labelPassageAction} aria-label="Label this passage" className={s.labelForm} testId="new-label-form">
                  <input type="hidden" name="sourceId" value={view.source.id} />
                  <input type="hidden" name="revisionId" value={view.revision.id} />
                  <input type="hidden" name="startChar" value={newSpan.start} />
                  <input type="hidden" name="endChar" value={newSpan.end} />
                  {back()}
                  {/* A label does not touch the marks, so the filter in use stays. */}
                  {show ? <input type="hidden" name="readShow" value={show} /> : null}
                  <label htmlFor="new-label-input">Topic, tag or mention</label>
                  <input
                    id="new-label-input"
                    name="label"
                    list="new-label-choices"
                    maxLength={200}
                    autoComplete="off"
                    required
                    aria-describedby="new-label-hint"
                  />
                  <datalist id="new-label-choices">
                    {labels.filter(l => !l.archivedAt).map(l => (
                      <option
                        key={l.id}
                        value={choiceValue(l, labels)}
                        label={`${labelOf(labelKindTerms, l.kind)}${l.synonyms.length ? ` · also ${l.synonyms.join(', ')}` : ''}`}
                      />
                    ))}
                  </datalist>
                  <p id="new-label-hint" className="hint">
                    Choose a label from the list, by its name or a synonym, or type a new name and make it a tag.
                    {labels.length >= LABEL_CHOICES ? ` The list offers the ${LABEL_CHOICES} most used; type any other label's name to add it.` : ''}
                    {canConfirm ? '' : ' It is saved as a suggestion until a person with authority confirms it.'}
                  </p>
                  <div className={s.labelButtons}>
                    <SubmitButton name="mode" value="existing">Add label</SubmitButton>
                    <SubmitButton className="secondary" name="mode" value="tag">Create as a new tag</SubmitButton>
                  </div>
                </ActionForm>
              ) : (
                <p className="hint">Your access can read but not add labels.</p>
              )}
              <p className={s.cardNav}>
                <a href={href({ page })}>Cancel</a>
                <a href="/labels">All topics and tags</a>
              </p>
            </section>
          ) : null}

          {panel.part === 'passage' && newSpan && citing ? (
            <section className={s.card} id="new-evidence" data-testid="new-evidence" aria-labelledby="new-evidence-title">
              <h2 id="new-evidence-title" className={s.cardTitle}>Add as evidence to an existing record</h2>
              <blockquote className={s.quote}>{text.slice(newSpan.start, newSpan.end)}</blockquote>
              <form method="get" action={`${base}#new-evidence`} className={s.find} role="search" aria-label="Search the records">
                {view.revision.isCurrent ? null : <input type="hidden" name="revision" value={view.revision.id} />}
                {reviewBatch ? <input type="hidden" name="review" value={reviewBatch} /> : null}
                {show ? <input type="hidden" name="show" value={show} /> : null}
                <input type="hidden" name="select" value={`${newSpan.start}-${newSpan.end}`} />
                <input type="hidden" name="cite" value="1" />
                <label htmlFor="new-evidence-find">Find the record</label>
                <input id="new-evidence-find" name="find" type="search" defaultValue={findQuery} maxLength={200} placeholder="Words from its title or text" />
                <button type="submit" className="secondary">Find</button>
              </form>
              {found && !found.ok ? <ProblemNotice problem={found.problem} title="The search did not work." /> : null}
              {findCutAt ? <SearchCutNotice cutAt={findCutAt} found={citeChoices.length > 0} /> : null}
              {citeChoices.length ? (
                <ActionForm action={addEvidenceAction} aria-label="Add the passage as evidence" testId="new-evidence-form">
                  <input type="hidden" name="sourceId" value={view.source.id} />
                  <input type="hidden" name="revisionId" value={view.revision.id} />
                  <input type="hidden" name="startChar" value={newSpan.start} />
                  <input type="hidden" name="endChar" value={newSpan.end} />
                  {back()}
                  <fieldset>
                    <legend>{findQuery ? `Records found for “${findQuery}”` : 'Records marked in this source'}</legend>
                    {citeChoices.map(r => (
                      <label key={r.id} className={s.choice}>
                        <input type="radio" name="recordId" value={r.id} required />{' '}
                        <span>
                          {r.title}{' '}
                          <span className={s.cardHint}>
                            {labelOf(recordKindTerms, r.kind)} · {r.reviewState === 'confirmed' ? 'confirmed' : 'awaiting review'}
                          </span>
                        </span>
                      </label>
                    ))}
                  </fieldset>
                  <SubmitButton>Add as evidence</SubmitButton>
                </ActionForm>
              ) : found?.ok || !findQuery ? (
                <p className="hint" data-testid="new-evidence-none">
                  {findQuery
                    ? 'No record you can add evidence to matches these words. Try other words.'
                    : 'No record is marked in this source yet. Find one by words from its title or text.'}
                </p>
              ) : null}
              <p className="hint">The record keeps the passages it already quotes, and the change is kept in its history.</p>
              <p className={s.cardNav}>
                <a href={href({ page })}>Cancel</a>
              </p>
            </section>
          ) : null}

          {panel.part === 'passage' && newSpan && !labelling && !citing ? (
            <section className={s.card} id="new-mark" data-testid="new-mark" aria-labelledby="new-mark-title">
              <h2 id="new-mark-title" className={s.cardTitle}>Mark this passage</h2>
              <blockquote className={s.quote}>{text.slice(newSpan.start, newSpan.end)}</blockquote>
              {placeAt(newSpan.start, newSpan.end) ? (
                <p className="hint" data-testid="new-mark-place">Where: {placeWords(placeAt(newSpan.start, newSpan.end)!)}</p>
              ) : null}
              {canPropose ? (
                <DraftForm
                  action={markPassageAction}
                  aria-label="Save the marked passage for review"
                  testId="new-mark-form"
                  draft={draftSpec(person, 'source-mark', [view.revision.id, `${newSpan.start}-${newSpan.end}`], `source:${view.source.id}`, neverSendSource)}
                >
                  <input type="hidden" name="sourceId" value={view.source.id} />
                  <input type="hidden" name="revisionId" value={view.revision.id} />
                  <input type="hidden" name="startChar" value={newSpan.start} />
                  <input type="hidden" name="endChar" value={newSpan.end} />
                  {back()}
                  <label htmlFor="new-mark-kind">It is a</label>
                  <select id="new-mark-kind" name="kind" defaultValue={newKind}>
                    {recordKinds.map(k => (
                      <option key={k} value={k}>{labelOf(recordKindTerms, k)}</option>
                    ))}
                  </select>
                  <label htmlFor="new-mark-title-input">Short title</label>
                  <input id="new-mark-title-input" name="title" required maxLength={500} defaultValue={titleFrom(text.slice(newSpan.start, newSpan.end))} />
                  <label htmlFor="new-mark-who">Who said it</label>
                  <select
                    id="new-mark-who"
                    name="whoSaid"
                    defaultValue={newSpeaker?.role === 'assistant' && assistant ? `assistant:${assistant.id}` : 'unknown'}
                  >
                    {assistant ? <option value={`assistant:${assistant.id}`}>{assistant.name}</option> : null}
                    <option value="owner">Me (the owner)</option>
                    <option value="third_party">Someone else</option>
                    <option value="unknown">Not known</option>
                  </select>
                  <p className="hint">
                    {newSpeaker
                      ? `The passage is in message ${newSpeaker.index}, written by ${speakerLabel(view, newSpeaker)}.`
                      : 'Saying who said it is not the same as confirming it.'}
                  </p>
                  <input type="hidden" name="statementMode" value="quoted" />
                  <SubmitButton>Save for review</SubmitButton>
                </DraftForm>
              ) : (
                <p className="hint">Your access can read but not save suggestions.</p>
              )}
              <p className={s.cardNav}>
                <a href={href({ page })}>Cancel</a>
              </p>
            </section>
          ) : null}

          {panel.part === 'passage' && selected ? (
            <section className={s.card} id="mark-card" data-testid="mark-card" aria-labelledby="mark-card-title">
              {/* What was just done to this mark ("Saved for review…", "Confirmed…"). With JavaScript it takes focus
                  (components/ArrivalFocus.tsx), so the next Tab reaches what can be done next, here in the card. */}
              <PageNotice notice={sp.notice} link={replaceHref} />
              {/* The kind, the state and the stage in words (steps 3 to 5): tags, the state in its colour pair. */}
              <p className={s.rowTags}>
                <span className="tag kind" data-code={selected.record.kind} title={codeTitle(recordKindTerms, selected.record.kind)}>
                  {labelOf(recordKindTerms, selected.record.kind)}
                </span>
                <span
                  className={`tag${stateOf(selected) === 'confirmed' ? ' ok' : stateOf(selected) === 'candidate' ? ' warn' : ''}`}
                  data-state={stateOf(selected)}
                  data-code={stateOf(selected)}
                  title={codeTitle(markStateTerms, stateOf(selected))}
                  data-testid="mark-state"
                >
                  {labelOf(markStateTerms, stateOf(selected))}
                </span>
                {selected.record.lifecycleStatus !== 'unknown' ? (
                  <span className="tag" data-code={selected.record.lifecycleStatus} title={codeTitle(lifecycleStatusTerms, selected.record.lifecycleStatus)}>
                    {labelOf(lifecycleStatusTerms, selected.record.lifecycleStatus)}
                  </span>
                ) : null}
              </p>
              <h2 id="mark-card-title" className={s.passageTitle}>{selected.record.title}</h2>
              <div className={s.from} data-testid="mark-words">
                <span className={s.fromLead}>From the words: </span>
                {/* The quoted passage, exactly: a quotation, drawn in the line with the marker. */}
                <blockquote className={s.fromQuote}>
                  <mark className={s.fromWords}>{text.slice(selected.startChar, selected.endChar)}</mark>
                </blockquote>
              </div>
              {selected.anchorResult !== 'exact' ? (
                <p className="notice warn" data-code={selected.anchorResult}>
                  {labelOf(anchorResultTerms, selected.anchorResult)}.{' '}
                  {selected.anchorResult === 'moved'
                    ? 'The source changed and this passage was found again at a new place.'
                    : 'This passage is not in the newest version of the source.'}
                </p>
              ) : null}
              <dl className={s.facts}>
                {placeAt(selected.startChar, selected.endChar) ? (
                  <>
                    <dt>Where</dt>
                    <dd data-testid="mark-place">{placeWords(placeAt(selected.startChar, selected.endChar)!)}</dd>
                  </>
                ) : null}
                <dt>Who said it</dt>
                <dd>
                  {selected.record.statedByDisplayName
                    ? actorName(selected.record.statedByDisplayName)
                    : labelOf(statedRoleTerms, selected.record.statedRole)}{' '}
                  · {midSentence(labelOf(statementModeTerms, selected.record.statementMode))}
                </dd>
                {selectedBlock && (selectedBlock.type === 'message' || pages > 1) ? (
                  <>
                    <dt>Where</dt>
                    <dd data-testid="mark-where">
                      {selectedBlock.type === 'message'
                        ? `Message ${selectedBlock.index}${selectedBlock.at ? `, ${formatTime(selectedBlock.at)}` : ''}`
                        : `Page ${page} of ${pages}`}
                    </dd>
                  </>
                ) : null}
                <dt>Confirmed by</dt>
                <dd data-testid="mark-confirmed-by">
                  {detail?.ok && detail.data.approvals.length
                    ? detail.data.approvals.map(a => `${a.approvedByDisplayName}, ${formatTime(a.approvedAt)}`).join('; ')
                    : 'Not confirmed yet'}
                </dd>
                {detail?.ok && detail.data.supersedes ? (
                  <>
                    <dt>Replaces</dt>
                    <dd>
                      <a href={`/records/${detail.data.supersedes.id}`}>{detail.data.supersedes.title}</a>
                    </dd>
                  </>
                ) : selectedCurrent?.replaced.length ? (
                  // Confirmed as replacing an earlier decision: its approval names it.
                  <>
                    <dt>Replaces</dt>
                    <dd data-testid="mark-replaces">
                      <a href={`/records/${selectedCurrent.replaced[0]!.id}`}>{selectedCurrent.replaced[0]!.title}</a>
                    </dd>
                  </>
                ) : null}
                {detail?.ok && detail.data.supersededBy.length ? (
                  <>
                    <dt>Replaced by</dt>
                    <dd>
                      <a href={`/records/${detail.data.supersededBy[0]!.id}`}>{detail.data.supersededBy[0]!.title}</a>
                    </dd>
                    <dt>Current decision on this</dt>
                    <dd data-testid="mark-current">
                      <a href={`/records/${detail.data.supersededBy[detail.data.supersededBy.length - 1]!.id}`}>
                        {detail.data.supersededBy[detail.data.supersededBy.length - 1]!.title}
                      </a>
                    </dd>
                  </>
                ) : replacedNow.has(selected.recordId) ? (
                  // Replaced by a decision whose approval names this one: the record itself has no successor.
                  <>
                    <dt>Current decision on this</dt>
                    <dd data-testid="mark-current">
                      <a href={`/records/${replacedNow.get(selected.recordId)!.record.id}`}>{replacedNow.get(selected.recordId)!.record.title}</a>
                    </dd>
                  </>
                ) : selected.record.supersededByReviewState === 'candidate' ? (
                  <>
                    <dt>Replacement</dt>
                    <dd>A replacement is waiting for review; until it is confirmed, this one still counts.</dd>
                  </>
                ) : null}
              </dl>
              {selected.record.reviewState === 'candidate' && canConfirm ? (
                <div className={s.actions} data-testid="mark-actions">
                  {askReplace && offer ? (
                    <ReplaceChoice
                      recordId={selected.recordId}
                      choices={offer.shown}
                      total={offer.total}
                      find={replaceFind}
                      back={back(selected.evidenceId)}
                      draft={markDraft('record-replace', selected.recordId)}
                      id="mark-replace"
                      testId="mark-replace"
                    />
                  ) : null}
                  {askReplace ? <PlainConfirmLead /> : null}
                  <div className={s.decide}>
                    <DraftForm action={confirmRecordAction} aria-label="Confirm this record" testId="mark-confirm" draft={markDraft('record-confirm', selected.recordId)}>
                      <input type="hidden" name="recordId" value={selected.recordId} />
                      {back(selected.evidenceId)}
                      <SubmitButton className="secondary">Confirm</SubmitButton>
                      <details className={s.note}>
                        <summary className="fold">Add a note</summary>
                        <label htmlFor="mark-confirm-note">Note (optional)</label>
                        <input id="mark-confirm-note" name="note" maxLength={2000} />
                      </details>
                    </DraftForm>
                    <details className={s.more}>
                      <summary className="fold">Reject</summary>
                    <DraftForm action={rejectRecordAction} aria-label="Reject this record" testId="mark-reject" draft={markDraft('record-reject', selected.recordId)}>
                      <input type="hidden" name="recordId" value={selected.recordId} />
                      {back(selected.evidenceId)}
                      <label htmlFor="mark-reject-reason">Why it is rejected</label>
                      <input id="mark-reject-reason" name="reason" required maxLength={2000} />
                      <SubmitButton className="secondary">Reject</SubmitButton>
                    </DraftForm>
                    <p className="hint">It is kept for history with your reason, and cannot be confirmed afterwards.</p>
                    </details>
                  </div>
                </div>
              ) : null}
              {askEarlier && offer ? (
                <ReplaceEarlier
                  recordId={selected.recordId}
                  choices={offer.shown}
                  total={offer.total}
                  find={replaceFind}
                  back={back(selected.evidenceId)}
                  id="mark-earlier"
                  testId="mark-earlier"
                />
              ) : null}
              {selected.record.reviewState !== 'rejected' && canPropose ? (
                <ActionForm action={setStatusAction} aria-label="Change the stage" className={s.stage} testId="mark-stage">
                  <input type="hidden" name="recordId" value={selected.recordId} />
                  <input type="hidden" name="observedAtStatus" value="unknown" />
                  {back(selected.evidenceId)}
                  <span className={s.stageLabel}>
                    Now:{' '}
                    <span data-code={selected.record.lifecycleStatus} title={codeTitle(lifecycleStatusTerms, selected.record.lifecycleStatus)}>
                      {selected.record.lifecycleStatus === 'unknown'
                        ? 'stage not known'
                        : labelOf(lifecycleStatusTerms, selected.record.lifecycleStatus)}
                    </span>
                  </span>
                  {selected.record.lifecycleStatus !== 'implemented' ? (
                    <SubmitButton className="secondary" name="lifecycleStatus" value="implemented">Mark as done</SubmitButton>
                  ) : null}
                  {selected.record.lifecycleStatus !== 'observed' ? (
                    <SubmitButton className="secondary" name="lifecycleStatus" value="observed">Seen in practice</SubmitButton>
                  ) : null}
                </ActionForm>
              ) : null}
              {selected.record.reviewState === 'confirmed' && stateOf(selected) !== 'replaced' ? (
                <p className={s.cardLinks}>
                  <a href={`/records/${selected.recordId}/supersede`}>Write a replacement</a>
                  <span className={s.cardHint}> A confirmed record is never changed; a replacement keeps its history.</span>
                </p>
              ) : null}
              {alsoHere.length ? (
                <div className={s.also}>
                  <p>Also marked on this passage:</p>
                  <ul>
                    {alsoHere.map(m => (
                      <li key={m.evidenceId}>
                        <a href={href({ mark: m.evidenceId })}>
                          {labelOf(recordKindTerms, m.record.kind)}: {m.record.title}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <p className={s.cardLinks}>
                <a href={`/records/${selected.recordId}`} data-testid="mark-open-record">Open the full record</a>
                {selected.record.reviewState !== 'rejected' ? (
                  <a href={`${base}?${view.revision.isCurrent ? '' : `revision=${encodeURIComponent(view.revision.id)}&`}addTo=${selected.recordId}#add-evidence`} data-testid="mark-add-passage">
                    Add another passage to this record
                  </a>
                ) : null}
              </p>
              <nav className={s.cardNav} aria-label="Move between marks">
                {previous ? <a className={`button secondary ${s.ghost}`} href={href({ mark: previous.evidenceId })} rel="prev">Previous mark</a> : <span />}
                <a className={`button secondary ${s.ghost}`} href={href({ page })} data-testid="mark-close">Close</a>
                {next ? <a className={`button secondary ${s.ghost}`} href={href({ mark: next.evidenceId })} rel="next">Next mark</a> : <span />}
              </nav>
            </section>
          ) : null}

          {panel.part === 'marks' ? (
            <section className={s.marks} id="marks-list" aria-labelledby="marks-list-title" data-testid="marks">
              <p className={s.partLead}>Every record that quotes this source, where its words sit.</p>
              <h2 id="marks-list-title" className={s.partTitle}>
                {show && view.marks.length
                  ? `${show === 'waiting' ? 'Awaiting review' : recordKindPlurals[show]}: ${listed.length} of ${view.marks.length} marked ${view.marks.length === 1 ? 'passage' : 'passages'}`
                  : `${view.marks.length} marked ${view.marks.length === 1 ? 'passage' : 'passages'}`}
              </h2>
              {show && view.marks.length && !listed.length ? (
                <p className="hint">
                  {show === 'waiting'
                    ? 'No marks in this version are awaiting review.'
                    : `No ${recordKindPlurals[show].toLowerCase()} are marked in this version.`}{' '}
                  <a href={href({ page, show: null })}>Show all marks</a>
                </p>
              ) : null}
              {listedHere.length ? (
                // ADR-0023 §6: a row leads with the record's words, then its kind and state as tags.
                <ol className={s.markList} data-testid="mark-list" data-show={show ?? 'all'}>
                  {listedHere.map(m => {
                    const state = stateOf(m);
                    return (
                      <li key={m.evidenceId}>
                        <a className={s.listTitle} href={href({ mark: m.evidenceId })} aria-current={m === selected ? 'true' : undefined}>
                          {m.record.title}
                        </a>
                        <span className={s.rowTags}>
                          <span className="tag kind" data-code={m.record.kind} title={codeTitle(recordKindTerms, m.record.kind)}>
                            {labelOf(recordKindTerms, m.record.kind)}
                          </span>
                          <span className={`tag${state === 'confirmed' ? ' ok' : state === 'candidate' ? ' warn' : ''}`} data-code={state} data-state={state}>
                            {labelOf(markStateTerms, state)}
                          </span>
                        </span>
                      </li>
                    );
                  })}
                </ol>
              ) : listed.length ? (
                <p className="hint">None on this page.</p>
              ) : view.marks.length ? null : (
                <p className="hint">Nothing in this version is marked yet.</p>
              )}
              {listedElsewhere.size ? (
                <ul className={s.markPages} aria-label="Marks on other pages" data-testid="mark-pages">
                  {[...listedElsewhere].sort(([a], [b]) => a - b).map(([p, n]) => (
                    <li key={p}>
                      <a href={href({ page: p })}>
                        Page {p} · {plural(n, 'mark', 'marks')}
                      </a>
                    </li>
                  ))}
                </ul>
              ) : null}

              {view.elsewhere.length ? (
                <details className={s.fold2} data-testid="elsewhere">
                  <summary className="fold">
                    {view.elsewhere.length} {view.elsewhere.length === 1 ? 'passage' : 'passages'} quoted from another version
                  </summary>
                  <ul className={s.markList}>
                    {view.elsewhere.map(e => (
                      <li key={e.evidenceId}>
                        <a className={s.listTitle} href={`/records/${e.recordId}`}>
                          {e.record.title}
                        </a>
                        <span className={s.listKind} data-code={e.anchorResult}>
                          {labelOf(recordKindTerms, e.record.kind)} · {labelOf(anchorResultTerms, e.anchorResult)}
                          {e.revisionNo ? ` · version ${e.revisionNo}` : ''}
                        </span>
                        <span className={s.listQuote}>“{e.excerpt}”</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}

              {view.marks.length && canPropose ? (
                <details className={s.fold2} data-testid="marks-add-passage">
                  <summary className="fold">Add another passage to one of these records</summary>
                  <p className={s.partLead}>
                    Select the words in the text and choose “Add to an existing record”: it lists the records marked here,
                    or finds one by its words. Or open a mark and choose “Add another passage to this record”.
                  </p>
                </details>
              ) : null}

              {outline.length ? (
                <nav className={s.outline} aria-labelledby="reader-outline-title" data-testid="reader-outline">
                  <h2 id="reader-outline-title" className={s.boxTitle}>In this document</h2>
                  <ol className={s.outlineList}>
                    {outline.map(e => (
                      <li key={e.at} data-depth={e.depth}>
                        <a href={`${href({ page: e.page })}#part-${e.at}`}>
                          <span className={s.outlineName}>{e.title}</span>
                          {e.marks ? <span className={s.outlineCount}> · {plural(e.marks, 'mark', 'marks')}</span> : null}
                        </a>
                      </li>
                    ))}
                  </ol>
                </nav>
              ) : null}
            </section>
          ) : null}
          <ReaderKeysHint className={s.shortcutHint} />
        </aside>

        {showPicture && !rawViews.wide ? (
          <aside className={s.picture} aria-labelledby="reader-picture-title" data-testid="reader-picture">
            <h2 id="reader-picture-title" className={s.boxTitle}>The current picture</h2>
            {picture.decided.total ? (
              <>
                <h3 className={s.pictureHead}>Decided now · {picture.decided.total}</h3>
                <ul className={s.pictureList}>
                  {picture.decided.shown.map(d => (
                    <li key={d.record.id}>
                      <a href={`/records/${d.record.id}`}>{d.record.title}</a>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {picture.open.total ? (
              <>
                <h3 className={s.pictureHead}>Still open · {picture.open.total}</h3>
                <ul className={s.pictureList}>
                  {picture.open.shown.map(q => (
                    <li key={q.id}>
                      <a href={`/records/${q.id}`}>
                        {q.title}
                      </a>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {picture.changed.total ? (
              <>
                <h3 className={s.pictureHead}>Changed this week</h3>
                <ul className={s.pictureList}>
                  {picture.changed.shown.map((c, i) => (
                    <li key={`${c.record.id}-${i}`}>
                      <span className={s.pictureKind} data-code={c.changeKind} title={codeTitle(changeKindTerms, c.changeKind)}>
                        {labelOf(changeKindTerms, c.changeKind)}
                      </span>
                      <a href={`/records/${c.record.id}`}>{c.record.title}</a>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            <a className={s.placeMore} href="/picture">Open the whole picture</a>
          </aside>
        ) : null}
      </div>
      <ReaderKeys links={keyLinks} />
      {canPropose ? (
        <SelectToMark
          containerId="reading-text"
          base={href({ page })}
          kinds={recordKinds.map(k => ({ code: k, label: labelOf(recordKindTerms, k) }))}
          ask={askable ? { href: askHref({ source: view.source.id, revision: view.revision.id }), max: ASK_PINNED_MAX } : undefined}
        />
      ) : null}
    </div>
  );
}
