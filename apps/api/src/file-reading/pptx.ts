// ADR-0025 PR 6: the PowerPoint extractor (.pptx, .pptm, shows and templates). Bytes in; text layer, map and state
// out.
//
// The rules of version 1 (part of the version: changing any of them changes the text or the map, ADR-0025 §5):
// - Slides in the presentation's order (its slide list), each a `slide` part numbered 1, 2, 3 … in that order; a
//   hidden slide is read like any other (the interface marks only sheets hidden). A slide's speaker notes follow it
//   as a `notes` part with the slide's number ("slide 7, notes"), when they hold text.
// - On a slide, every shape and table with text is one block, in the slide's own order (back to front, groups
//   opened in place); blocks are separated by a blank line. A shape's paragraphs are its lines (a line break inside
//   a paragraph starts a new line too); lines with nothing but white space are left out.
// - A table is one block: one line per row, its cells separated by tabs from the first cell to the last one with
//   text; inside a cell, paragraphs are joined by a space and tabs and line breaks become spaces.
// - Notes are the text of the notes page's body placeholder only (not its slide picture, number, header or footer).
// - A slide with no text is a part with an empty range and the state `no_text`, so the file reads "Read in part".
// - Not read: pictures, charts, SmartArt (its words live outside the slide), embedded files, slide layouts and
//   masters (their placeholder prompts are not the presentation's text), comments, and the second copy of a shape
//   kept for older readers (mc:Fallback).
import type { ExtractorInfo, Part } from './extractor.js';
import type { OfficePackage, OfficeRead } from './office-package.js';
import { cleanText, oneLine, TextLayer, withoutBlankLines } from './text-layer.js';
import { damaged, passed } from './unreadable.js';
import { attr, is, NS } from './xml-stream.js';

export const PPTX_EXTRACTOR: Readonly<ExtractorInfo> = Object.freeze({
  name: 'poii.pptx-text',
  version: 1,
  libraries: Object.freeze({ sax: '1.6.1', yauzl: '3.4.0' }),
});


const A = NS.drawing;
const P = NS.slide;


/** The slides in the presentation's order. */
async function slideList(pkg: OfficePackage): Promise<string[]> {
  const ids: string[] = [];
  let sawRoot = false;
  await pkg.read(pkg.mainPart, {
    open: (el, path) => {
      if (path.length === 1) sawRoot = is(el, P, 'presentation');
      if (is(el, P, 'sldId') && is(path[path.length - 2], P, 'sldIdLst')) ids.push(attr(el, 'id', NS.rel) ?? '');
    },
  });
  if (!sawRoot) throw damaged();
  const limit = pkg.extractLimits.maxSlides;
  if (ids.length > limit) throw passed('maxSlides', limit, ids.length);
  const slides: string[] = [];
  for (const id of ids) {
    const part = await pkg.target(pkg.mainPart, id);
    if (!part) throw damaged();
    slides.push(part);
  }
  return slides;
}

/**
 * The text blocks of a slide or notes part. For notes (`bodyOnly`), only shapes whose placeholder is the body.
 */
