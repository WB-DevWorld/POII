import type { ReactNode } from 'react';
import type { ReadingBlock, ReadingLayout, ReadingPart } from '@poii/contracts';
import { FileText } from '@/components/FileParts';
import { fileLayout, filePages } from '@/lib/file-parts';
import { formatTime } from '@/lib/format';
import { markedRuns, type NumberedSpan } from '@/lib/offsets';
import s from './LayoutPreview.module.css';

// An item of the import library read before it is imported (ADR-0015 §4): the same layout as the reading view
// (a conversation or an article, exact slices of the text), without marks, since nothing quotes it yet. A shared
// conversation (ADR-0016 slice 2) and the offline copy of a source (ADR-0015 §10) use it too, with marks drawn and
// numbered. Rendered as text only, never as HTML.
//
// A file that is not text (ADR-0025 §4), given its map (`parts`), is shown as the Reader shows it, all of it at once:
// under the headings of its pages, sheets and slides ("Page 4 of 20", "Sheet: Prices"), a part with no text saying so
// in its place, a sheet as a table (components/FileParts.tsx `FileText`, the Reader's own). Its blocks are the API's.

/**
 * Draws a range of the text. With marks, each marked piece is highlighted, and the first piece of each mark carries
 * its number, which leads to that mark in the list below the text (`#mark-<n>`). `seen` remembers the numbers already
 * drawn, across the blocks of one text.
 */
function range(text: string, a: number, b: number, marks: readonly NumberedSpan[], seen: Set<number>): ReactNode {
  return marks.length ? markedRuns(a, b, marks).map(run => piece(text, run.start, run.end, run.marks, seen)) : text.slice(a, b);
}

/** Draws a block's text, a line at a time. */
function lines(text: string, block: ReadingBlock, marks: readonly NumberedSpan[], seen: Set<number>) {
  return block.ranges.map(([a, b], i) => (
    <span key={i}>
      {range(text, a, b, marks, seen)}
      {i + 1 < block.ranges.length ? '\n' : null}
    </span>
  ));
}

function piece(text: string, start: number, end: number, over: number[], seen: Set<number>): ReactNode {
  const words = text.slice(start, end);
  if (!over.length) return <span key={start}>{words}</span>;
  const fresh = over.filter(n => !seen.has(n));
  for (const n of fresh) seen.add(n);
  return (
    <span key={start}>
      {fresh.map(n => (
        <a key={n} className={s.ref} href={`#mark-${n}`} data-testid="mark-ref">
          <span className="visually-hidden">Mark </span>
          {n}
        </a>
      ))}
      <mark className={s.mark} data-marks={over.join(' ')}>{words}</mark>
    </span>
  );
}

export function LayoutPreview({
  text,
  layout,
  parts,
  assistantLabel,
  marks = [],
  label = 'Text of the item',
  testId = 'item-preview',
}: {
  text: string;
  layout: ReadingLayout;
  /** The map of a file that is not text (`ReadingView.parts`); absent for every other source. */
  parts?: readonly ReadingPart[] | null;
  assistantLabel?: string;
  marks?: readonly NumberedSpan[];
  label?: string;
  testId?: string;
}) {
  const seen = new Set<number>();
  const draw = (block: ReadingBlock, i: number) => {
    if (block.type === 'message') {
      return (
        <section key={i} className={`${s.message} ${block.role === 'assistant' ? s.assistant : s.person}`} data-testid="preview-message" data-role={block.role}>
          <header className={s.head}>
            <span className={s.speaker}>{block.role === 'assistant' && assistantLabel ? assistantLabel : block.speaker}</span>
            <span className={s.when}>{block.at ? formatTime(block.at) : 'time not recorded'}</span>
          </header>
          <p className={s.flow}>{lines(text, block, marks, seen)}</p>
        </section>
      );
    }
    if (block.type === 'heading') {
      const Tag = `h${Math.min(6, block.level + 1)}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      return <Tag key={i} className={s.heading}>{lines(text, block, marks, seen)}</Tag>;
    }
    return (
      <p key={i} className={`${s.flow} ${block.type === 'note' ? s.note : ''}`}>
        {lines(text, block, marks, seen)}
      </p>
    );
  };
  // A file read by pages, sheets or slides: one reader's page holding all of it, each part under its heading. A Word
  // file is read by paragraphs, its headings drawn as headings, like any document.
  const file = parts ? fileLayout(parts, text) : null;
  const page = parts && file?.paged ? filePages(parts, file, text, [], Number.POSITIVE_INFINITY)[0]! : null;
  return (
    <article className={s.preview} aria-label={label} data-testid={testId} data-kind={layout.kind}>
      {page && parts ? (
        <FileText
          parts={parts}
          page={page}
          renderBlock={part => draw(part.block, part.at)}
          renderRange={([a, b]) => [<span key={a}>{range(text, a, b, marks, seen)}</span>]}
        />
      ) : layout.blocks.length ? (
        layout.blocks.map(draw)
      ) : (
        <p className={s.note}>This item has no text.</p>
      )}
    </article>
  );
}
