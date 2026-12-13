// ADR-0025 PR 6: the Word extractor (.docx, .docm, and the templates). Bytes in; text layer, map and state out.
//
// The rules of version 1 (part of the version: changing any of them changes the text or the map, ADR-0025 §5):
// - The body comes first, then the footnotes, the endnotes and the comments, in that order.
// - One block of the text layer per paragraph with text, blocks separated by a blank line. Empty paragraphs are left
//   out. Inside a paragraph a line break (w:br, w:cr) starts a new line, a tab (w:tab, w:ptab) stays a tab, a
//   non-breaking hyphen is "-", and lines with nothing but white space are left out, so a blank line only ever
//   separates two paragraphs. "Paragraph N" counts these blocks (ADR-0025 §3, open question 2).
// - A table row is one block: its cells separated by tabs, from the first cell to the last one with text; inside a
//   cell, paragraphs are joined by a space and tabs and line breaks become spaces. A table inside a cell joins that
//   cell's text the same way.
// - A text box's paragraphs follow the paragraph that holds it.
// - A heading is a body paragraph with an outline level 1 to 9, its own or its style's (following "based on"), or
//   whose style is named "heading 1" to "heading 9". The map gets one `heading` row per heading, over its own words,
//   numbered as the paragraph it is. Footnotes, endnotes and comments have no headings.
// - Read: body text, tables, lists (their words; the numbers Word draws are not text in the file), footnotes,
//   endnotes, comments (their words, not who wrote them), text boxes, fields' shown results, equations' text, and
//   text formatted as hidden (what an AI could be sent is what the person sees, ADR-0025 §1).
// - Not read, and counted: tracked deletions, form fields. Not read: headers and footers, pictures, charts,
//   embedded files, field codes, phonetic guides, the second copy of a text box that Word keeps for older readers
//   (mc:Fallback), and anything a revision mark records as it was before a change.
import type { ExtractorInfo, Part } from './extractor.js';
import type { OfficeCounts, OfficePackage, OfficeRead } from './office-package.js';
import { cleanText, oneLine, shortName, TextLayer, withoutBlankLines } from './text-layer.js';
import { damaged } from './unreadable.js';
import { attr, is, NS } from './xml-stream.js';

export const DOCX_EXTRACTOR: Readonly<ExtractorInfo> = Object.freeze({
  name: 'poii.docx-text',
  version: 1,
  libraries: Object.freeze({ sax: '1.6.1', yauzl: '3.4.0' }),
});


const W = NS.word;

/** Elements whose whole content is not read: what a revision mark records as before, field codes, ruby text. */
const SKIPPED = new Set([
  'del',
  'moveFrom',
  'delText',
  'delInstrText',
  'instrText',
  'rt',
  'pPrChange',
  'rPrChange',
  'sectPrChange',
  'tblPrChange',
  'tblPrExChange',
  'trPrChange',
  'tcPrChange',
  'numberingChange',
  'sdtPr',
  'sdtEndPr',
  'object',
  'fldData',
]);

interface Paragraph {
  /** Path length at which this w:p is open. */
  depth: number;
  pieces: string[];
  styleId: string | null;
  outline: number | null;
  /** Paragraphs of text boxes it holds, shown after it. */
  after: string[];
}

type Container = { kind: 'body' } | { kind: 'cell'; parts: string[] } | { kind: 'box'; owner: Paragraph | null };

interface Field {
  form: boolean;
  /** Past w:fldChar "separate": the shown result. */
  result: boolean;
}

export interface BodyBlock {
  text: string;
  /** A heading's level, or null. */
  level: number | null;
}

interface StyleInfo {
  name: string;
  basedOn: string | null;
  outline: number | null;
}

