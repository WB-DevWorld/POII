'use client';

import { useEffect, useState } from 'react';
import { shapeOf } from '@/lib/labels';
import { MAX_PASSAGE } from '@/lib/reading';
import styles from './SelectToMark.module.css';

// ADR-0015 §3, "marking from text": select any passage in the reading view and choose what it is. Every piece of
// shown text carries its offset in the raw revision text (`data-o`), so a selection maps back to exact
// [start, end) offsets; labels and line breaks in between are skipped. The bar sits at the bottom of the screen,
// away from the phone's own selection menu. Choosing a kind opens the form to save the suggestion; "Label" opens the
// form to put a topic, tag or mention on the passage (ADR-0015 §6). Both are plain links to `?select=`, which the
// page renders on the server, so the forms themselves work without JavaScript.

type Span = { start: number; end: number };

/** Offset of a range boundary inside a `data-o` element, whose only content is one text node. */
function offsetWithin(el: HTMLElement, container: Node, offset: number): number {
  if (container.nodeType === Node.TEXT_NODE) return offset;
  if (container === el) return offset === 0 ? 0 : (el.textContent ?? '').length;
  return 0;
}

/** The raw-text span a DOM range covers inside `root`, or null when it covers no text. */
export function spanOfRange(root: HTMLElement, range: Range): Span | null {
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-o]'))) {
    if (!range.intersectsNode(el)) continue;
    const o = Number(el.dataset.o);
    const length = (el.textContent ?? '').length;
    const s = el.contains(range.startContainer) ? o + offsetWithin(el, range.startContainer, range.startOffset) : o;
    const e = el.contains(range.endContainer) ? o + offsetWithin(el, range.endContainer, range.endOffset) : o + length;
    if (e <= s) continue;
    start = Math.min(start, s);
    end = Math.max(end, e);
  }
  return end > start ? { start, end } : null;
}

export function SelectToMark({ containerId, base, kinds }: { containerId: string; base: string; kinds: Array<{ code: string; label: string }> }) {
  const [span, setSpan] = useState<Span | null>(null);

  useEffect(() => {
    const root = document.getElementById(containerId);
    if (!root) return;
    const update = () => {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return setSpan(null);
      const range = selection.getRangeAt(0);
      if (!root.contains(range.commonAncestorContainer)) return setSpan(null);
      setSpan(spanOfRange(root, range));
    };
    document.addEventListener('selectionchange', update);
    // A passage selected while the page was still loading (before this listener existed) counts too.
    update();
    return () => document.removeEventListener('selectionchange', update);
  }, [containerId]);

  if (!span) return null;
  const tooLong = span.end - span.start > MAX_PASSAGE;
  const select = `${base}${base.includes('?') ? '&' : '?'}select=${span.start}-${span.end}`;
  const link = (kind: string) => `${select}&kind=${kind}#new-mark`;
  return (
    // Pressing the bar must not clear the selection, or the bar would vanish before the click lands.
    <div className={styles.bar} role="region" aria-label="Mark the selected passage" data-testid="select-to-mark" onMouseDown={e => e.preventDefault()}>
      {tooLong ? (
        <p>That passage is too long to quote. Select at most {MAX_PASSAGE.toLocaleString('en')} characters.</p>
      ) : (
        <>
          <p>Mark the selected words as</p>
          <div className={styles.kinds}>
            {kinds.map(k => (
              <a key={k.code} className={styles.kind} href={link(k.code)} data-kind={k.code}>
                <span aria-hidden="true">{shapeOf(k.code)}</span> {k.label}
              </a>
            ))}
            {/* Or give the passage a topic, tag or mention: the reading view's "Label this passage" card. */}
            <a className={`${styles.kind} ${styles.label}`} href={`${select}&label=1#new-label`} data-action="label">
              Label
            </a>
          </div>
          {/* Or quote it for a record that already exists (sketch 3): the reading view's "Add as evidence" card. */}
          <a className={styles.cite} href={`${select}&cite=1#new-evidence`} data-action="cite">
            Add as evidence to an existing record…
          </a>
        </>
      )}
    </div>
  );
}
