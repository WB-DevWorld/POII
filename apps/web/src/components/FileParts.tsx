import type { ReactNode } from 'react';
import type { ReadingPageView } from '@poii/contracts';
import { CodeTag } from '@/components/Badges';
import {
  columnName, downloadWords, fileKindWords, fileStateSentencesOf, noTextSentence, originalHref, readByWords,
  WIDE_SHEET_COLUMNS, type FileSection,
} from '@/lib/file-parts';
import { formatBytes } from '@/lib/backup';
import { codeTitle, fileLeftOutTerms, fileReadReasonTerms, fileReadStateTerms, labelOf } from '@/lib/labels';
import type { PagePart } from '@/lib/reading';
import f from './FileParts.module.css';

// ADR-0025 §1 and §4: the Reader's parts for a file that is not text, kept out of the Reader's page so that page only
// places them. Server components: plain HTML, so all of it works without JavaScript.
//
// - FileState: in the Reader's header, the file's state as a tag with its word (never a colour alone), what the Reader
//   says about it (ADR-0025 §1), and "Download the original (PDF, 2.3 MB)".
// - FileText: the text layer under the headings of its pages, sheets and slides; a part with no text says so in place;
//   a sheet is a table whose cells are ranges of the text, so selecting cells gives character offsets as any selection.
// - FileFacts and FileTechnical: what the details panel adds for a file: the original held, its size and the link,
//   and under "Technical details" its SHA-256, the extractor that read it and its version.

type Revision = ReadingPageView['revision'];

/** A file's state as a tag: "Read", "Read in part", or why it was not read ("Not read: damaged"). */
export function FileStateTag({ reading, testId }: { reading: NonNullable<Revision['reading']>; testId?: string }) {
  return reading.state === 'not_read' && reading.reason ? (
    <CodeTag terms={fileReadReasonTerms} code={reading.reason} tone="warn" testId={testId} />
  ) : (
    <CodeTag terms={fileReadStateTerms} code={reading.state} tone={reading.state === 'read' ? undefined : 'warn'} testId={testId} />
  );
}

/**
 * In a list (ADR-0025 §1): a file read in part or not read says so with a word, "Read in part" or "Not read", never a
 * colour alone; the reason is in its title and `data-code`. A file read whole, and a text source, add nothing.
 */
export function FileListTag({ reading, testId }: { reading: Revision['reading'] | null | undefined; testId?: string }) {
  if (!reading || reading.state === 'read') return null;
  return (
    <span
      className="tag warn"
      data-code={reading.reason ?? reading.state}
      title={reading.reason ? codeTitle(fileReadReasonTerms, reading.reason) : codeTitle(fileReadStateTerms, reading.state)}
      data-testid={testId}
    >
      {labelOf(fileReadStateTerms, reading.state)}
    </span>
  );
}

export function FileDownload({ sourceId, revision, className }: { sourceId: string; revision: Revision; className?: string }) {
  if (!revision.original) return null;
  return (
    <a className={className ?? f.download} href={originalHref(sourceId, revision.id)} download data-testid="file-download">
      {downloadWords(revision.original)}
    </a>
  );
}

/** The header notice: the state, what it means, the original. Older versions say what read them. */
export function FileState({ sourceId, revision, file }: { sourceId: string; revision: Revision; file: ReadingPageView['file'] }) {
  const reading = revision.reading;
  if (!reading) return null;
  const sentences = fileStateSentencesOf(reading, file?.main ?? null, file?.noText ?? { count: 0, words: [] });
  const readBy = revision.isCurrent ? null : readByWords(revision.textMadeBy, reading.libraries);
  return (
    <div
      className={`notice${reading.state === 'read' ? '' : ' warn'} ${f.state}`}
      role="status"
      data-testid="file-state"
      data-state={reading.state}
      data-reason={reading.reason ?? undefined}
    >
      <p className={f.stateHead}>
        <FileStateTag reading={reading} testId="file-state-tag" />{' '}
        <FileDownload sourceId={sourceId} revision={revision} />
      </p>
      {sentences.map(sentence => (
        <p key={sentence} className={f.sentence} data-testid="file-state-sentence">
          {sentence}
        </p>
      ))}
      {readBy ? (
        <p className={f.sentence} data-testid="file-read-by">
          This version was read by {readBy}.
        </p>
      ) : null}
    </div>
  );
}

