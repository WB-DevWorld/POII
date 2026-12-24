// Types for the part of sax 1.6.1 that the office extractors use. The package ships no types, and @types/sax 1.2.7
// predates the `strictEntities` option (sax README, "Arguments"; lib/sax.js of 1.6.1).
declare module 'sax' {
  export interface SaxOptions {
    /** Namespace support: every tag and attribute carries its `uri` and `local` name. */
    xmlns?: boolean;
    /** Only the five XML entities are known; any other named entity is an error in strict mode. */
    strictEntities?: boolean;
    /** Must stay on: sax checks its buffer limits only while it tracks the position. */
    position?: boolean;
  }

  export interface QualifiedAttribute {
    name: string;
    value: string;
    prefix: string;
    local: string;
    uri: string;
  }

  export interface QualifiedTag {
    name: string;
    prefix: string;
    local: string;
    uri: string;
    attributes: Record<string, QualifiedAttribute>;
    isSelfClosing: boolean;
  }

  export interface SaxParser {
    onerror: (error: Error) => void;
    ontext: (text: string) => void;
    oncdata: (text: string) => void;
    ondoctype: (doctype: string) => void;
    onopentag: (tag: QualifiedTag) => void;
    onclosetag: (name: string) => void;
    error: Error | null;
    write(chunk: string): SaxParser;
    close(): SaxParser;
  }

  const sax: {
    parser(strict: boolean, options?: SaxOptions): SaxParser;
    /** Text and CDATA longer than this are handed over in pieces; any other buffer longer than this is an error. */
    MAX_BUFFER_LENGTH: number;
  };
  export default sax;
}