/** The heading level of each paragraph style (ECMA-376 Part 1 §17.7), resolved through "based on". */
export async function headingStyles(pkg: OfficePackage, stylesPart: string | null): Promise<Map<string, number>> {
  const styles = new Map<string, StyleInfo>();
  if (stylesPart) {
    let current: (StyleInfo & { id: string }) | null = null;
    await pkg.read(stylesPart, {
      open: (el, path) => {
        if (is(el, W, 'style') && path.length === 2) {
          current = (attr(el, 'type', W) ?? 'paragraph') === 'paragraph' ? { id: attr(el, 'styleId', W) ?? '', name: '', basedOn: null, outline: null } : null;
          return;
        }
        if (!current) return;
        const parent = path[path.length - 2];
        if (is(el, W, 'name') && path.length === 3) current.name = (attr(el, 'val', W) ?? '').toLowerCase();
        else if (is(el, W, 'basedOn') && path.length === 3) current.basedOn = attr(el, 'val', W) ?? null;
        else if (is(el, W, 'outlineLvl') && is(parent, W, 'pPr') && path.length === 4) current.outline = outlineOf(attr(el, 'val', W));
      },
      close: (el, path) => {
        if (is(el, W, 'style') && path.length === 2 && current) {
          if (current.id) styles.set(current.id, current);
          current = null;
        }
      },
    });
  }
  const levels = new Map<string, number>();
  for (const id of styles.keys()) {
    let style = styles.get(id);
    for (let hops = 0; style && hops < 32; hops++) {
      if (style.outline !== null) {
        if (style.outline < 9) levels.set(id, style.outline + 1);
        break;
      }
      const named = /^heading ([1-9])$/.exec(style.name);
      if (named) {
        levels.set(id, Number(named[1]));
        break;
      }
      style = style.basedOn ? styles.get(style.basedOn) : undefined;
    }
  }
  return levels;
}

function outlineOf(value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/.test(value)) return null;
  return Math.min(Number(value), 9);
}

export type WordCounts = Pick<OfficeCounts, 'trackedDeletions' | 'formFields'>;

/**
 * Reads the paragraphs of one WordprocessingML part (the document, footnotes, endnotes or comments). Footnote and
 * endnote separators are skipped; headings are recognised only when `headings` is given.
 */
