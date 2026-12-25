import type { RawStructureRow, RawStructureView, ReadingPageView } from '@poii/contracts';
import { ApiError, apiJson, apiRaw, query, toProblem, type Problem } from '@/lib/api';
import { formatBytes } from '@/lib/backup';
import { codeTitle, jsonKindTerms, labelOf, rawExportStateTerms, readerViewTerms } from '@/lib/labels';
import {
  STRUCTURE_MAX_BYTES, STRUCTURE_PAGE, decodeRaw, isPart, rawPageAt, rawPageOf, rawPageWindow, readerViews, type AskedView, type RawViews, type ViewPlace,
} from '@/lib/raw-views';
import { rawLines } from '@/lib/raw-lines';
import { ProblemNotice } from './ProblemNotice';
import { RawLines } from './RawLines';
import v from './RawExportViews.module.css';

// The four views of an imported conversation's raw export in the Reader (ADR-0023 §8, lib/raw-views.ts).
//
// RawViewsBar, beside the Reader's title: the four views as links (`?view=`), the one open marked aria-current.
// RawExportState, under the text: whether POII holds the raw export. RawExportView, in the Reader's layout: Raw or
// Structure in place of the readable text, or Raw beside it (Side by side). Read is the Reader as it always was. All of
// it is plain HTML rendered on the server: the views, the pages of Raw and the parts of Structure are links, and
// Structure's parts are native disclosures, so everything works without JavaScript. Raw is drawn a line at a time
// (components/RawLines.tsx): the stylesheet numbers the lines, so the text stays exactly the bytes, the name of a field
// is in the accent, and a line holding words the reading view marks is a <mark>.
//
// The raw export is never run or rendered as HTML: Raw puts its bytes, decoded as UTF-8, in a <pre> as text (React
// escapes it), and Structure shows names and values as text. Only a person reads it: the API refuses a token, the
// connector and AI context (`GET /v1/sources/:id/original`), and the web app reads it with the person's own session.
//
// When the readable copy was made by an older version of the importer than the one POII runs now, the state also offers
// to make it again (lib/readable-copy.ts): a plain GET form whose button opens the page that says what happens first
// (app/sources/[id]/readable-copy). Nothing is made by the offer itself.

const count = (n: number) => n.toLocaleString('en-GB');

/** Side by side: the Reader's layout as one column, Read and Raw side by side in it from 1100 px, the rest below. */
export function rawLayoutClass(views: RawViews): string {
  return views.wide ? v.sideBySide! : '';
}

/** The offer of a new readable copy: the page it opens, and the importer versions that made the copy and run now. */
export type ReadableAgainOffer = { href: string; from: number; to: number };

