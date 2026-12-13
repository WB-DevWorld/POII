// XML of an office part, read as a stream with sax in strict mode (ADR-0025 §8). Nothing is built as a tree: the
// visitor sees each element as it opens and closes, and the text between, with the path of open elements.
//
// What a file cannot do here:
// - Expand entities: a DOCTYPE is refused as damaged (no real office part has one), only the five XML entities are
//   known (`strictEntities`), and an unknown entity is an error in strict mode. sax never reads a DTD's entity
//   declarations in any case.
// - Nest without end: more than `maxDepth` open elements is refused as damaged.
// - Grow one buffer without end: sax hands over text and CDATA in pieces past sax.MAX_BUFFER_LENGTH and fails on any
//   other buffer (a tag name, an attribute) that long. That check runs only while sax tracks positions, which is
//   why `position` is never switched off.
import sax, { type QualifiedAttribute } from 'sax';
import { damaged } from './unreadable.js';

export interface XmlElement {
  /** The namespace URI ('' when none). */
  uri: string;
  local: string;
  attributes: Record<string, QualifiedAttribute>;
}

export interface XmlVisitor {
  /** `path` ends with the element that opened. */
  open?(element: XmlElement, path: readonly XmlElement[]): void;
  /** `path` still ends with the element that closes. */
  close?(element: XmlElement, path: readonly XmlElement[]): void;
  /** Text and CDATA, possibly in several pieces. `path` ends with the element the text is in. */
  text?(text: string, path: readonly XmlElement[]): void;
}

/** Open elements at once: more is refused as damaged. Not an ADR limit; no real office part comes near it. */
export const DEFAULT_MAX_XML_DEPTH = 256;

export class XmlStream {
  private readonly parser;
  private readonly path: XmlElement[] = [];

  constructor(visitor: XmlVisitor, maxDepth = DEFAULT_MAX_XML_DEPTH) {
    const parser = sax.parser(true, { xmlns: true, strictEntities: true, position: true });
    const path = this.path;
    // Throwing from a handler leaves sax's write() at once; the parser is never used again.
    parser.onerror = () => {
      throw damaged();
    };
    parser.ondoctype = () => {
      throw damaged();
    };
    parser.onopentag = tag => {
      if (path.length >= maxDepth) throw damaged();
      const element: XmlElement = { uri: tag.uri, local: tag.local, attributes: tag.attributes };
      path.push(element);
      visitor.open?.(element, path);
    };
    parser.onclosetag = () => {
      const element = path[path.length - 1];
      if (!element) throw damaged();
      visitor.close?.(element, path);
      path.pop();
    };
    const onText = (text: string) => {
      if (path.length > 0) visitor.text?.(text, path);
    };
    parser.ontext = onText;
    parser.oncdata = onText;
    this.parser = parser;
  }

  write(text: string): void {
    this.parser.write(text);
  }

  end(): void {
    this.parser.close();
    if (this.path.length > 0) throw damaged();
  }
}

/** The value of an attribute by local name: unqualified when `namespaces` is not given, else in one of them. */
export function attr(element: XmlElement, local: string, namespaces?: readonly string[]): string | undefined {
  for (const a of Object.values(element.attributes)) {
    if (a.local !== local) continue;
    if (namespaces ? namespaces.includes(a.uri) : a.uri === '') return a.value;
  }
  return undefined;
}

/** Whether an element is `local` in one of `namespaces`. */
export const is = (element: XmlElement | undefined, namespaces: readonly string[], local: string): boolean =>
  element !== undefined && element.local === local && namespaces.includes(element.uri);

// Namespaces, transitional first, then ISO/IEC 29500 strict, which renames them and keeps the local names.
export const NS: Readonly<Record<'word' | 'sheet' | 'slide' | 'drawing' | 'math' | 'rel' | 'compat' | 'packageRel' | 'contentTypes', readonly string[]>> = {
  word: ['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main'],
  sheet: ['http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'http://purl.oclc.org/ooxml/spreadsheetml/main'],
  slide: ['http://schemas.openxmlformats.org/presentationml/2006/main', 'http://purl.oclc.org/ooxml/presentationml/main'],
  drawing: ['http://schemas.openxmlformats.org/drawingml/2006/main', 'http://purl.oclc.org/ooxml/drawingml/main'],
  math: ['http://schemas.openxmlformats.org/officeDocument/2006/math', 'http://purl.oclc.org/ooxml/officeDocument/math'],
  rel: ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships'],
  compat: ['http://schemas.openxmlformats.org/markup-compatibility/2006'],
  packageRel: ['http://schemas.openxmlformats.org/package/2006/relationships'],
  contentTypes: ['http://schemas.openxmlformats.org/package/2006/content-types'],
};
