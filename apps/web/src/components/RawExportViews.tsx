import type { ReadingView } from '@poii/contracts';
import { ApiError, apiRaw, toProblem, type Problem } from '@/lib/api';
import { formatBytes } from '@/lib/backup';
import { codeTitle, jsonKindTerms, labelOf, rawExportStateTerms, readerViewTerms } from '@/lib/labels';
import {
  JsonShapeError, STRUCTURE_MAX_BYTES, STRUCTURE_PAGE, decodeRaw, isPart, rawPageAt, rawPageOf, rawPageWindow, readAnswer, readerViews, structureOf,
  type RawViews, type ReaderView, type StructureRow, type ViewPlace,
} from '@/lib/raw-views';
import { ProblemNotice } from './ProblemNotice';
import v from './RawExportViews.module.css';

// The four views of an imported conversation's raw export in the Reader (ADR-0023 §8, lib/raw-views.ts).
//
// RawViewsBar, in the Reader's header: the four views as links (`?view=`), the one open marked aria-current, and
// whether POII holds the raw export. RawExportView, in the Reader's layout: Raw or Structure in place of the readable
// text, or Raw beside it (Side by side). Read is the Reader as it always was. All of it is plain HTML rendered on the
// server: the views, the pages of Raw and the parts of Structure are links, and Structure's parts are native
// disclosures, so everything works without JavaScript.
//
// The raw export is never run or rendered as HTML: Raw puts its bytes, decoded as UTF-8, in a <pre> as text (React
// escapes it), and Structure shows names and values as text. Only a person reads it: the API refuses a token, the
// connector and AI context (`GET /v1/sources/:id/original`), and the web app reads it with the person's own session.
//
// When the readable copy was made by an older version of the importer than the one POII runs now, the bar also offers
// to make it again (lib/readable-copy.ts): a plain GET form whose button opens the page that says what happens first
// (app/sources/[id]/readable-copy). Nothing is made from the bar itself.

const count = (n: number) => n.toLocaleString('en-GB');

/** Side by side: the Reader's layout as one column, Read and Raw side by side in it from 1100 px, the rest below. */
export function rawLayoutClass(views: RawViews): string {
  return views.wide ? v.sideBySide! : '';
}

/** The offer of a new readable copy: the page it opens, and the importer versions that made the copy and run now. */
export type ReadableAgainOffer = { href: string; from: number; to: number };

