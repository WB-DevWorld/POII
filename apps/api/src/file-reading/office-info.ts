// ADR-0025 §5: who reads Word, PowerPoint and Excel files, to the version. The API reads this without loading the office
// extractors or their libraries (registry.ts); the reading child loads office.ts, whose extractors say the same, or the
// child refuses to run them. Raise an extractor's `version` whenever the same bytes would give another text or map: a
// change to its rules (docx.ts, pptx.ts, xlsx.ts and what they share), or to sax or yauzl (their exact versions are part of the
// entry, and a test fails while the installed ones are others).
//
// This file imports nothing, so that knowing an extractor never loads it.

export type OfficeKind = 'docx' | 'xlsx' | 'pptx';

/** The three OOXML media types (ADR-0025 §2): a macro, template or show twin is recorded as its plain kind. */
export const OFFICE_MEDIA_TYPES: Readonly<Record<OfficeKind, string>> = Object.freeze({
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
});

/** Word: .docx, .docm and the templates (docx.ts). */
export const DOCX_EXTRACTOR = Object.freeze({
  name: 'poii.docx-text',
  version: 1,
  libraries: Object.freeze({ sax: '1.6.1', yauzl: '3.4.0' }),
  mediaTypes: Object.freeze([OFFICE_MEDIA_TYPES.docx]),
});

/** PowerPoint: .pptx, .pptm, shows and templates (pptx.ts). */
export const PPTX_EXTRACTOR = Object.freeze({
  name: 'poii.pptx-text',
  version: 1,
  libraries: Object.freeze({ sax: '1.6.1', yauzl: '3.4.0' }),
  mediaTypes: Object.freeze([OFFICE_MEDIA_TYPES.pptx]),
});

/** Excel: .xlsx, .xlsm and the templates (xlsx.ts); never the binary workbook (.xlsb). */
export const XLSX_EXTRACTOR = Object.freeze({
  name: 'poii.xlsx-text',
  version: 1,
  libraries: Object.freeze({ sax: '1.6.1', yauzl: '3.4.0' }),
  mediaTypes: Object.freeze([OFFICE_MEDIA_TYPES.xlsx]),
});
