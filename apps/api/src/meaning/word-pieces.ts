// ADR-0028: text to the token ids all-MiniLM-L6-v2 was trained on (BERT's uncased WordPiece), written out here because it
// is small and a tokeniser library is not. Checked against the model's own tokeniser in test/meaning.unit.test.ts. Pure.

/** The most tokens the model reads at once, [CLS] and [SEP] included (its authors' own setting). */
export const MAX_TOKENS = 256;
/** A text longer than one window is read in several; the rest of a text past this many windows is not read. */
export const MAX_WINDOWS = 6;
const LONGEST_WORD = 100;

export interface Vocabulary {
  ids: ReadonlyMap<string, number>;
  cls: number;
  sep: number;
  unknown: number;
}

export function readVocabulary(text: string): Vocabulary {
  const ids = new Map<string, number>();
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  lines.forEach((line, i) => ids.set(line.replace(/\r$/, ''), i));
  const special = (name: string) => {
    const id = ids.get(name);
    if (id === undefined) throw new Error(`The vocabulary has no ${name}`);
    return id;
  };
  return { ids, cls: special('[CLS]'), sep: special('[SEP]'), unknown: special('[UNK]') };
}

/** BERT counts every ASCII symbol as punctuation, also those Unicode does not ($, +, <, =, >, ^, `, |, ~). */
const PUNCTUATION = /[\p{P}$+<=>^`|~]/u;
const CJK = /[\u4e00-\u9fff\u3400-\u4dbf\u{20000}-\u{2a6df}\u{2a700}-\u{2b73f}\u{2b740}-\u{2b81f}\u{2b820}-\u{2ceaf}\uf900-\ufaff\u{2f800}-\u{2fa1f}]/u;

/** Lower case, accents off, control characters out, and a split at white space, punctuation and each CJK character. */
export function words(text: string): string[] {
  const clean = text.replace(/[\t\n\r]/g, ' ').replace(/[\u0000\ufffd\p{C}]/gu, '').normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase();
  const out: string[] = [];
  let word = '';
  const flush = () => {
    if (word) out.push(word);
    word = '';
  };
  for (const ch of clean) {
    if (/\s/u.test(ch)) flush();
    else if (PUNCTUATION.test(ch) || CJK.test(ch)) {
      flush();
      out.push(ch);
    } else word += ch;
  }
  flush();
  return out;
}

/** The token ids of a text, without [CLS] and [SEP]. Stops once `max` are found. */
export function pieces(text: string, vocabulary: Vocabulary, max = Number.POSITIVE_INFINITY): number[] {
  const out: number[] = [];
  for (const word of words(text)) {
    if (out.length >= max) break;
    const chars = [...word];
    const found: number[] = [];
    let start = 0;
    while (chars.length <= LONGEST_WORD && start < chars.length) {
      let end = chars.length;
      let id: number | undefined;
      for (; end > start; end--) {
        id = vocabulary.ids.get((start ? '##' : '') + chars.slice(start, end).join(''));
        if (id !== undefined) break;
      }
      if (id === undefined) break;
      found.push(id);
      start = end;
    }
    if (start < chars.length) out.push(vocabulary.unknown);
    else out.push(...found);
  }
  return out.length > max ? out.slice(0, max) : out;
}

/** What the model is run on: the whole text in windows of at most MAX_TOKENS. An empty text gives one empty window. */
export function windows(text: string, vocabulary: Vocabulary): number[][] {
  const room = MAX_TOKENS - 2;
  const ids = pieces(text, vocabulary, room * MAX_WINDOWS);
  const out: number[][] = [];
  for (let at = 0; at === 0 || at < ids.length; at += room) out.push([vocabulary.cls, ...ids.slice(at, at + room), vocabulary.sep]);
  return out;
}
