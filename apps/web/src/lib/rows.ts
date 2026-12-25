// Rows that lead with the words (ADR-0023 §6): what a record row and a change row show, worked out from what the API
// gives. A row opens with what was said or the title, then where and when; kinds and states come after, as tags that
// keep their codes (ADR-0014 §1). Pure: no API calls, so it runs on the server and in unit tests alike.
import type { ChangeView, EvidenceView, RecordCurrentFacts, RecordPlace, RecordSummary } from '@poii/contracts';
import { filesHref, pathText } from './files';

/** The one name of the link from a record to the place it was said, on every list and page. */
export const READ_WHERE_SAID = 'Read it where it was said';

/** How much of a quote a row shows before it is cut. */
export const ROW_QUOTE_CHARS = 240;

/**
 * A quote for a row: on one line, cut at a word near `max` characters. The ellipsis is there only when something was
 * left out, so a short quote is shown exactly as it was said.
 */
export function shortQuote(text: string, max = ROW_QUOTE_CHARS): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trim()}…`;
}

type QuotedEvidence = Pick<EvidenceView, 'id' | 'sourceId' | 'sourceTitle' | 'revisionId' | 'available' | 'role' | 'locator' | 'retold'>;

/**
 * The reading view at the passage a record quotes: that version of the source, with the record's mark picked. Null
 * when the source is gone, so a row can say so instead of linking nowhere.
 */
export function readWhereSaidHref(e: Pick<QuotedEvidence, 'id' | 'sourceId' | 'revisionId' | 'available' | 'locator'>): string | null {
  if (!e.available || !e.sourceId) return null;
  const revision = e.revisionId ?? e.locator.revisionId;
  return `/sources/${e.sourceId}/read?revision=${revision}&mark=${e.id}#mark-${e.id}`;
}

/** The quote under a record's sentence: the words, where they are from and the way back to them. */
export type RowQuote = {
  /** The passage as it was said, already shortened for the row; null when its source was deleted, so it is not shown. */
  text: string | null;
  /** The source's title; null when it is not known. */
  sourceTitle: string | null;
  /** An assistant retold the chat it is from (ADR-0026): the row says so beside the source. */
  retold?: true;
  /** The exact place in the reading view; null when the source is no longer available. */
  href: string | null;
};

/**
 * The quote a row shows for a record: its main evidence (the first one marked so, else the first it has). Null when
 * the record quotes nothing, or when the list's API does not say what it quotes: the row then shows no quote, never
 * an invented one.
 */
export function rowQuote(evidence: QuotedEvidence | readonly QuotedEvidence[] | null | undefined): RowQuote | null {
  const list = !evidence ? [] : Array.isArray(evidence) ? (evidence as readonly QuotedEvidence[]) : [evidence as QuotedEvidence];
  const e = list.find(x => x.role === 'primary') ?? list[0];
  if (!e) return null;
  // A deleted source's words are no longer shown anywhere (as on the record's page); the row says so instead.
  if (!e.available) return { text: null, sourceTitle: e.sourceTitle, href: null };
  const text = shortQuote(e.locator.excerpt);
  return text ? { text, sourceTitle: e.sourceTitle, href: readWhereSaidHref(e), ...(e.retold ? { retold: true as const } : {}) } : null;
}

/**
 * The note a change carries, when a person wrote it. POII writes its own notes on what it does by itself (an AI
 * extraction: "AI extraction, preview <id> (<provider> <model>)"; a chat's proposal: "Ask POII proposal 2 of chat
 * <id>, …"): those hold ids and model codes, which a row never shows (ADR-0023 §6), and the record's history keeps
 * them. Null for those, and for no note.
 */
export function personNote(note: string | null | undefined): string | null {
  const text = note?.trim();
  if (!text) return null;
  if (/^AI extraction, preview /.test(text) || /^Ask POII proposal \d+ of chat /.test(text)) return null;
  return text;
}

/** Where a row says its record belongs: the project, and the folder in it when there is one. */
export type RowProject = { name: string; href: string };

/**
 * The project a row names: the first place the sources it quotes are filed (the API lists home projects first). Null
 * when it is filed nowhere, or when the list's API does not say.
 */
export function rowProject(places: readonly RecordPlace[] | null | undefined): RowProject | null {
  const place = places?.[0];
  if (!place) return null;
  return {
    name: pathText([place.projectName, place.folderPath ?? '']),
    href: filesHref({ project: place.projectId, folder: place.folderId ?? undefined }),
  };
}

/**
 * What happened to a record, as the words that follow its title in a sentence: “Title” was confirmed. The kind of
 * change stays a tag after the sentence, with its code. A kind this web app does not know yet reads plainly.
 */
export function changeWords(changeKind: ChangeView['changeKind'] | string): string {
  switch (changeKind) {
    case 'create':
      return 'was saved';
    case 'edit':
      return 'had its wording or details changed';
    case 'confirm':
      return 'was confirmed';
    case 'reject':
      return 'was rejected';
    case 'supersede':
      return 'was linked as the replacement of an earlier record';
    case 'status':
      return 'had its stage changed';
    case 'evidence':
      return 'had its quoted passages changed';
    default:
      return 'was changed';
  }
}

type Stands = Pick<RecordSummary, 'lifecycleStatus' | 'observedAtStatus'>;

/** Whether a row shows its stage: "Stage not known" on every row of a list says nothing. The record's page shows it. */
export const showsStage = (record: Pick<Stands, 'lifecycleStatus'>): boolean => record.lifecycleStatus !== 'unknown';

/**
 * Whether a row shows if a record was seen in practice. "Never checked" says something only once somebody keeps track
 * of the record: its stage was set, or times were given for when it was seen ("not known" and "not applicable" are what
 * a record starts with).
 */
export const showsStaleness = (record: Stands, label: RecordCurrentFacts['staleness']['label']): boolean =>
  label !== 'unknown' || showsStage(record) || record.observedAtStatus === 'known' || record.observedAtStatus === 'conflicting';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]{12,}$/i;
const CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

/**
 * Whether a row's first words break the rule: an id, a hash, a code (`third_party`), or one of the words POII uses for
 * a kind or a state (`taken`, compared without capitals). The browser tests ask this of every row of every list.
 */
export function leadsWithCode(firstText: string, taken: readonly string[] = []): boolean {
  const text = firstText.replace(/\s+/g, ' ').trim();
  if (!text) return true;
  if (UUID.test(text) || HEX.test(text) || CODE.test(text)) return true;
  const lower = text.toLowerCase();
  return taken.some(word => word.toLowerCase() === lower);
}