/** The four views as one segmented control, beside the Reader's title; nothing where no raw export is held. */
export function RawViewsBar({ views }: { views: RawViews }) {
  if (views.state !== 'held') return null;
  const place = (view: ViewPlace['view']): ViewPlace =>
    view === 'raw' || view === 'side_by_side' ? { view, rawPage: views.rawPage } : view === 'structure' && views.view === 'structure' ? { view, at: views.at } : { view };
  return (
    <nav className={v.views} aria-label="Ways to read this conversation" data-testid="reader-views" data-view={views.view}>
      <ul className={v.viewList}>
        {readerViews.map(code => (
          <li key={code}>
            <a
              href={views.href(place(code))}
              aria-current={views.view === code ? 'true' : undefined}
              data-view={code}
              data-code={code}
              title={codeTitle(readerViewTerms, code)}
            >
              {labelOf(readerViewTerms, code)}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Under the text: whether POII holds the raw export, and the offer to make the readable copy from it again. */
export function RawExportState({ views, again }: { views: RawViews; again?: ReadableAgainOffer | null }) {
  if (views.state === 'not_applicable') return null;
  if (views.state === 'not_held') {
    return (
      <p className={v.state} data-testid="raw-export-state" data-code="not_held" title={codeTitle(rawExportStateTerms, 'not_held')}>
        {labelOf(rawExportStateTerms, 'not_held')}: POII holds only the readable copy of this conversation.
      </p>
    );
  }
  const held = (
    <p className={v.state} data-testid="raw-export-state" data-code="held" title={codeTitle(rawExportStateTerms, 'held')}>
      {labelOf(rawExportStateTerms, 'held')} · {formatBytes(views.byteLength)}, as it sat in the export
    </p>
  );
  if (!again) return held;
  return (
    <>
      {held}
      <form method="get" action={again.href} className={v.again} data-testid="readable-again-offer" aria-label="A new readable copy">
        {views.view === 'read' ? null : <input type="hidden" name="view" value={views.view} />}
        <p className={v.state}>
          This readable copy was made by version {again.from} of the conversation importer; POII now runs version {again.to}.
        </p>
        <button type="submit" className="secondary">
          Make a new readable copy with the current importer
        </button>
      </form>
    </>
  );
}

type Revision = ReadingPageView['revision'];

/** What a view shows of the raw export, read whole as soon as it is asked for: it is small (a page of bytes, or rows). */
type Shown = { sha256: string | null; bytes: Uint8Array; structure: null } | { sha256: string; bytes: null; structure: RawStructureView };
type Answer = { ok: true; shown: Shown } | { ok: false; problem: Problem };
/** The place an answer was asked for. */
export type Asking = { asked: AskedView; answer: Promise<Answer> };

/** The bytes ended before the page had what it asked for. */
const CUT_OFF: Problem = {
  code: 'raw_export_cut_off',
  message: 'The raw export stopped arriving before all of it was read, so it is not shown.',
  plain: 'The raw export stopped arriving before all of it was read, so it is not shown. Nothing was changed. Reload the page to try again.',
};

/** The bytes of one page of Raw (a `Range` of the held original), never the rest of the raw export. */
async function readPage(path: string, revision: string, page: number): Promise<Answer> {
  const { from, to } = rawPageWindow(page);
  try {
    const response = await apiRaw(`${path}${revision}`, { headers: { accept: '*/*', range: `bytes=${from}-${to - 1}` } });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = { error: `http_${response.status}`, message: text.slice(0, 500) };
      }
      return { ok: false, problem: toProblem(new ApiError(response.status, body)) };
    }
    const bytes = await response.arrayBuffer().then(b => new Uint8Array(b), () => null);
    // The range that was sent says how many bytes there are: part of a page is never shown as if it were all of it.
    const sent = /^bytes (\d+)-(\d+)\/\d+$/.exec(response.headers.get('content-range') ?? '');
    if (!bytes || !sent || Number(sent[1]) !== from || bytes.byteLength !== Number(sent[2]) - from + 1) return { ok: false, problem: CUT_OFF };
    return { ok: true, shown: { sha256: response.headers.get('x-poii-sha256'), bytes, structure: null } };
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
}

/** What `asked` shows of a version's raw export (the newest version's when none is named); the person's own session reads it. */
async function read(asked: AskedView, sourceId: string, revisionId: string | undefined): Promise<Answer> {
  const path = `/v1/sources/${encodeURIComponent(sourceId)}/original`;
  if (asked.view !== 'structure') return readPage(path, query({ revisionId }), asked.rawPage);
  try {
    const structure = await apiJson<RawStructureView>(`${path}/structure${query({ revisionId, at: asked.at, from: asked.from || undefined })}`);
    return { ok: true, shown: { sha256: structure.sha256, bytes: null, structure } };
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
}

/**
 * Asks for the view the address names (`?view=`), beside the Reader's own calls and not after them
 * (docs/quality/page-budgets.md: at most two rounds). `openRawExport` then says whether it is used.
 */
export function askRawExport(asked: AskedView | null, sourceId: string, revisionId: string | undefined): Asking | null {
  return asked && { asked, answer: read(asked, sourceId, revisionId) };
}

/**
 * What the view open shows, from what `askRawExport` asked for; null when the raw export is not shown. The address may
 * name no version, or a page past the last one, so the answer is used only when it is of the version being read (by
 * SHA-256) and of the page shown: a version added in between is not shown under this one's name. Otherwise it is asked
 * for again, now that both are known.
 */
export function openRawExport(asking: Asking | null, views: RawViews, sourceId: string, revision: Revision): Promise<Answer> | null {
  const original = views.state === 'held' ? revision.original : null;
  if (!original || views.view === 'read') return null;
  const place: AskedView = { view: views.view, rawPage: views.rawPage, at: views.at, from: views.from };
  const again = () => read(place, sourceId, revision.id);
  if (!asking || (place.view !== 'structure' && asking.asked.rawPage !== place.rawPage)) return again();
  return asking.answer.then(answer => (answer.ok && answer.shown.sha256 !== original.sha256 ? again() : answer));
}

/** What went wrong reading the original, in plain words: missing bytes get a sentence of their own. */
function OriginalProblem({ problem }: { problem: Problem }) {
  if (problem.code === 'original_missing') {
    return (
      <p className="notice warn" role="status" data-testid="raw-missing" data-code="original_missing">
        POII has a record of this raw export, but its bytes are missing from storage. The readable copy is not affected. A backup made
        before they went missing still holds them.
      </p>
    );
  }
  return <ProblemNotice problem={problem} title="The raw export could not be read." />;
}

/** Raw or Structure in place of the readable text, or Raw beside it (Side by side); nothing for Read. */
export async function RawExportView({
  views, revision, original, quoted = [],
}: {
  views: RawViews;
  revision: Revision;
  original: ReturnType<typeof openRawExport>;
  /** The words the reading view marks, as its text shows them: Raw highlights the lines that hold them. */
  quoted?: readonly string[];
}) {
  if (views.view === 'read' || views.state !== 'held' || !revision.original) return null;
  if (!original) return null;
  const answer = await original;
  return views.view === 'structure' ? <StructurePanel views={views} revision={revision} answer={answer} /> : <RawPanel views={views} revision={revision} answer={answer} quoted={quoted} />;
}

/** Side by side: the Reader's text column holds the readable text and Raw, side by side in it from 1100 px. */
export function rawTextClass(views: RawViews): string {
  return views.wide ? v.sideBySideText! : '';
}

function RawPanel({ views, revision, answer, quoted }: { views: RawViews; revision: Revision; answer: Answer; quoted: readonly string[] }) {
  const original = revision.original!;
  const problem = answer.ok ? null : answer.problem;
  const bytes = answer.ok ? answer.shown.bytes : null;
  const page = bytes ? rawPageOf(bytes, rawPageWindow(views.rawPage).from, views.rawPage, original.byteLength) : null;
  const decoded = page ? decodeRaw(page.bytes) : null;
  // Only the quoted words that are on this page go to the browser with it.
  const found = decoded ? quoted.filter(words => rawLines(decoded.text, [words], false)?.some(line => line.quoted || line.words)) : [];
  const lines = decoded ? rawLines(decoded.text, found, !!page && page.start > 0) : null;
  const pageHref = (n: number) => views.href({ view: views.view === 'side_by_side' ? 'side_by_side' : 'raw', rawPage: n });
  return (
    <section className={v.panel} id="raw-view" aria-labelledby="raw-view-title" data-testid="raw-view" data-view={views.view}>
      <h2 id="raw-view-title" className={v.title}>{views.wide ? 'The same conversation, raw' : 'Raw export'}</h2>
      <p className={v.lead}>
        Exactly the bytes POII holds of this conversation, as they sat in the export, every branch included. Shown as text: nothing in it
        runs.
      </p>
      {problem ? <OriginalProblem problem={problem} /> : null}
      {page && decoded ? (
        <>
          <p className={v.where} data-testid="raw-where">
            Bytes {count(page.start + 1)} to {count(page.end)} of {count(original.byteLength)}
            {page.pages > 1 ? ` · page ${page.page} of ${page.pages}` : ''}
            {lines && page.page > 1 ? ' · lines counted from the top of this page' : ''}
          </p>
          {page.page > 1 ? <p className={v.continued}>Continued from the previous page</p> : null}
          <pre
            className={`${v.bytes}${lines ? ` ${v.lines}` : ''}`}
            // Beside the text it scrolls in a frame of its own, which a keyboard can reach.
            {...(views.wide ? { role: 'region', 'aria-label': 'Raw export, as text', tabIndex: 0 } : {})}
            data-testid="raw-text"
            data-start={page.start}
            data-end={page.end}
          >
            {lines ? <RawLines text={decoded.text} quoted={found} midway={page.start > 0} /> : decoded.text}
          </pre>
          {lines?.some(line => line.quoted || line.words) ? (
            <p className={v.state} data-testid="raw-quoted">
              The highlighted {lines.some(line => line.words) ? 'words are' : 'line is'} a passage marked in the reading view. Nothing in the original is changed by reading
              or marking it.
            </p>
          ) : null}
          {page.page < page.pages ? <p className={v.continued}>Continues on the next page</p> : null}
          {decoded.replaced ? (
            <p className="notice warn" data-testid="raw-not-utf8">
              Some bytes on this page are not UTF-8 text. They show as � here; the bytes POII holds are unchanged.
            </p>
          ) : null}
          {page.pages > 1 ? (
            <nav className={v.pager} aria-label="Pages of the raw export">
              {page.page > 1 ? <a href={pageHref(page.page - 1)}>Previous page</a> : <span />}
              <span>
                Page {page.page} of {page.pages}
              </span>
              {page.page < page.pages ? <a href={pageHref(page.page + 1)}>Next page</a> : <span />}
            </nav>
          ) : null}
        </>
      ) : null}
      <TechnicalDetails revision={revision} />
    </section>
  );
}

/** Under "Technical details" (ADR-0023 §6): the SHA-256, the exact size, the media type and what made the readable copy. */
function TechnicalDetails({ revision }: { revision: Revision }) {
  const original = revision.original!;
  return (
    <details className={v.technical} data-testid="raw-technical">
      <summary className="fold">Technical details</summary>
      <dl className={v.facts}>
        <div>
          <dt>SHA-256 of the raw export</dt>
          <dd className={v.code} data-testid="raw-sha">{original.sha256}</dd>
        </div>
        <div>
          <dt>Size</dt>
          <dd>
            {count(original.byteLength)} bytes · {original.mediaType}
          </dd>
        </div>
        {revision.textMadeBy ? (
          <div>
            <dt>Readable copy made by</dt>
            <dd data-testid="raw-made-by">
              <span className={v.code}>{revision.textMadeBy.name}</span>, version {revision.textMadeBy.version}
            </dd>
          </div>
        ) : null}
      </dl>
    </details>
  );
}

/** A row's name: a field's own name, or "Item 3" for the third value of a list. */
const nameOf = (name: string | number) => (typeof name === 'number' ? `Item ${name + 1}` : name);

/**
 * The kind of a value, in words, its code beside it (ADR-0014). The tooltip only where a part is opened. In a row of
 * the tree, like the row's name and value, it is a bare element the stylesheet reaches through the tree: a page of
 * Structure sends each row twice (HTML and React's data), so a row carries no class or test id of its own, and words side
 * by side are one string (React parts two of them with a comment).
 */
function KindTag({ kind, tip = false }: { kind: RawStructureRow['kind']; tip?: boolean }) {
  return tip ? (
    <small className={v.kind} data-code={kind} title={codeTitle(jsonKindTerms, kind)}>
      {labelOf(jsonKindTerms, kind)}
    </small>
  ) : (
    <small data-code={kind}>{labelOf(jsonKindTerms, kind)}</small>
  );
}

type OpenPart = (at: string, from?: number) => string;

/** One value of Structure: a part drawn as a disclosure with its values, or a link that opens it; any other value as text. */
function Row({ row, depth, open, inRaw }: { row: RawStructureRow; depth: number; open: OpenPart; inRaw: string }) {
  // A field's name is the export's own text (mono); "Item 3" is POII's words.
  const name = typeof row.name === 'number' ? <b>{nameOf(row.name)}</b> : <code>{row.nameLength ? `${row.name}…` : row.name}</code>;
  // A path too long for an address opens nothing here.
  const tooFar = <a href={inRaw}>Read it in Raw</a>;
  if (isPart(row.kind)) {
    const n = row.count ?? 0;
    const openLink = n ? (
      row.at === null ? tooFar : (
        <a href={open(row.at)} aria-label={`Open ${nameOf(row.name)}`}>
          Open
        </a>
      )
    ) : null;
    if (!row.children || !n) {
      return (
        <li>
          {name} <KindTag kind={row.kind} />
          {` · ${count(n)} `}
          {openLink}
        </li>
      );
    }
    const more = n - row.children.length;
    return (
      <li>
        <details className={v.fold} open={depth === 1}>
          <summary>
            {name} <KindTag kind={row.kind} />
            {` · ${count(n)}`}
          </summary>
          <ul className={v.tree}>
            {row.children.map((child, i) => (
              <Row key={i} row={child} depth={depth + 1} open={open} inRaw={inRaw} />
            ))}
          </ul>
          <p className={v.more}>
            {more ? `${count(more)} more not listed here. ` : ''}
            {openLink}
          </p>
        </details>
      </li>
    );
  }
  return (
    <li>
      {name} <KindTag kind={row.kind} />{' '}
      <samp>{row.kind === 'string' ? `“${row.value ?? ''}${row.length ? '…' : ''}”` : row.value}</samp>
      {row.length ? (
        <>
          {' '}
          {row.at === null ? tooFar : <a href={open(row.at)}>{`All ${count(row.length)} characters`}</a>}
        </>
      ) : null}
    </li>
  );
}

function StructurePanel({ views, revision, answer }: { views: RawViews; revision: Revision; answer: Answer }) {
  const original = revision.original!;
  const problem = answer.ok ? null : answer.problem;
  const shown = answer.ok ? answer.shown.structure : null;
  const part = shown?.part ?? null;
  const open: OpenPart = (at, from) => views.href({ view: 'structure', at, ...(from ? { from } : {}) });
  const inRaw = part ? views.href({ view: 'raw', rawPage: rawPageAt(part.startByte) }) : '';

  return (
    <section className={v.panel} id="raw-view" aria-labelledby="raw-view-title" data-testid="structure-view">
      <h2 id="raw-view-title" className={v.title}>What this file holds</h2>
      <p className={v.lead}>
        The raw export read as JSON: its fields and lists in the order the export writes them. Open a part to see what it holds.
      </p>
      {problem ? <OriginalProblem problem={problem} /> : null}
      {shown?.state === 'too_large' ? (
        <p className="notice" role="status" data-testid="structure-too-large">
          This raw export is {formatBytes(original.byteLength)}. Structure draws the tree of a raw export up to {STRUCTURE_MAX_BYTES / 1024 / 1024} MB;
          read this one in <a href={views.href({ view: 'raw' })}>Raw</a>, a page at a time.
        </p>
      ) : null}
      {shown?.state === 'not_json' ? (
        <p className="notice warn" role="status" data-testid="structure-not-json">
          This raw export cannot be read as JSON ({shown.notJson}). <a href={views.href({ view: 'raw' })}>Raw</a> shows its bytes as they are.
        </p>
      ) : null}
      {shown?.replaced ? (
        <p className="notice warn" data-testid="raw-not-utf8">
          Some bytes of this raw export are not UTF-8 text. They show as � here; the bytes POII holds are unchanged.
        </p>
      ) : null}
      {shown?.state === 'no_such_part' ? (
        <p className="notice warn" role="status" data-testid="structure-no-part">
          This part is not in the raw export. <a href={open('')}>Go to the top</a>
        </p>
      ) : null}
      {part ? (
        <>
          <nav className={v.crumbs} aria-label="Where this part is in the raw export" data-testid="structure-crumbs">
            <ol>
              <li>{part.path.length ? <a href={open('')}>Top</a> : <span aria-current="true">Top</span>}</li>
              {part.path.map((step, i) => (
                <li key={i}>
                  <span aria-hidden="true">› </span>
                  {i < part.path.length - 1 ? (
                    <a href={open(step.at)}>{nameOf(step.name)}</a>
                  ) : (
                    <span aria-current="true">{nameOf(step.name)}</span>
                  )}
                </li>
              ))}
            </ol>
          </nav>
          <p className={v.where} data-testid="structure-part">
            <KindTag kind={part.kind} tip />
            {isPart(part.kind) ? ` · ${count(part.count)}` : ''}
            {isPart(part.kind) && part.count > STRUCTURE_PAGE
              ? ` · values ${count(part.from + 1)} to ${count(Math.min(part.from + STRUCTURE_PAGE, part.count))}`
              : ''}{' '}
            · <a href={inRaw}>See it in Raw</a>
          </p>
          {isPart(part.kind) ? (
            part.rows.length ? (
              <ul className={`${v.tree} ${v.top}`} data-testid="structure-tree">
                {part.rows.map((row, i) => (
                  <Row key={i} row={row} depth={1} open={open} inRaw={inRaw} />
                ))}
              </ul>
            ) : (
              <p className={v.lead}>Nothing is in it.</p>
            )
          ) : (
            <pre className={v.bytes} data-testid="structure-value">
              {part.value}
            </pre>
          )}
          {part.length ? (
            <p className={v.continued}>
              The first {count(part.value?.length ?? 0)} of {count(part.length)} characters. The rest is in{' '}
              <a href={inRaw}>Raw</a>.
            </p>
          ) : null}
          {isPart(part.kind) && part.count > STRUCTURE_PAGE ? (
            <nav className={v.pager} aria-label="Values of this part">
              {part.from > 0 ? <a href={open(part.at, part.from - STRUCTURE_PAGE)}>Previous values</a> : <span />}
              <span>
                {count(part.from + 1)} to {count(Math.min(part.from + STRUCTURE_PAGE, part.count))} of {count(part.count)}
              </span>
              {part.from + STRUCTURE_PAGE < part.count ? <a href={open(part.at, part.from + STRUCTURE_PAGE)}>Next values</a> : <span />}
            </nav>
          ) : null}
        </>
      ) : null}
      <TechnicalDetails revision={revision} />
    </section>
  );
}
