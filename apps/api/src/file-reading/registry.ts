// ADR-0025 §5, §8: the extractors the reading child may run, by name. The API knows each one's name, version and
// libraries from here without loading it; the child loads only the one it is asked for, after it has locked itself
// down (harden.ts), and refuses to run it unless the module says the same name, version and libraries as its entry.
// No extractor is registered yet: the PDF extractor comes with ADR-0025 §11 PR 3, Word and PowerPoint with PR 6, Excel
// with PR 7.
import type { Extractor, ExtractorInfo } from './extractor.js';

export interface RegisteredExtractor extends ExtractorInfo {
  /** The types it reads (as `Extraction.mediaType` names them). */
  mediaTypes: readonly string[];
  /** Loads the module, in the child only. */
  load(): Promise<Extractor>;
}

export type Registry = Readonly<Record<string, RegisteredExtractor>>;

export const EXTRACTORS: Registry = Object.freeze({});

/** True when a loaded module is the one its entry names, to the version and every library version. */
export function sameExtractor(entry: ExtractorInfo, loaded: ExtractorInfo): boolean {
  const a = Object.entries(entry.libraries).sort(([x], [y]) => x.localeCompare(y));
  const b = Object.entries(loaded.libraries).sort(([x], [y]) => x.localeCompare(y));
  return entry.name === loaded.name && entry.version === loaded.version && JSON.stringify(a) === JSON.stringify(b);
}

/** The name, version and libraries of an entry, without its loader. */
export function extractorInfo(entry: ExtractorInfo): ExtractorInfo {
  return { name: entry.name, version: entry.version, libraries: { ...entry.libraries } };
}
