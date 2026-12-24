// Typed links between sources and recognition (ADR-0015 §6), as the source page shows them: how a link reads from one
// source's point of view, the choices of "Add a link", why recognition suggested a link, how much of a text POII
// already holds, and the address that carries the links section's state (so it all works without JavaScript).
// Pure: no API calls, so it runs on the server and in unit tests alike.
import type { LinkKind, LinkView, ReaderContextResponse, RecognitionView, SearchResponse, SourceView } from '@poii/contracts';
import type { Result } from './api';
import { identifierKindTerms, labelOf, linkKindPhrases } from './labels';

const KINDS = Object.keys(linkKindPhrases) as LinkKind[];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An id from a form field or the address, lowercased; anything else is undefined. */
export function linkIdParam(value: string | string[] | undefined | null): string | undefined {
  const v = (Array.isArray(value) ? value[0] : value)?.trim();
  return v && UUID.test(v) ? v.toLowerCase() : undefined;
}

/** The phrase for a kind, from this source (`outgoing`) or to it. A kind this web app does not know yet reads plainly. */
function phraseOf(kind: string, outgoing: boolean): string {
  const known = (linkKindPhrases as Record<string, { fromThis: string; toThis: string }>)[kind];
  if (known) return outgoing ? known.fromThis : known.toThis;
  const words = kind.replace(/_/g, ' ');
  return outgoing ? `This ${words} {other}` : `{other} ${words} this`;
}

export type LinkReading = {
  /** The source at the other end. */
  other: { id: string; title: string };
  /** This source is the from-source. */
  outgoing: boolean;
  /** The words before and after the other source's title: "This replaces " + X + "", or "" + X + " replaces this". */
  before: string;
  after: string;
};

/** A link as it reads on the page of `sourceId`: "This replaces X", "Y replaces this", "Same as Z". */
export function readLink(link: Pick<LinkView, 'kind' | 'fromSource' | 'toSource'>, sourceId: string): LinkReading {
  const outgoing = link.fromSource.id === sourceId;
  const other = outgoing ? link.toSource : link.fromSource;
  const [before = '', after = ''] = phraseOf(link.kind, outgoing).split('{other}');
  return { other, outgoing, before, after };
}

/** The same as one line of text, the other source's title in quotation marks: This replaces “Policy 2025”. */
export function linkSentence(kind: string, outgoing: boolean, otherTitle: string): string {
  return phraseOf(kind, outgoing).replace('{other}', `“${otherTitle}”`);
}

/**
 * The choices of "How are they linked?", read from this source's point of view: every kind, both ways except "same
 * as". The value is the kind, then `:from` when this source is the from-source or `:to` when it is the to-source.
 */
export function linkChoices(otherTitle: string): { value: string; text: string }[] {
  return KINDS.flatMap(kind =>
    kind === 'same_as'
      ? [{ value: kind, text: linkSentence(kind, true, otherTitle) }]
      : [
          { value: `${kind}:from`, text: linkSentence(kind, true, otherTitle) },
          { value: `${kind}:to`, text: linkSentence(kind, false, otherTitle) },
        ],
  );
}

/** Reads a choice back: the kind, and whether this source is the from-source. Anything else is null. */
export function parseLinkChoice(value: string): { kind: LinkKind; thisIsFrom: boolean } | null {
  const [kind, side, ...rest] = value.trim().split(':');
  if (rest.length || !(KINDS as string[]).includes(kind ?? '')) return null;
  if (kind === 'same_as') return side === undefined ? { kind, thisIsFrom: true } : null;
  if (side !== 'from' && side !== 'to') return null;
  return { kind: kind as LinkKind, thisIsFrom: side === 'from' };
}

/** An identifier as a person reads it: a title and author pair ("title|author") becomes “title” by author. */
export function identifierText(identifier: { kind: string; value: string }): string {
  if (identifier.kind !== 'title_author') return identifier.value;
  const at = identifier.value.lastIndexOf('|');
  return at > 0 ? `“${identifier.value.slice(0, at)}” by ${identifier.value.slice(at + 1)}` : identifier.value;
}

/** The label of an identifier kind inside a sentence: "link", "title and author"; "DOI" and "ISBN" keep their capitals. */
export function identifierWord(kind: string): string {
  const label = labelOf(identifierKindTerms, kind);
  return label === label.toUpperCase() ? label : label.toLowerCase();
}

/** "link example.org/a", "DOI 10.1000/xyz": what a level 5 match shares. */
const sharedIdentifier = (identifier: { kind: string; value: string }) => `${identifierWord(identifier.kind)} ${identifierText(identifier)}`;

/** Why recognition suggested a link (`LinkView.basis`: `{ level, identifiers? }`), in plain words with the level. */
export function basisReason(basis: Record<string, unknown>): string | null {
  const level = typeof basis.level === 'number' ? basis.level : null;
  if (level === null) return null;
  const identifiers = Array.isArray(basis.identifiers)
    ? basis.identifiers.filter((i): i is { kind: string; value: string } => !!i && typeof i.kind === 'string' && typeof i.value === 'string')
    : [];
  switch (level) {
    case 1:
      return 'Exactly the same bytes (recognition level 1).';
    case 2:
      return 'The same text, saved differently: only line endings, spaces and the like differ (recognition level 2).';
    case 5:
      return identifiers.length
        ? `The same source: the same ${identifiers.map(sharedIdentifier).join(', the same ')} (recognition level 5).`
        : 'The same source: the same link, DOI, ISBN, or title and author (recognition level 5).';
    default:
      return `Recognition level ${level}.`;
  }
}

type Overlap = Pick<RecognitionView['overlap'], 'share' | 'sharedPassageCount' | 'comparedPassageCount' | 'sourceCount' | 'minPassageChars'>;

