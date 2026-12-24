// ADR-0025 §9, "a query to load one part": one page of a revision as the Reader shows it (`GET /v1/sources/:id/reading/page`,
// packages/contracts `ReadingPageView`). The pages are worked out here from the whole text, by the code the web app
// draws them with (`@poii/contracts/reader`), and only the page asked for is sent: its text, blocks and marks, and what
// the Reader says of the whole (counts, the outline, the way to the next mark). Pure.
import { READING_LISTED_MAX, type ReadingElsewhere, type ReadingMark, type ReadingPageQuery, type ReadingPageView, type ReadingPart } from '@poii/contracts';
import {
  PAGE_WEIGHT, SMALL_PAGE_WEIGHT, fileLayout, filePageWords, filePages, lineOfOffset, mainPartKind, markdownSpans, noTextNamed, outlineOf, pageOf,
  passageRequest, placePassage, readingPages, type FilePage, type ReadingPage,
} from '@poii/contracts/reader';
import { placeOf } from './place.js';
import { readingLayout, type ReadingLayout } from './reading-layout.js';

/** The longest passage that can be picked: a locator's excerpt limit. */
const MAX_PICKED = 4000;

export type ReadingPageInput = {
  text: string;
  origin: Record<string, unknown>;
  /** The map of a file that is not text; undefined for text. */
  parts: ReadingPart[] | undefined;
  /** Every mark of the revision, ordered by startChar. */
  marks: ReadingMark[];
  elsewhere: ReadingElsewhere[];
  query: ReadingPageQuery;
};
export type ReadingPageParts = Omit<ReadingPageView, 'source' | 'revision'>;

const overlaps = (m: ReadingMark, start: number, end: number) => m.startChar < end && m.endChar > start;

/** `select=start-end`: a passage within the text, short enough to quote; null otherwise. */
function pickedSpan(select: string | undefined, length: number): { start: number; end: number } | null {
  if (!select) return null;
  const [start, end] = select.split('-').map(Number) as [number, number];
  return start < end && end <= length && end - start <= MAX_PICKED ? { start, end } : null;
}

/** The message a passage starts in. */
function messageAt(layout: ReadingLayout, start: number, end: number): NonNullable<ReadingPageView['opened']>['message'] {
  const block = layout.blocks.find(b => b.start <= start && start < b.end);
  return block?.type === 'message' ? { index: block.index, role: block.role, speaker: block.speaker, at: block.at, whole: end <= block.end } : null;
}

/** The pages other than `page` on which listed marks start: the READING_LISTED_MAX nearest to it, in order. */
function otherPages(perPage: ReadonlyMap<number, number>, page: number): { pages: ReadingPageView['marked']['pages']; morePages: number } {
  const others = [...perPage].filter(([p]) => p !== page);
  const pages = others
    .sort(([a], [b]) => Math.abs(a - page) - Math.abs(b - page) || a - b)
    .slice(0, READING_LISTED_MAX)
    .sort(([a], [b]) => a - b)
    .map(([p, marks]) => ({ page: p, marks }));
  return { pages, morePages: others.length - pages.length };
}

