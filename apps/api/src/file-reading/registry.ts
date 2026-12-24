// ADR-0025 §5, §8: the extractors the reading child may run, by name. The API knows each one's name, version and
// libraries from here without loading it; the child loads only the one it is asked for, after it has locked itself
// down (harden.ts), and refuses to run it unless the module says the same name, version and libraries as its entry.
// Registered: PDF (ADR-0025 §11 PR 3), Word and PowerPoint (PR 6), Excel (PR 7).
//
// Every extractor is given the same limits (limits.ts, ADR-0025 §8) and keeps those of its own kind: a PDF its size and
// pages; Word, PowerPoint and Excel the office file's size as stored, its entries, each part and every part together
// once unpacked; PowerPoint its slides too; Excel its sheets, and its filled rows and cells in all sheets together. Its
// answer is checked the same way whichever it is (answer.ts).
import type { Extractor, ExtractorInfo } from './extractor.js';
import { DOCX_EXTRACTOR, PPTX_EXTRACTOR, XLSX_EXTRACTOR } from './office-info.js';
import { PDF_EXTRACTOR } from './pdf-info.js';

export interface RegisteredExtractor extends ExtractorInfo {
  /** The types it reads (as `Extraction.mediaType` names them). */
  mediaTypes: readonly string[];
  /** Loads the module, in the child only. */
  load(): Promise<Extractor>;
}

export type Registry = Readonly<Record<string, RegisteredExtractor>>;

export const EXTRACTORS: Registry = Object.freeze({
  [PDF_EXTRACTOR.name]: { ...PDF_EXTRACTOR, load: async () => (await import('./pdf.js')).pdfExtractor },
  [DOCX_EXTRACTOR.name]: { ...DOCX_EXTRACTOR, load: async () => (await import('./office.js')).docxExtractor },
  [PPTX_EXTRACTOR.name]: { ...PPTX_EXTRACTOR, load: async () => (await import('./office.js')).pptxExtractor },
  [XLSX_EXTRACTOR.name]: { ...XLSX_EXTRACTOR, load: async () => (await import('./office.js')).xlsxExtractor },
});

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