export async function wordBlocks(pkg: OfficePackage, part: string, headings: Map<string, number> | null, counts: WordCounts): Promise<BodyBlock[]> {
  const blocks: BodyBlock[] = [];
  const paragraphs: Paragraph[] = [];
  const containers: Container[] = [{ kind: 'body' }];
  const tables: Array<{ cells: string[] }> = [];
  const fields: Field[] = [];
  let skipDepth = 0;
  let sawRoot = false;

  const top = <T>(list: T[]): T | undefined => list[list.length - 1];
  const container = (): Container => top(containers)!;

  const deliverBlock = (text: string, level: number | null, after: string[]) => {
    const c = container();
    if (c.kind === 'cell') {
      for (const t of [text, ...after]) if (t) c.parts.push(oneLine(t).trim());
    } else if (c.kind === 'box' && c.owner) {
      for (const t of [text, ...after]) if (t) c.owner.after.push(t);
    } else {
      if (text) blocks.push({ text, level });
      for (const t of after) if (t) blocks.push({ text: t, level: null });
    }
  };

  const headingLevel = (p: Paragraph): number | null => {
    if (!headings || container().kind !== 'body') return null;
    if (p.outline !== null) return p.outline < 9 ? p.outline + 1 : null;
    return p.styleId ? (headings.get(p.styleId) ?? null) : null;
  };

  const inFieldCodeOrForm = () => fields.some(f => !f.result || f.form);

  await pkg.read(part, {
    open: (el, path) => {
      if (path.length === 1) sawRoot = true;
      if (skipDepth > 0) {
        skipDepth++;
        return;
      }
      const parent = path[path.length - 2];
      if (is(el, NS.compat, 'Fallback')) {
        skipDepth = 1;
        return;
      }
      if (!W.includes(el.uri)) return;
      switch (el.local) {
        case 'p':
          paragraphs.push({ depth: path.length, pieces: [], styleId: null, outline: null, after: [] });
          return;
        case 'pStyle':
        case 'outlineLvl': {
          const p = top(paragraphs);
          // Only the paragraph's own properties: w:p > w:pPr > here.
          if (!p || path.length !== p.depth + 2 || !is(parent, W, 'pPr')) return;
          if (el.local === 'pStyle') p.styleId = attr(el, 'val', W) ?? null;
          else p.outline = outlineOf(attr(el, 'val', W));
          return;
        }
        case 'footnote':
        case 'endnote': {
          const type = attr(el, 'type', W);
          if (type && type !== 'normal') skipDepth = 1;
          return;
        }
        case 'tab':
        case 'ptab':
          if (is(parent, W, 'r')) append('\t');
          return;
        case 'br':
        case 'cr':
          if (is(parent, W, 'r')) append('\n');
          return;
        case 'noBreakHyphen':
          if (is(parent, W, 'r')) append('-');
          return;
        case 'tbl':
          tables.push({ cells: [] });
          return;
        case 'tr': {
          const table = top(tables);
          if (table) table.cells = [];
          return;
        }
        case 'tc':
          containers.push({ kind: 'cell', parts: [] });
          return;
        case 'txbxContent':
          containers.push({ kind: 'box', owner: top(paragraphs) ?? null });
          return;
        case 'fldChar': {
          const type = attr(el, 'fldCharType', W);
          if (type === 'begin') fields.push({ form: false, result: false });
          else if (type === 'separate') {
            const f = top(fields);
            if (f) f.result = true;
          } else if (type === 'end') fields.pop();
          return;
        }
        case 'ffData': {
          const f = top(fields);
          if (f && is(parent, W, 'fldChar') && !f.form) {
            f.form = true;
            counts.formFields++;
          }
          return;
        }
        case 'fldSimple':
          if (/^\s*FORM(TEXT|CHECKBOX|DROPDOWN)\b/i.test(attr(el, 'instr', W) ?? '')) {
            counts.formFields++;
            skipDepth = 1;
          }
          return;
        default:
          if (SKIPPED.has(el.local)) {
            if (el.local === 'del' && !is(parent, W, 'rPr')) counts.trackedDeletions++;
            skipDepth = 1;
          }
      }
    },
    close: el => {
      if (skipDepth > 0) {
        skipDepth--;
        return;
      }
      if (!W.includes(el.uri)) return;
      switch (el.local) {
        case 'p': {
          const p = paragraphs.pop();
          if (!p) return;
          const text = withoutBlankLines(cleanText(p.pieces.join('')));
          deliverBlock(text, text ? headingLevel(p) : null, p.after);
          return;
        }
        case 'tc': {
          const cell = containers.pop();
          const table = top(tables);
          if (cell?.kind === 'cell' && table) table.cells.push(cell.parts.filter(Boolean).join(' '));
          return;
        }
        case 'tr': {
          const table = top(tables);
          if (!table) return;
          const cells = table.cells.map(c => oneLine(cleanText(c)));
          while (cells.length && !cells[cells.length - 1]!.trim()) cells.pop();
          table.cells = [];
          if (cells.length) deliverBlock(cells.join('\t'), null, []);
          return;
        }
        case 'tbl':
          tables.pop();
          return;
        case 'txbxContent':
          containers.pop();
          return;
      }
    },
    text: (text, path) => {
      if (skipDepth > 0) return;
      const el = path[path.length - 1]!;
      if (!(is(el, W, 't') || is(el, NS.math, 't'))) return;
      if (inFieldCodeOrForm()) return;
      append(text.replace(/\r\n|[\r\n]/g, ' '));
    },
  });
  if (!sawRoot) throw damaged();
  return blocks;

  function append(piece: string) {
    if (skipDepth > 0 || inFieldCodeOrForm()) return;
    top(paragraphs)?.pieces.push(piece);
  }
}

/** The areas that follow the body, by their relationship type from the document. */
const AREAS = ['footnotes', 'endnotes', 'comments'] as const;

/** Reads the Word file in an opened package. */
export async function readDocx(pkg: OfficePackage): Promise<OfficeRead> {
  const main = pkg.mainPart;
  const counts: WordCounts = { trackedDeletions: 0, formFields: 0 };
  const headings = await headingStyles(pkg, await pkg.related(main, 'styles'));
  const layer = new TextLayer(pkg.extractLimits.maxTextChars);
  const parts: Part[] = [];

  for (const block of await wordBlocks(pkg, main, headings, counts)) {
    const [start, end] = layer.push(block.text, '\n\n');
    const name = block.level === null ? '' : shortName(block.text);
    if (name) parts.push({ kind: 'heading', number: layer.blocks, name, level: block.level, start, end, state: 'read', lineRuns: null, hidden: false });
  }
  for (const relType of AREAS) {
    const part = await pkg.related(main, relType);
    if (!part) continue;
    for (const block of await wordBlocks(pkg, part, null, counts)) layer.push(block.text, '\n\n');
  }
  return { text: layer.text(), parts, counts };
}
