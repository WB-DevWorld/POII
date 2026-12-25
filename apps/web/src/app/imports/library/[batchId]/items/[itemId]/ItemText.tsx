import type { ReadingBlock, ReadingLayout, ReadingPart } from '@poii/contracts';
import { FileText } from '@/components/FileParts';
import { markedText } from '@/components/MarkedText';
import { MessageHead } from '@/components/MessageHead';
import { fileLayout, filePages } from '@/lib/file-parts';
import { formatTime, messageTime } from '@/lib/format';
import { markdownSpans } from '@/lib/markdown';
import { initials } from '@/lib/reader-panel';
import r from '@/app/sources/[id]/read/reading.module.css';

// A library item's text read in the Reader (ADR-0023 §5): the reading view's own text renderer (components/MarkedText.tsx)
// and its classes, so it reads exactly as the source will once it is brought in, Markdown styled but kept as written.
// Read-only: no marks (nothing quotes it yet), no folds (a fold hides messages without marks, and here all are), no
// selection to mark. Rendered on the server as text, never as HTML, so it reads the same without JavaScript.
//
// A file that is not text (ADR-0025 §4, §9), given its map (`parts`), is drawn as the Reader draws it, all of it at once:
// under the headings of its pages, sheets and slides (components/FileParts.tsx `FileText`), its text not read as Markdown.

/**
 * A conversation's text opens with what the import wrote above its messages: the title again, and a note with the
 * provider, the origin key and the order of the messages. The page's heading already says the title, and keys belong
 * under Technical details (ADR-0023 §6), so the text starts at the first message; the note's words are returned to be
 * shown there.
 */
export function itemPreamble(text: string, layout: ReadingLayout): { blocks: ReadingBlock[]; note: string } {
  const first = layout.blocks.findIndex(b => b.type === 'message');
  if (layout.kind !== 'conversation' || first <= 0) return { blocks: layout.blocks, note: '' };
  const note = layout.blocks
    .slice(0, first)
    .filter(b => b.type === 'note')
    .map(b => b.ranges.map(([a, z]) => text.slice(a, z)).join(' '))
    .join(' ')
    .trim();
  return { blocks: layout.blocks.slice(first), note };
}

export function ItemText({
  text, layout, blocks, parts, label,
}: {
  text: string;
  layout: ReadingLayout;
  blocks: readonly ReadingBlock[];
  /** The map of a file that is not text (`ImportItemPreview.parts`); absent for every other item. */
  parts?: readonly ReadingPart[] | null;
  label: string;
}) {
  const { renderLines, renderRange } = markedText({ text, md: parts ? [] : markdownSpans(text), marks: [], markHref: () => '#' });
  const draw = (block: ReadingBlock, i: number) => {
    if (block.type === 'message') {
      return (
        <section key={i} className={r.message} data-testid="preview-message" data-role={block.role}>
          <MessageHead
            name={block.speaker}
            letters={block.role === 'assistant' ? undefined : initials(block.speaker)}
            {...(block.at ? { at: block.at, when: messageTime(block.at), full: formatTime(block.at) } : {})}
          />
          <div className={r.flow}>{renderLines(block)}</div>
        </section>
      );
    }
    if (block.type === 'heading') {
      const Tag = `h${Math.min(6, block.level + 1)}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      return (
        <Tag key={i} className={r.heading}>
          {renderLines(block)}
        </Tag>
      );
    }
    return (
      <p key={i} className={`${r.flow} ${block.type === 'note' ? r.note : r.paragraph}`}>
        {renderLines(block)}
      </p>
    );
  };
  // A file read by pages, sheets or slides: one page holding all of it, each part under its heading. A Word file is
  // read by paragraphs, its headings drawn as headings, like any document.
  const file = parts ? fileLayout(parts, text) : null;
  const page = parts && file?.paged ? filePages(parts, file, text, [], Number.POSITIVE_INFINITY)[0]! : null;
  return (
    <article className={r.text} aria-label={label} data-testid="item-preview" data-kind={layout.kind}>
      {page ? (
        <FileText sections={page.sections} renderBlock={part => draw(part.block, part.at)} renderRange={renderRange} />
      ) : blocks.length ? (
        blocks.map(draw)
      ) : (
        <p className="hint">This item has no text.</p>
      )}
    </article>
  );
}
