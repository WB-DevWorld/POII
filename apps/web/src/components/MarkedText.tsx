import type { ReactNode } from 'react';
import type { ReadingBlock, ReadingMark } from '@poii/contracts';
import s from '@/app/sources/[id]/read/reading.module.css';
import p from '@/components/ReaderPassage.module.css';
import { labelOf, markStateTerms, recordKindTerms, shapeOf } from '@/lib/labels';
import { styledRuns, type MdSpan } from '@/lib/markdown';
import { markStateOf, piecesOf, primaryMark, type MarkState } from '@/lib/reading';

// The reading view's text with its marks (ADR-0015 §3), built once and used by the reading view and by an Ask POII chat
// (ADR-0020 §9, which reuses the reading view's conversation layout and marks). Rendered on the server from the raw
// revision text: nothing from a source is ever rendered as HTML.
//
// A mark shows its kind by word, shape and colour, and its state by word and by the line under it (solid when
// confirmed, dashed when awaiting review, grey and struck through when replaced), never by colour alone.
//
// The text is sent twice, as HTML and again in the data React takes the page over with, and so is every element
// around it, so the markup stays lean: one `data-o` span per run of text, each Markdown run its own (styled but kept
// exactly as written), so selecting and marking still map to the raw text; the line breaks between a block's slices as
// plain text (the text flows with `white-space: pre-wrap`); short keys; no attribute without a value.
//
// A passage a link points to (`passage`, lib/reader-passage.ts) is drawn with the marker, exactly its characters: plain
// text in a `<mark data-passage>` of its own, and a record's mark that lies in it keeps its label and its line and takes
// the marker too. The first stretch drawn carries `id="span"`, the anchor the details page uses, so the address
// scrolls there without JavaScript.

export type MarkedTextOptions = {
  text: string;
  /** Markdown spans of the whole text (lib/markdown.ts markdownSpans). */
  md: readonly MdSpan[];
  marks: readonly ReadingMark[];
  /** Where a mark's label leads. */
  markHref: (mark: ReadingMark) => string;
  /** The marks a filter keeps; the others go quiet in the text (every mark when not given). */
  kept?: (mark: ReadingMark) => boolean;
  /** A mark's state (its record's when not given); the reading view also reads Replaced from the approvals in force. */
  stateOf?: (mark: ReadingMark) => MarkState;
  /** The open mark, drawn as selected. */
  selectedId?: string;
  /** Words added to each mark label's accessible name, such as where it leads. */
  labelSuffix?: string;
  /**
   * The passage a link points to, in raw offsets: drawn as the quoted passage. `near` is the offset of the nearest shown
   * text (the start of one of a block's slices) when nothing of the passage is shown as text: it gets a flag instead.
   */
  passage?: { start: number; end: number; near?: number | null };
};

/** The passage's stand-in among the marks, so the text is cut at its edges too. Never a real evidence id. */
const PASSAGE = ' passage';

/** A renderer for one page of text: marks start where their first piece is drawn, which carries the mark's label and anchor. */
export function markedText({
  text, md, marks, markHref, kept = () => true, stateOf = m => markStateOf(m.record), selectedId, labelSuffix = '', passage,
}: MarkedTextOptions) {
  const byId = new Map<string, ReadingMark>(marks.map(m => [m.evidenceId, m]));
  const started = new Set<string>();
  const cuts = passage && passage.end > passage.start ? [...marks, { evidenceId: PASSAGE, startChar: passage.start, endChar: passage.end }] : marks;
  /** The anchor goes on the first stretch of the passage drawn on this page, once. */
  let anchored = false;
  const anchor = () => {
    if (anchored) return {};
    anchored = true;
    return { id: 'span' };
  };

  function styledText(start: number, end: number): ReactNode[] {
    return styledRuns(start, end, md).map(run =>
      run.kind ? (
        <span key={run.start} data-o={run.start} className={s[`md_${run.kind}`]}>
          {text.slice(run.start, run.end)}
        </span>
      ) : (
        <span key={run.start} data-o={run.start}>
          {text.slice(run.start, run.end)}
        </span>
      ),
    );
  }

  function renderRange(range: readonly [number, number]): ReactNode[] {
    // Nothing of the passage is shown as text: the nearest text says so, and is where the address scrolls to.
    const flag: ReactNode[] =
      passage && passage.near === range[0] && !anchored
        ? [
            <span key={`n${range[0]}`} {...anchor()} className={p.near} data-testid="passage-near">
              Nearest place
            </span>,
          ]
        : [];
    const pieces = piecesOf(range, cuts).flatMap(found => {
      const quoted = found.marks.includes(PASSAGE);
      const piece = quoted ? { ...found, marks: found.marks.filter(id => id !== PASSAGE) } : found;
      const primary = primaryMark(piece.marks, byId);
      if (!primary) {
        if (!quoted || piece.end <= piece.start) return styledText(piece.start, piece.end);
        return (
          <mark key={`p${piece.start}`} {...anchor()} className={p.passage} data-passage="">
            {styledText(piece.start, piece.end)}
          </mark>
        );
      }
      const state = stateOf(primary);
      const kind = primary.record.kind;
      // Every mark gets its label on the first piece where it is seen, overlapping marks included.
      const starting = piece.marks.filter(m => !started.has(m)).map(m => byId.get(m)!).filter(Boolean);
      for (const m of starting) started.add(m.evidenceId);
      // Quiet when the filter keeps none of the marks on this piece; the text itself is always shown.
      const dimmed = !piece.marks.some(id => kept(byId.get(id)!));
      const classes = [s.mark, s[`kind_${kind}`], s[`state_${state}`]];
      if (piece.marks.length > 1) classes.push(s.overlap);
      if (dimmed) classes.push(s.dim);
      if (selectedId && piece.marks.includes(selectedId)) classes.push(s.selected);
      if (quoted) classes.push(p.passage);
      return (
        <mark
          key={`m${piece.start}`}
          {...(quoted ? { ...anchor(), 'data-passage': '' } : {})}
          className={classes.join(' ')}
          data-evidence={primary.evidenceId}
          data-kind={kind}
          data-state={state}
          data-marks={piece.marks.length}
          {...(dimmed ? { 'data-dimmed': 'true' } : {})}
        >
          {starting.map(m => {
            const mState = stateOf(m);
            return (
              <a
                key={m.evidenceId}
                id={`mark-${m.evidenceId}`}
                className={`${s.tag} ${s[`kind_${m.record.kind}`]}${kept(m) ? '' : ` ${s.dim}`}`}
                data-state={mState}
                {...(kept(m) ? {} : { 'data-dimmed': 'true' })}
                href={markHref(m)}
                aria-label={`${labelOf(recordKindTerms, m.record.kind)}, ${labelOf(markStateTerms, mState).toLowerCase()}: ${m.record.title}${labelSuffix}`}
                data-testid="mark-tag"
                data-evidence={m.evidenceId}
              >
                <span aria-hidden="true">{shapeOf(m.record.kind)}</span> {labelOf(recordKindTerms, m.record.kind)}
                <span className={s.tagState}> · {labelOf(markStateTerms, mState).toLowerCase()}</span>
              </a>
            );
          })}
          {styledText(piece.start, piece.end)}
        </mark>
      );
    });
    return flag.length ? [...flag, ...pieces] : pieces;
  }

  /** A block's slices, a line break between two. */
  function renderLines(block: Pick<ReadingBlock, 'ranges'>): ReactNode[] {
    return block.ranges.flatMap((range, i) => (i ? ['\n', ...renderRange(range)] : renderRange(range)));
  }

  return { renderRange, renderLines };
}