/** "82%"; "less than 1%" or "more than 99%" where rounding would claim none or all. */
export function sharePercent(overlap: Pick<Overlap, 'share' | 'sharedPassageCount' | 'comparedPassageCount'>): string {
  const percent = Math.round(overlap.share * 100);
  if (overlap.sharedPassageCount > 0 && percent === 0) return 'less than 1%';
  if (overlap.sharedPassageCount < overlap.comparedPassageCount && percent === 100) return 'more than 99%';
  return `${percent}%`;
}

/** The bar's width in steps of 5 (0 to 100); at least one step when anything is shared. */
export function shareStep(overlap: Pick<Overlap, 'share' | 'sharedPassageCount'>): number {
  const step = Math.round(Math.min(1, Math.max(0, overlap.share)) * 20) * 5;
  return step === 0 && overlap.sharedPassageCount > 0 ? 5 : step;
}

const parts = (n: number) => (n === 1 ? 'paragraph or message' : 'paragraphs and messages');

/** How much of this text POII already holds, as one plain sentence. */
export function shareSentence(overlap: Overlap): string {
  const { comparedPassageCount: compared, sharedPassageCount: shared } = overlap;
  if (compared === 0) {
    return `Nothing in this text is long enough to compare: POII compares paragraphs and messages of at least ${overlap.minPassageChars} characters.`;
  }
  const its = compared === 1 ? 'its one paragraph or message' : `its ${compared} ${parts(compared)}`;
  if (shared === 0) return `None of this text is anywhere else in POII yet. POII compared ${its}.`;
  const where = overlap.sourceCount === 1 ? 'another source' : 'other sources';
  const of = compared === 1 ? its : shared === compared ? `all of ${its}` : `${shared} of ${its}`;
  return `${capitalise(sharePercent(overlap))} of this text is already in POII: ${of} ${shared === 1 ? 'is' : 'are'} also in ${where}.`;
}

/** "82% already in POII" for the reading view's header; null when nothing is shared. */
export function shareShort(overlap: Pick<Overlap, 'share' | 'sharedPassageCount' | 'comparedPassageCount'>): string | null {
  return overlap.sharedPassageCount > 0 ? `${sharePercent(overlap)} already in POII` : null;
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The reading view's short summary: "3 links · 1 suggested link waiting · 82% already in POII"; null when nothing. */
export function linksSummary(confirmed: number, waiting: number, share: string | null): string | null {
  const bits = [
    confirmed ? `${confirmed} ${confirmed === 1 ? 'link' : 'links'}` : null,
    waiting ? `${waiting} suggested ${waiting === 1 ? 'link' : 'links'} waiting` : null,
    share,
  ].filter((b): b is string => !!b);
  return bits.length ? bits.join(' · ') : null;
}

/** Fixed notices after acting on a link (`?linked=<key>`). The address only ever carries the key. */
const linkedNotices: Record<string, string> = {
  added: 'Linked. Neither source changed.',
  suggested: 'Suggested. It waits until a person with authority confirms or rejects it. Neither source changed.',
  confirmed: 'Confirmed. The link counts now. Neither source changed.',
  rejected: 'Rejected. POII will not suggest this link again. Neither source changed.',
  removed: 'Link removed. Neither source changed.',
};

export function linkedNotice(key: string | string[] | undefined): string | null {
  return typeof key === 'string' ? (linkedNotices[key] ?? null) : null;
}

/** The address state of the links section, besides the page's own `revision` and `addTo`, which it keeps. */
export type LinksPlace = { revision?: string; addTo?: string; linkq?: string; linkTo?: string; linked?: string };

/** The source page with the links section's state in the address, at `#links` (or another anchor). */
export function sourceLinksHref(sourceId: string, place: LinksPlace = {}, anchor = 'links'): string {
  const search = new URLSearchParams();
  for (const key of ['revision', 'addTo', 'linkq', 'linkTo', 'linked'] as const) {
    const value = place[key];
    if (value) search.set(key, value);
  }
  const qs = search.toString();
  return `/sources/${encodeURIComponent(sourceId)}${qs ? `?${qs}` : ''}#${anchor}`;
}

/** Every word of the query in the title, ignoring case: how "Add a link" finds a source by its title. */
export function titleMatches(title: string, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const t = title.toLowerCase();
  return words.length > 0 && words.every(w => t.includes(w));
}

/**
 * "Link to another source" in the Reader's one call (GET /v1/sources/:id/reader): the words to find a source by, or the
 * one chosen, as SourceLinks reads them from the address.
 */
export function linkingQuery(sp: Record<string, string | string[] | undefined>): { linkq?: string; linkTo?: string } {
  const raw = sp.linkq;
  const q = ((Array.isArray(raw) ? raw[0] : raw) ?? '').trim().slice(0, 200);
  const linkTo = linkIdParam(sp.linkTo);
  return { linkq: q && !linkTo ? q : undefined, linkTo };
}

/** What SourceLinks takes from the Reader's context for the link being made. */
export function linkingOf(ctx: Pick<ReaderContextResponse, 'linkFind' | 'linkTo'>): {
  find: { byTitle: SourceView[]; byText: Result<SearchResponse> } | null;
  chosen: SourceView | null;
} {
  const byText = ctx.linkFind?.byText;
  return {
    find: ctx.linkFind && byText
      ? {
        byTitle: ctx.linkFind.byTitle,
        byText: 'problem' in byText
          ? { ok: false, problem: { code: byText.problem.error, message: byText.problem.message, status: byText.problem.status } }
          : { ok: true, data: byText },
      }
      : null,
    chosen: ctx.linkTo,
  };
}