/** A sheet's rows on this page as a table; it scrolls sideways inside its own box on a narrow screen. */
function SheetTable({
  section, renderRange, renderBlock, name,
}: {
  section: FileSection;
  renderRange: (range: readonly [number, number]) => ReactNode[];
  renderBlock: (part: PagePart) => ReactNode;
  name: string;
}) {
  const rows = section.rows ?? [];
  const first = Math.min(...rows.map(r => r.cells[0]!.column));
  const last = Math.max(...rows.map(r => r.cells[r.cells.length - 1]!.column));
  // A sheet whose filled cells lie far apart (A and XFD) would be thousands of empty cells wide: each row as a line.
  if (last - first >= WIDE_SHEET_COLUMNS) {
    return (
      <>
        <p className={f.wide}>This sheet is too wide to draw as a table here: each row is a line, its cells separated by tabs.</p>
        {section.parts.map(renderBlock)}
      </>
    );
  }
  const columns = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  return (
    // A labelled region that can take focus, so it can be scrolled sideways with the keyboard (WCAG 2.1.1). It is a
    // .table-wrap, so that on a phone this box scrolls and not the table inside it, which no key can reach (globals.css).
    <div className={`table-wrap ${f.sheetBox}`} role="region" aria-label={`${name}, cells`} tabIndex={0} data-testid="file-sheet">
      <table className={f.sheet}>
        <thead>
          <tr>
            <th scope="col" className={f.corner}>
              <span className="visually-hidden">Row</span>
            </th>
            {columns.map(c => (
              <th key={c} scope="col" className={f.colHead}>
                {columnName(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => {
            const byColumn = new Map(row.cells.map(c => [c.column, c]));
            return (
              <tr key={row.row} data-row={row.row}>
                <th scope="row" className={f.rowHead}>
                  {row.row}
                </th>
                {columns.map(c => {
                  const cell = byColumn.get(c);
                  return (
                    <td key={c} className={f.cell} data-cell={`${columnName(c)}${row.row}`}>
                      {cell && cell.end > cell.start ? renderRange([cell.start, cell.end]) : null}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The text of a reader's page of a file, under its parts' headings. `renderBlock` draws a block as the Reader does
 * (its marks, the passage), `renderRange` a cell's text.
 */
export function FileText({
  sections, renderBlock, renderRange,
}: {
  sections: readonly FileSection[];
  renderBlock: (part: PagePart) => ReactNode;
  renderRange: (range: readonly [number, number]) => ReactNode[];
}) {
  return sections.map(section => {
    const id = `file-part-${section.first}${section.continued ? '-on' : ''}`;
    return (
      <section
        key={`${section.first}-${section.parts[0]?.block.ranges[0]?.[0] ?? 'none'}`}
        className={f.part}
        aria-labelledby={id}
        data-testid="file-part"
        data-part-kind={section.kind}
        data-part-number={section.number}
        data-part-state={section.noText ? 'no_text' : 'read'}
      >
        <h2 id={id} className={f.partHead} data-testid="file-part-heading">
          {section.heading}
        </h2>
        {section.noText ? (
          <p className={f.noText} data-code="no_text" data-testid="file-part-no-text">
            {noTextSentence(section.kind, section.last > section.first)}
          </p>
        ) : section.rows ? (
          <SheetTable section={section} renderRange={renderRange} renderBlock={renderBlock} name={section.heading} />
        ) : (
          section.parts.map(renderBlock)
        )}
        {section.continues ? <p className={f.continues}>Continues on the next page of the Reader</p> : null}
      </section>
    );
  });
}

/** What the details panel says of a file, after its other facts: the original held, its size, the download. */
export function FileFacts({ sourceId, revision }: { sourceId: string; revision: Revision }) {
  const original = revision.original;
  const reading = revision.reading;
  if (!original || !reading) return null;
  const leftOut = Object.entries(reading.leftOut).filter(([, n]) => n && n > 0);
  return (
    <div className={f.facts} data-testid="details-file">
      <dl className={f.factList}>
        <div>
          <dt>Original held</dt>
          <dd data-testid="details-original">
            {fileKindWords(original.mediaType)}, {formatBytes(original.byteLength)}
            {original.fileName ? <>, brought in as “{original.fileName}”</> : null}. Kept unchanged.
          </dd>
        </div>
        <div>
          <dt>Text read from it</dt>
          <dd>
            <FileStateTag reading={reading} testId="details-file-state" />
          </dd>
        </div>
        {leftOut.length ? (
          <div>
            <dt>Not read from it</dt>
            <dd data-testid="details-left-out">
              {leftOut.map(([code, n], i) => (
                <span key={code} data-code={code} title={codeTitle(fileLeftOutTerms, code)}>
                  {i ? ', ' : ''}
                  {labelOf(fileLeftOutTerms, code)} ({n})
                </span>
              ))}
            </dd>
          </div>
        ) : null}
      </dl>
      <p className={f.factLink}>
        <FileDownload sourceId={sourceId} revision={revision} className={f.download} />
      </p>
    </div>
  );
}

/** Under "Technical details": the original's SHA-256, its media type, and the extractor and libraries that read it. */
export function FileTechnical({ revision, codeClass }: { revision: Revision; codeClass: string }) {
  const original = revision.original;
  const reading = revision.reading;
  if (!original || !reading) return null;
  const libraries = Object.entries(reading.libraries);
  return (
    <>
      <div>
        <dt>SHA-256 of the original</dt>
        <dd className={codeClass} data-testid="details-original-sha">{original.sha256}</dd>
      </div>
      <div>
        <dt>Size of the original</dt>
        <dd data-testid="details-original-size">{original.byteLength} {original.byteLength === 1 ? 'byte' : 'bytes'}</dd>
      </div>
      <div>
        <dt>Media type of the original</dt>
        <dd className={codeClass}>{original.mediaType}</dd>
      </div>
      {revision.textMadeBy ? (
        <div>
          <dt>Read by</dt>
          <dd className={codeClass} data-testid="details-extractor">
            {revision.textMadeBy.name} version {revision.textMadeBy.version}
          </dd>
        </div>
      ) : null}
      {libraries.length ? (
        <div>
          <dt>With</dt>
          <dd className={codeClass} data-testid="details-libraries">
            {libraries.map(([name, version]) => `${name} ${version}`).join(', ')}
          </dd>
        </div>
      ) : null}
      <div>
        <dt>Reading, as codes</dt>
        <dd className={codeClass}>
          {reading.state}
          {reading.reason ? ` · ${reading.reason}` : ''}
          {reading.limit ? ` · ${reading.limit.name} ${reading.limit.allowed}${reading.limit.found === null ? '' : ` (found ${reading.limit.found})`}` : ''}
        </dd>
      </div>
    </>
  );
}
