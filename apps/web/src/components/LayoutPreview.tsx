import type { ReadingBlock, ReadingLayout } from '@poii/contracts';
import { formatTime } from '@/lib/format';
import s from './LayoutPreview.module.css';

// An item of the import library read before it is imported (ADR-0015 §4): the same layout as the reading view
// (a conversation or an article, exact slices of the text), without marks, since nothing quotes it yet.
// Rendered as text only, never as HTML.

function lines(text: string, block: ReadingBlock) {
  return block.ranges.map(([a, b], i) => (
    <span key={i}>
      {text.slice(a, b)}
      {i + 1 < block.ranges.length ? '\n' : null}
    </span>
  ));
}

export function LayoutPreview({ text, layout, assistantLabel }: { text: string; layout: ReadingLayout; assistantLabel?: string }) {
  return (
    <article className={s.preview} aria-label="Text of the item" data-testid="item-preview" data-kind={layout.kind}>
      {layout.blocks.length ? (
        layout.blocks.map((block, i) => {
          if (block.type === 'message') {
            return (
              <section key={i} className={`${s.message} ${block.role === 'assistant' ? s.assistant : s.person}`} data-testid="preview-message" data-role={block.role}>
                <header className={s.head}>
                  <span className={s.speaker}>{block.role === 'assistant' && assistantLabel ? assistantLabel : block.speaker}</span>
                  <span className={s.when}>{block.at ? formatTime(block.at) : 'time not recorded'}</span>
                </header>
                <p className={s.flow}>{lines(text, block)}</p>
              </section>
            );
          }
          if (block.type === 'heading') {
            const Tag = `h${Math.min(6, block.level + 1)}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
            return <Tag key={i} className={s.heading}>{lines(text, block)}</Tag>;
          }
          return (
            <p key={i} className={`${s.flow} ${block.type === 'note' ? s.note : ''}`}>
              {lines(text, block)}
            </p>
          );
        })
      ) : (
        <p className={s.note}>This item has no text.</p>
      )}
    </article>
  );
}
