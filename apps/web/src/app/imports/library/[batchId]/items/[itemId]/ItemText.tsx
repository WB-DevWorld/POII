import type { ReadingLayout } from '@poii/contracts';
import { markedText } from '@/components/MarkedText';
import { formatTime } from '@/lib/format';
import { markdownSpans } from '@/lib/markdown';
import r from '@/app/sources/[id]/read/reading.module.css';

// A library item's text read in the Reader (ADR-0023 §5): the reading view's own text renderer (components/MarkedText.tsx)
// and its classes, so it reads exactly as the source will once it is brought in, Markdown styled but kept as written.
// Read-only: no marks (nothing quotes it yet), no folds (a fold hides messages without marks, and here all are), no
// selection to mark. Rendered on the server as text, never as HTML, so it reads the same without JavaScript.
export function ItemText({ text, layout, label }: { text: string; layout: ReadingLayout; label: string }) {
  const { renderLines } = markedText({ text, md: markdownSpans(text), marks: [], markHref: () => '#' });
  return (
    <article className={r.text} aria-label={label} data-testid="item-preview" data-kind={layout.kind}>
      {layout.blocks.length ? (
        layout.blocks.map((block, i) => {
          if (block.type === 'message') {
            return (
              <section key={i} className={r.message} data-testid="preview-message" data-role={block.role}>
                <header className={r.messageHead}>
                  <span className={r.speaker}>{block.speaker}</span>
                  <span className={r.when}>{block.at ? formatTime(block.at) : 'time not recorded'}</span>
                </header>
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
        })
      ) : (
        <p className="hint">This item has no text.</p>
      )}
    </article>
  );
}