export function readingPage({ text, origin, parts, marks, elsewhere, query }: ReadingPageInput): ReadingPageParts {
  const file = parts ? fileLayout(parts, text) : null;
  const layout: ReadingLayout = file?.layout ?? readingLayout(text, origin);
  const styled = file ? [] : markdownSpans(text);
  const budget = query.size === 'small' ? SMALL_PAGE_WEIGHT : PAGE_WEIGHT;
  const byFile: FilePage[] | null = file?.paged ? filePages(parts!, file, text, marks, budget) : null;
  const pageList: ReadingPage[] = byFile ?? readingPages(layout.blocks, text, marks, styled, budget);

  // What the address opens, in this order: a picked passage, an open mark, the passage a link points to, a page.
  const picked = pickedSpan(query.select, text.length);
  const selected = !picked && query.mark ? marks.find(m => m.evidenceId === query.mark) : undefined;
  const open = picked ?? (selected ? { start: selected.startChar, end: selected.endChar } : null);
  const asked = open ? ({ asked: false } as const) : passageRequest(query.start, query.end, text.length);
  const placed = asked.asked && asked.span ? placePassage(layout.blocks, text, pageList, asked.span, query.page) : null;
  const page = open ? pageOf(pageList, open.start) : placed ? placed.page : Math.min(query.page ?? 1, pageList.length);
  const shownPage = pageList[page - 1]!;

  // One stretch of the raw text holds everything the page draws; its offsets stay the whole text's.
  const ranges = shownPage.parts.flatMap(p => p.block.ranges);
  const from = ranges.length ? Math.min(...ranges.map(r => r[0])) : 0;
  const to = ranges.length ? Math.max(...ranges.map(r => r[1])) : 0;

  const keeps = (m: ReadingMark) =>
    !query.show || (query.show === 'waiting' ? m.record.reviewState === 'candidate' : m.record.kind === query.show);
  const listed = marks.filter(keeps);
  const perPage = new Map<number, number>();
  for (const m of listed) {
    const p = pageOf(pageList, m.startChar);
    perPage.set(p, (perPage.get(p) ?? 0) + 1);
  }
  const kinds: ReadingPageView['marked']['kinds'] = {};
  for (const m of marks) kinds[m.record.kind] = (kinds[m.record.kind] ?? 0) + 1;
  const order = selected && !listed.includes(selected) ? marks : listed;
  const position = selected ? order.indexOf(selected) : -1;

  const records = new Map<string, NonNullable<ReadingPageView['records']>[number]>();
  if (query.records === '1') {
    for (const { record: r } of marks) {
      if (records.size >= READING_LISTED_MAX) break;
      if (r.reviewState !== 'rejected') records.set(r.id, { id: r.id, title: r.title, kind: r.kind, reviewState: r.reviewState });
    }
  }
  const placeAt = (start: number, end: number) => (parts ? placeOf(parts, text, start, end) : null);

  return {
    kind: layout.kind,
    format: layout.format,
    messages: layout.blocks.reduce((n, b) => n + (b.type === 'message' ? 1 : 0), 0),
    length: text.length,
    page,
    pages: pageList.length,
    bounds: { start: page === 1 ? 0 : shownPage.start, end: pageList[page]?.start ?? text.length + 1 },
    text: { start: from, line: lineOfOffset(text, from), text: text.slice(from, to) },
    shown: byFile ? [] : shownPage.parts,
    styled: styled.filter(s => s.start < to && s.end > from),
    file: parts
      ? {
        sections: byFile ? byFile[page - 1]!.sections : null,
        words: byFile ? filePageWords(parts, byFile[page - 1]!) : null,
        main: mainPartKind(parts),
        noText: noTextNamed(parts),
      }
      : null,
    marks: marks.filter(m => overlaps(m, from, to) || pageOf(pageList, m.startChar) === page || (open !== null && overlaps(m, open.start, open.end))),
    marked: {
      total: marks.length,
      waiting: marks.filter(m => m.record.reviewState === 'candidate').length,
      kinds,
      listed: listed.length,
      first: listed[0]?.evidenceId ?? null,
      last: listed[listed.length - 1]?.evidenceId ?? null,
      previous: position > 0 ? order[position - 1]!.evidenceId : null,
      next: position >= 0 ? order[position + 1]?.evidenceId ?? null : null,
      ...otherPages(perPage, page),
      copyRecords: new Set(marks.filter(m => m.record.aiAllowed && m.record.reviewState !== 'rejected').map(m => m.recordId)).size,
    },
    records: query.records === '1' ? [...records.values()] : null,
    opened: open
      ? {
        by: picked ? 'select' : 'mark', ...open, text: text.slice(open.start, open.end), place: placeAt(open.start, open.end),
        message: messageAt(layout, open.start, open.end),
      }
      : null,
    passage: asked.asked
      ? {
        cut: asked.span ? asked.cut : false,
        placed: placed
          ? {
            span: placed.span, here: placed.here, anchor: placed.anchor, near: placed.near, speakerLine: placed.speakerLine,
            messages: placed.messages.length > 1 ? [placed.messages[0]!, placed.messages[placed.messages.length - 1]!] : placed.messages,
            earlierPage: placed.earlierPage, laterPage: placed.laterPage,
            place: placed.near ? null : placeAt(placed.span.start, placed.span.end),
          }
          : null,
      }
      : null,
    outline: outlineOf(layout, text, marks, pageList),
    elsewhere: { total: elsewhere.length, shown: elsewhere.slice(0, READING_LISTED_MAX) },
  };
}