export async function slideBlocks(pkg: OfficePackage, part: string, bodyOnly: boolean): Promise<string[]> {
  const blocks: string[] = [];
  let sawRoot = false;
  let skipDepth = 0;
  /** Open shapes (p:sp), each with its placeholder type once seen. */
  const shapes: Array<{ placeholder: string | null }> = [];
  /** The text body being read: its lines, or a cell's. */
  let body: string[] | null = null;
  let line: string[] | null = null;
  const tables: Array<{ rows: string[]; cells: string[]; cell: string[] | null }> = [];

  const wanted = () => !bodyOnly || shapes[shapes.length - 1]?.placeholder === 'body';

  await pkg.read(part, {
    open: (el, path) => {
      if (path.length === 1) sawRoot = true;
      if (skipDepth > 0) {
        skipDepth++;
        return;
      }
      if (is(el, NS.compat, 'Fallback')) {
        skipDepth = 1;
        return;
      }
      const parent = path[path.length - 2];
      if (is(el, P, 'sp')) shapes.push({ placeholder: null });
      else if (is(el, P, 'ph') && is(parent, P, 'nvPr')) {
        const shape = shapes[shapes.length - 1];
        if (shape) shape.placeholder = attr(el, 'type') ?? 'obj';
      } else if (is(el, A, 'tbl')) tables.push({ rows: [], cells: [], cell: null });
      else if (is(el, A, 'tr')) {
        const t = tables[tables.length - 1];
        if (t) t.cells = [];
      } else if (is(el, A, 'tc')) {
        const t = tables[tables.length - 1];
        if (t) t.cell = [];
      } else if ((is(el, P, 'txBody') || is(el, A, 'txBody')) && body === null) body = [];
      else if (is(el, A, 'p') && body !== null) line = [];
      else if (is(el, A, 'br') && line) line.push('\n');
    },
    close: el => {
      if (skipDepth > 0) {
        skipDepth--;
        return;
      }
      if (is(el, A, 'p') && body !== null && line) {
        body.push(line.join(''));
        line = null;
      } else if ((is(el, P, 'txBody') || is(el, A, 'txBody')) && body !== null) {
        const lines = body;
        body = null;
        const table = tables[tables.length - 1];
        if (table?.cell) {
          table.cell.push(...lines.map(l => oneLine(cleanText(l)).trim()).filter(Boolean));
        } else if (wanted()) {
          const text = withoutBlankLines(cleanText(lines.join('\n')));
          if (text) blocks.push(text);
        }
      } else if (is(el, A, 'tc')) {
        const t = tables[tables.length - 1];
        if (t?.cell) t.cells.push(t.cell.join(' '));
        if (t) t.cell = null;
      } else if (is(el, A, 'tr')) {
        const t = tables[tables.length - 1];
        if (!t) return;
        const cells = t.cells.map(c => oneLine(c));
        while (cells.length && !cells[cells.length - 1]!.trim()) cells.pop();
        if (cells.length) t.rows.push(cells.join('\t'));
        t.cells = [];
      } else if (is(el, A, 'tbl')) {
        const t = tables.pop();
        if (t && t.rows.length && !bodyOnly) blocks.push(t.rows.join('\n'));
      } else if (is(el, P, 'sp')) shapes.pop();
    },
    text: (text, path) => {
      if (skipDepth > 0 || !line) return;
      if (is(path[path.length - 1], A, 't')) line.push(text.replace(/\r\n|[\r\n]/g, ' '));
    },
  });
  if (!sawRoot) throw damaged();
  return blocks;
}

/** Reads the presentation in an opened package. */
export async function readPptx(pkg: OfficePackage): Promise<OfficeRead> {
  const layer = new TextLayer(pkg.extractLimits.maxTextChars);
  const parts: Part[] = [];
  for (const [index, slidePart] of (await slideList(pkg)).entries()) {
    const number = index + 1;
    const blocks = await slideBlocks(pkg, slidePart, false);
    parts.push({ kind: 'slide', number, name: null, level: null, ...pushBlocks(layer, blocks), state: blocks.length ? 'read' : 'no_text', lineRuns: null, hidden: false });
    const notesPart = await pkg.related(slidePart, 'notesSlide');
    if (!notesPart) continue;
    const notes = await slideBlocks(pkg, notesPart, true);
    if (notes.length) parts.push({ kind: 'notes', number, name: null, level: null, ...pushBlocks(layer, notes), state: 'read', lineRuns: null, hidden: false });
  }
  return { text: layer.text(), parts, counts: {} };
}

/** Appends blocks separated by blank lines; their range, or an empty range at the current end. */
function pushBlocks(layer: TextLayer, blocks: string[]): { start: number; end: number } {
  let start = layer.length;
  let end = layer.length;
  for (const [i, block] of blocks.entries()) {
    const [s, e] = layer.push(block, '\n\n');
    if (i === 0) start = s;
    end = e;
  }
  return { start, end };
}
