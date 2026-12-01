// ADR-0015 §6, recognition level 5: the same source, by what identifies it. Pure.
//
// - Links are cleaned: scheme, "www.", a trailing slash, the fragment, default ports and tracking parameters
//   (utm_*, fbclid, gclid and the like) go, and the rest of the query is sorted.
// - DOIs are case-insensitive and kept lowercased.
// - ISBN-10s become ISBN-13s, and only numbers with a valid check digit count.
// - Title and author pair only when the origin names an author.
// Identifiers come from the source's origin. A document's own text adds DOIs and ISBNs found near its start (front
// matter). A conversation's text never does: a DOI pasted into a chat mentions a paper, it is not that paper.
export type IdentifierKind = 'url' | 'doi' | 'isbn' | 'title_author';
export interface Identifier {
  kind: IdentifierKind;
  value: string;
}

/** How much of a document's start is read for DOIs and ISBNs. */
export const FRONT_MATTER_CHARS = 3000;
const MAX_VALUE = 500;
const TRACKING = /^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|yclid|ref_src|ref_url|_hsenc|_hsmi|si)$/i;

/** A link reduced to what identifies the page, or null when it is not an http(s) link. */
export function cleanUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  if (!host) return null;
  const port = url.port && url.port !== '80' && url.port !== '443' ? `:${url.port}` : '';
  const params = [...url.searchParams.entries()].filter(([k]) => !TRACKING.test(k))
    .sort(([a, x], [b, y]) => (a === b ? x.localeCompare(y) : a.localeCompare(b)));
  const query = params.length ? `?${new URLSearchParams(params).toString()}` : '';
  const path = url.pathname.replace(/\/+$/, '');
  return `${host}${port}${path}${query}`.slice(0, MAX_VALUE);
}

const DOI = /\b(10\.\d{4,9}\/[^\s"'<>]+)/gi;
const TRAILING = new Set(['.', ',', ';', ':', ')', ']', '}']);

/** A DOI without the punctuation that ends the sentence around it. A loop, not a regular expression: linear on any input. */
function trimTrailing(value: string): string {
  let end = value.length;
  while (end > 0 && TRAILING.has(value[end - 1]!)) end--;
  return value.slice(0, end);
}

/** DOIs in a text, lowercased, without trailing punctuation. */
export function findDois(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(DOI)) {
    const doi = trimTrailing(m[1]!).toLowerCase();
    if (doi.length > 7 && doi.length <= MAX_VALUE) out.add(doi);
  }
  return [...out];
}

function isbn13Check(digits12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(digits12[i]) * (i % 2 ? 3 : 1);
  return String((10 - (sum % 10)) % 10);
}

/** An ISBN as its ISBN-13 digits, or null when the check digit is wrong. */
export function normaliseIsbn(raw: string): string | null {
  const s = raw.replace(/[\s-]/g, '').toUpperCase();
  if (/^\d{13}$/.test(s)) return (s.startsWith('978') || s.startsWith('979')) && isbn13Check(s.slice(0, 12)) === s[12] ? s : null;
  if (/^\d{9}[\dX]$/.test(s)) {
    let sum = 0;
    for (let i = 0; i < 10; i++) sum += (s[i] === 'X' ? 10 : Number(s[i])) * (10 - i);
    if (sum % 11 !== 0) return null;
    const twelve = `978${s.slice(0, 9)}`;
    return twelve + isbn13Check(twelve);
  }
  return null;
}

const ISBN = /\bISBN(?:-1[03])?:?\s*((?:97[89][\s-]?)?(?:\d[\s-]?){9}[\dXx])\b/g;

/** ISBNs a text names as such ("ISBN 978-…", "ISBN-10: …"), as ISBN-13 digits. */
export function findIsbns(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(ISBN)) {
    const isbn = normaliseIsbn(m[1]!);
    if (isbn) out.add(isbn);
  }
  return [...out];
}

/** Lowercase letters and digits, accents removed, single spaces: for comparing titles and names. */
export function foldWords(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const strings = (value: unknown): string[] =>
  typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/** Every identifier of one revision of a source. `conversation`: the text reads as a conversation (its passages are messages). */
export function identifiersOf(input: { title: string; origin: Record<string, unknown>; text: string; conversation: boolean }): Identifier[] {
  const out = new Map<string, Identifier>();
  const add = (kind: IdentifierKind, value: string | null) => {
    if (value) out.set(`${kind}\u0000${value}`, { kind, value });
  };
  const o = input.origin;
  for (const key of ['url', 'canonicalUrl', 'sourceUrl', 'link']) for (const u of strings(o[key])) add('url', cleanUrl(u));
  for (const d of strings(o.doi)) for (const doi of findDois(d.startsWith('10.') ? d : d.replace(/^.*?(10\.)/, '$1'))) add('doi', doi);
  for (const i of strings(o.isbn)) add('isbn', normaliseIsbn(i));
  const author = strings(o.author ?? o.authors)[0];
  const title = foldWords(typeof o.title === 'string' ? o.title : input.title);
  if (author && title) add('title_author', `${title}|${foldWords(author)}`.slice(0, MAX_VALUE));
  if (!input.conversation) {
    const front = input.text.slice(0, FRONT_MATTER_CHARS);
    for (const doi of findDois(front)) add('doi', doi);
    for (const isbn of findIsbns(front)) add('isbn', isbn);
  }
  return [...out.values()];
}