export function RawViewsBar({ views, again }: { views: RawViews; again?: ReadableAgainOffer | null }) {
  if (views.state === 'not_applicable') return null;
  if (views.state === 'not_held') {
    return (
      <p className={v.state} data-testid="raw-export-state" data-code="not_held" title={codeTitle(rawExportStateTerms, 'not_held')}>
        {labelOf(rawExportStateTerms, 'not_held')}: POII holds only the readable copy of this conversation.
      </p>
    );
  }
  const place = (view: ViewPlace['view']): ViewPlace =>
    view === 'raw' || view === 'side_by_side' ? { view, rawPage: views.rawPage } : view === 'structure' && views.view === 'structure' ? { view, at: views.at } : { view };
  const bar = (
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
      <p className={v.state} data-testid="raw-export-state" data-code="held" title={codeTitle(rawExportStateTerms, 'held')}>
        {labelOf(rawExportStateTerms, 'held')} · {formatBytes(views.byteLength)}, as it sat in the export
      </p>
    </nav>
  );
  if (!again) return bar;
  return (
    <>
      {bar}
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

type Revision = ReadingView['revision'];

/**
 * The whole answer, never its body alone: once nothing refers to a Response, Node cancels its unread body, which then
 * reads as empty. The Reader asks early and reads late, so the answer would often be gone by then.
 */
type Opened = { ok: true; answer: Response } | { ok: false; problem: Problem };

/** The bytes ended before the page had what it asked for. */
const CUT_OFF: Problem = {
  code: 'raw_export_cut_off',
  message: 'The raw export stopped arriving before all of it was read, so it is not shown.',
  plain: 'The raw export stopped arriving before all of it was read, so it is not shown. Nothing was changed. Reload the page to try again.',
};

/** The held original of a version (the newest when none is named), as a stream; the person's own session reads it. */
async function openOriginal(sourceId: string, revisionId: string | undefined): Promise<Opened> {
  try {
    const response = await apiRaw(`/v1/sources/${encodeURIComponent(sourceId)}/original${revisionId ? `?revisionId=${encodeURIComponent(revisionId)}` : ''}`, {
      headers: { accept: '*/*' },
    });
    if (response.ok && response.body) return { ok: true, answer: response };
    const text = await response.text().catch(() => '');
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = { error: `http_${response.status}`, message: text.slice(0, 500) };
    }
    return { ok: false, problem: toProblem(new ApiError(response.status, body)) };
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
}

/**
 * Asks for the original as soon as the address names a view that shows it (`?view=`), beside the Reader's own calls and
 * not after them (docs/quality/page-budgets.md: at most two rounds). `openRawExport` then says whether it is used.
 */
export function askRawExport(asked: ReaderView | null | undefined, sourceId: string, revisionId: string | undefined): Promise<Opened> | null {
  return asked && asked !== 'read' ? openOriginal(sourceId, revisionId) : null;
}

/**
 * The original for the view open, from what `askRawExport` asked for; null when the view needs no bytes. The address may
 * name no version, so the bytes are used only when they are those of the version being read (by SHA-256): a version
 * added in between is not shown under this one's name, and this one's bytes are asked for instead.
 */
export function openRawExport(asking: Promise<Opened> | null, views: RawViews, sourceId: string, revision: Revision): Promise<Opened> | null {
  const original = views.state === 'held' ? revision.original : null;
  const needed = original && views.view !== 'read' && !(views.view === 'structure' && original.byteLength > STRUCTURE_MAX_BYTES);
  if (!needed) {
    dropRawExport(asking);
    return null;
  }
  if (!asking) return openOriginal(sourceId, revision.id);
  return asking.then(opened => {
    if (!opened.ok || opened.answer.headers.get('x-poii-sha256') === original.sha256) return opened;
    letGo(opened);
    return openOriginal(sourceId, revision.id);
  });
}

/** Asked for, but the page does not show it. */
export function dropRawExport(asking: Promise<Opened> | null) {
  void asking?.then(letGo);
}

/** Stops reading an answer that is not used. */
function letGo(opened: Opened) {
  if (opened.ok) void opened.answer.body?.cancel().catch(() => undefined);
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
export async function RawExportView({ views, revision, original }: { views: RawViews; revision: Revision; original: ReturnType<typeof openRawExport> }) {
  if (views.view === 'read' || views.state !== 'held' || !revision.original) return null;
  if (views.view === 'structure') return <StructurePanel views={views} revision={revision} opening={original} />;
  return original ? <RawPanel views={views} revision={revision} opening={original} /> : null;
}

/** Side by side: the Reader's text column holds the readable text and Raw, side by side in it from 1100 px. */
export function rawTextClass(views: RawViews): string {
  return views.wide ? v.sideBySideText! : '';
}

async function RawPanel({ views, revision, opening }: { views: RawViews; revision: Revision; opening: Promise<Opened> }) {
  const original = revision.original!;
  const { from, to } = rawPageWindow(views.rawPage, original.byteLength);
  const opened = await opening;
  const bytes = opened.ok ? await readAnswer(opened.answer, from, to) : null;
  const problem = !opened.ok ? opened.problem : bytes ? null : CUT_OFF;
  const page = bytes ? rawPageOf(bytes, from, views.rawPage, original.byteLength) : null;
  const decoded = page ? decodeRaw(page.bytes) : null;
  const pageHref = (n: number) => views.href({ view: views.view === 'side_by_side' ? 'side_by_side' : 'raw', rawPage: n });
  return (
    <section className={v.panel} id="raw-view" aria-labelledby="raw-view-title" data-testid="raw-view" data-view={views.view}>
      <h2 id="raw-view-title" className={v.title}>Raw export</h2>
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
          </p>
          {page.page > 1 ? <p className={v.continued}>Continued from the previous page</p> : null}
          <pre className={v.bytes} data-testid="raw-text" data-start={page.start} data-end={page.end}>
            {decoded.text}
          </pre>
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
      <summary>Technical details</summary>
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
 * Structure sends each row twice (HTML and React's data), so a row carries no class or test id of its own.
 */
function KindTag({ kind, tip = false }: { kind: StructureRow['kind']; tip?: boolean }) {
  return tip ? (
    <small className={v.kind} data-code={kind} title={codeTitle(jsonKindTerms, kind)}>
      {labelOf(jsonKindTerms, kind)}
    </small>
  ) : (
    <small data-code={kind}>{labelOf(jsonKindTerms, kind)}</small>
  );
}

type OpenPart = (path: readonly (string | number)[], from?: number) => string;

/** One value of Structure: a part drawn as a disclosure with its values, or a link that opens it; any other value as text. */
function Row({ row, depth, open }: { row: StructureRow; depth: number; open: OpenPart }) {
  // A field's name is the export's own text (mono); "Item 3" is POII's words.
  const name = typeof row.name === 'number' ? <b>{nameOf(row.name)}</b> : <code>{row.name}</code>;
  if (isPart(row.kind)) {
    const n = row.count ?? 0;
    const openLink = n ? (
      <a href={open(row.path)} aria-label={`Open ${nameOf(row.name)}`}>
        Open
      </a>
    ) : null;
    if (!row.children || !n) {
      return (
        <li>
          {name} <KindTag kind={row.kind} /> · {count(n)} {openLink}
        </li>
      );
    }
    const more = n - row.children.length;
    return (
      <li>
        <details className={v.fold} open={depth === 1}>
          <summary>
            {name} <KindTag kind={row.kind} /> · {count(n)}
          </summary>
          <ul className={v.tree}>
            {row.children.map(child => (
              <Row key={String(child.name)} row={child} depth={depth + 1} open={open} />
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
          <a href={open(row.path)}>
            All {count(row.length)} characters
          </a>
        </>
      ) : null}
    </li>
  );
}

async function StructurePanel({ views, revision, opening }: { views: RawViews; revision: Revision; opening: Promise<Opened> | null }) {
  const original = revision.original!;
  const lead = (
    <p className={v.lead}>
      The raw export read as JSON: its fields and lists in the order the export writes them. Open a part to see what it holds.
    </p>
  );
  if (!opening) {
    return (
      <section className={v.panel} id="raw-view" aria-labelledby="raw-view-title" data-testid="structure-view">
        <h2 id="raw-view-title" className={v.title}>Structure</h2>
        {lead}
        <p className="notice" role="status" data-testid="structure-too-large">
          This raw export is {formatBytes(original.byteLength)}. Structure draws the tree of a raw export up to {STRUCTURE_MAX_BYTES / 1024 / 1024} MB;
          read this one in <a href={views.href({ view: 'raw' })}>Raw</a>, a page at a time.
        </p>
        <TechnicalDetails revision={revision} />
      </section>
    );
  }
  const opened = await opening;
  let problem: Problem | null = opened.ok ? null : opened.problem;
  let text = '';
  let replaced = false;
  if (opened.ok) {
    const bytes = await readAnswer(opened.answer, 0, original.byteLength);
    if (bytes) ({ text, replaced } = decodeRaw(bytes));
    else problem = CUT_OFF;
  }
  let part: ReturnType<typeof structureOf> = null;
  let notJson: string | null = null;
  if (!problem) {
    try {
      part = structureOf(text, views.at, views.from);
    } catch (error) {
      if (error instanceof JsonShapeError) notJson = error.message;
      else problem = toProblem(error);
    }
  }
  const open: OpenPart = (path, from) => views.href({ view: 'structure', at: path, ...(from ? { from } : {}) });
  const inRaw = part ? views.href({ view: 'raw', rawPage: rawPageAt(text, part.start) }) : '';

  return (
    <section className={v.panel} id="raw-view" aria-labelledby="raw-view-title" data-testid="structure-view">
      <h2 id="raw-view-title" className={v.title}>Structure</h2>
      {lead}
      {problem ? <OriginalProblem problem={problem} /> : null}
      {notJson ? (
        <p className="notice warn" role="status" data-testid="structure-not-json">
          This raw export cannot be read as JSON ({notJson}). <a href={views.href({ view: 'raw' })}>Raw</a> shows its bytes as they are.
        </p>
      ) : null}
      {replaced && !problem ? (
        <p className="notice warn" data-testid="raw-not-utf8">
          Some bytes of this raw export are not UTF-8 text. They show as � here; the bytes POII holds are unchanged.
        </p>
      ) : null}
      {!problem && !notJson && !part ? (
        <p className="notice warn" role="status" data-testid="structure-no-part">
          This part is not in the raw export. <a href={open([])}>Go to the top</a>
        </p>
      ) : null}
      {part ? (
        <>
          <nav className={v.crumbs} aria-label="Where this part is in the raw export" data-testid="structure-crumbs">
            <ol>
              <li>{part.path.length ? <a href={open([])}>Top</a> : <span aria-current="true">Top</span>}</li>
              {part.path.map((step, i) => (
                <li key={i}>
                  <span aria-hidden="true">› </span>
                  {i < part!.path.length - 1 ? (
                    <a href={open(part!.path.slice(0, i + 1))}>{nameOf(step)}</a>
                  ) : (
                    <span aria-current="true">{nameOf(step)}</span>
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
                {part.rows.map(row => (
                  <Row key={String(row.name)} row={row} depth={1} open={open} />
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
              {part.from > 0 ? <a href={open(part.path, part.from - STRUCTURE_PAGE)}>Previous values</a> : <span />}
              <span>
                {count(part.from + 1)} to {count(Math.min(part.from + STRUCTURE_PAGE, part.count))} of {count(part.count)}
              </span>
              {part.from + STRUCTURE_PAGE < part.count ? <a href={open(part.path, part.from + STRUCTURE_PAGE)}>Next values</a> : <span />}
            </nav>
          ) : null}
        </>
      ) : null}
      <TechnicalDetails revision={revision} />
    </section>
  );
}
