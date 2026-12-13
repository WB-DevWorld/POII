// ADR-0025 §5: who reads PDFs, to the version. The API reads this without loading PDF.js (registry.ts); the reading
// child loads pdf.ts, which says the same, or the child refuses to run it. Raise `version` whenever the same bytes would
// give another text or map: a change to pdf.ts's rules, or to PDF.js (its exact version is part of the name below, and
// a test fails while the installed PDF.js is another).
export const PDF_MEDIA_TYPE = 'application/pdf';

export const PDF_EXTRACTOR = Object.freeze({
  name: 'poii.pdf-text',
  version: 1,
  libraries: Object.freeze({ 'pdfjs-dist': '6.5.438' }),
  mediaTypes: Object.freeze([PDF_MEDIA_TYPE]),
});
