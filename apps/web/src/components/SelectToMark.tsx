'use client';

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { shapeOf } from '@/lib/labels';
import { MAX_PASSAGE } from '@/lib/reading';
import styles from './SelectToMark.module.css';

// ADR-0015 §3, "marking from text": select any passage in the reading view and choose what it is. Every piece of
// shown text carries its offset in the raw revision text (`data-o`), so a selection maps back to exact
// [start, end) offsets; labels and line breaks in between are skipped. The bar sits at the bottom of the screen,
// away from the phone's own selection menu. Choosing a kind opens the form to save the suggestion; "Label" opens the
// form to put a topic, tag or mention on the passage (ADR-0015 §6). Both are plain links to `?select=`, which the
// page renders on the server, so the forms themselves work without JavaScript. "Ask about this passage" (ADR-0020 §9,
// when the page offers it) opens /ask with the passage pinned, as a plain link too.
//
// By keyboard alone (ADR-0015 Targets): browsers select text only with a mouse or a finger, unless caret browsing is
// switched on, so the text takes focus (Tab) and the arrow keys choose words in it. Left and Right move to the
// previous or next word, Up and Down to the nearest word on the line above or below, Home and End to the start or end
// of the line; with Shift they select more instead. Escape lets go of the selection. Tab moves on to the bar, and
// Escape or Shift+Tab there comes back to the text. What the keys select is an ordinary selection, so the bar and
// the forms behind it are the same ones a mouse uses.

type Span = { start: number; end: number };

/** One word of the shown text: a run of non-space characters inside one `data-o` element, with its raw offsets. */
type Word = { node: Text; from: number; to: number; start: number; end: number };

type Move = 'next' | 'previous' | 'below' | 'above' | 'lineStart' | 'lineEnd';
const MOVES: Record<string, Move> = {
  ArrowRight: 'next',
  ArrowLeft: 'previous',
  ArrowDown: 'below',
  ArrowUp: 'above',
  Home: 'lineStart',
  End: 'lineEnd',
};

const HELP_ID = 'mark-by-keyboard';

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

/** The words that can be seen, in reading order: messages folded away are left out until they are opened. */
function wordsIn(root: HTMLElement): Word[] {
  const words: Word[] = [];
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-o]'))) {
    if (el.closest('details:not([open])')) continue;
    const node = el.firstChild;
    if (!(node instanceof Text)) continue;
    const o = Number(el.dataset.o);
    for (const m of node.data.matchAll(/\S+/g)) {
      words.push({ node, from: m.index, to: m.index + m[0].length, start: o + m.index, end: o + m.index + m[0].length });
    }
  }
  return words;
}

function rectOf(word: Word): DOMRect {
  const range = document.createRange();
  range.setStart(word.node, word.from);
  range.setEnd(word.node, word.to);
  return range.getBoundingClientRect();
}

const middle = (r: DOMRect) => (r.top + r.bottom) / 2;
const sameLine = (a: DOMRect, b: DOMRect) => Math.abs(middle(a) - middle(b)) < Math.min(a.height, b.height) / 2;

/** The first word in view, or the first word: where choosing starts when nothing is selected yet. */
function firstInView(words: Word[]): number {
  let low = 0;
  let high = words.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rectOf(words[mid]!).bottom > 0) high = mid;
    else low = mid + 1;
  }
  return rectOf(words[low]!).top < window.innerHeight ? low : 0;
}

/** The word a key moves to from word `i`. */
function step(words: Word[], i: number, move: Move): number {
  if (move === 'next') return Math.min(i + 1, words.length - 1);
  if (move === 'previous') return Math.max(i - 1, 0);
  const here = rectOf(words[i]!);
  const dir = move === 'below' || move === 'lineEnd' ? 1 : -1;
  if (move === 'lineStart' || move === 'lineEnd') {
    let j = i;
    while (j + dir >= 0 && j + dir < words.length && sameLine(rectOf(words[j + dir]!), here)) j += dir;
    return j;
  }
  // Up and Down: past the rest of this line, then the word on the next line nearest to this one, left to right.
  let j = i + dir;
  while (j >= 0 && j < words.length && sameLine(rectOf(words[j]!), here)) j += dir;
  if (j < 0 || j >= words.length) return i;
  const x = (here.left + here.right) / 2;
  const line = rectOf(words[j]!);
  const distance = (r: DOMRect) => Math.abs((r.left + r.right) / 2 - x);
  let best = j;
  let bestDistance = distance(line);
  for (let k = j + dir; k >= 0 && k < words.length; k += dir) {
    const r = rectOf(words[k]!);
    if (!sameLine(r, line)) break;
    if (distance(r) < bestDistance) {
      best = k;
      bestDistance = distance(r);
    }
  }
  return best;
}

/** Keeps the word the keys last moved to in the upper part of the screen, clear of the bar and the phone's menu. */
function reveal(word: Word) {
  const r = rectOf(word);
  const h = window.innerHeight;
  if (r.top < h * 0.15 || r.bottom > h * 0.55) window.scrollBy(0, r.top - h * 0.35);
}

type Props = {
  containerId: string;
  base: string;
  kinds: Array<{ code: string; label: string }>;
  /** Ask POII with the passage pinned: /ask with the source and revision, and the longest passage it takes. */
  ask?: { href: string; max: number };
};

export function SelectToMark({ containerId, base, kinds, ask }: Props) {
  const [span, setSpan] = useState<Span | null>(null);
  const [ready, setReady] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  /** What the keys selected last, by raw offsets: the word they started from and the word they moved to. */
  const chosen = useRef<{ anchor: number; focus: number; start: number; end: number } | null>(null);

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

    /** The words selected now, as indexes into `words`: those the keys chose, or those a mouse or finger selected. */
    const current = (words: Word[]): { anchor: number; focus: number } | null => {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
      const range = selection.getRangeAt(0);
      if (!root.contains(range.commonAncestorContainer)) return null;
      const selected = spanOfRange(root, range);
      if (!selected) return null;
      const last = chosen.current;
      if (last && last.start === selected.start && last.end === selected.end) {
        const anchor = words.findIndex(w => w.start === last.anchor);
        const focus = words.findIndex(w => w.start === last.focus);
        if (anchor >= 0 && focus >= 0) return { anchor, focus };
      }
      const first = words.findIndex(w => w.end > selected.start && w.start < selected.end);
      if (first < 0) return null;
      let end = first;
      while (end + 1 < words.length && words[end + 1]!.start < selected.end) end++;
      return { anchor: first, focus: end };
    };

    const onKey = (event: KeyboardEvent) => {
      // Only on the text itself: a mark's label inside it is a link, and keeps its keys.
      if (event.target !== root || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      const selection = window.getSelection();
      const holding = !!selection && !selection.isCollapsed && selection.rangeCount > 0 && root.contains(selection.getRangeAt(0).commonAncestorContainer);
      if (event.key === 'Tab') {
        const first = bar.current?.querySelector<HTMLElement>('a');
        if (!event.shiftKey && holding && first) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (event.key === 'Escape') {
        if (holding) {
          // Handled here, so the reading view's own Escape (closing the open mark) waits for the next press.
          event.preventDefault();
          selection!.removeAllRanges();
          chosen.current = null;
        }
        return;
      }
      const move = MOVES[event.key];
      if (!move) return;
      const words = wordsIn(root);
      if (!words.length) return;
      event.preventDefault();
      const now = current(words);
      let anchor: number;
      let focus: number;
      if (!now) {
        anchor = focus = firstInView(words);
      } else {
        focus = step(words, now.focus, move);
        anchor = event.shiftKey ? now.anchor : focus;
      }
      const a = words[anchor]!;
      const f = words[focus]!;
      if (focus >= anchor) selection?.setBaseAndExtent(a.node, a.from, f.node, f.to);
      else selection?.setBaseAndExtent(a.node, a.to, f.node, f.from);
      chosen.current = { anchor: a.start, focus: f.start, start: Math.min(a.start, f.start), end: Math.max(a.end, f.end) };
      reveal(f);
    };

    // The text takes focus only here, where its keys work; without JavaScript it stays out of the Tab order.
    root.tabIndex = 0;
    root.setAttribute('aria-describedby', HELP_ID);
    root.addEventListener('keydown', onKey);
    setReady(true);
    return () => {
      document.removeEventListener('selectionchange', update);
      root.removeEventListener('keydown', onKey);
      root.removeAttribute('tabindex');
      root.removeAttribute('aria-describedby');
    };
    // Set up again for another page of the text (`base`), in case the page brought a new text element.
  }, [containerId, base]);

  // The bar lies over the foot of the screen: words chosen under it scroll up clear of it, as far as their start stays
  // in view (on a phone the page gets room under the text while the bar is there, reading.module.css).
  useEffect(() => {
    if (!span || !bar.current) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const words = selection.getRangeAt(0).getBoundingClientRect();
    const top = bar.current.getBoundingClientRect().top;
    if (!words.height || words.bottom <= top - 8) return;
    window.scrollBy(0, Math.min(words.bottom - top + 16, words.top - 8));
  }, [span]);

  /** Escape, or Shift+Tab from the bar's first choice, goes back to the text, still selected. */
  const onBarKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const back = event.key === 'Escape' || (event.key === 'Tab' && event.shiftKey && event.target === bar.current?.querySelector('a'));
    const root = document.getElementById(containerId);
    if (!back || !root) return;
    event.preventDefault();
    root.focus();
  };

  const help = ready ? (
    <p id={HELP_ID} className="visually-hidden">
      To mark words with the keyboard, choose them with the arrow keys, add more with Shift and an arrow key, then press Tab to say what they
      are. Escape lets go of them.
    </p>
  ) : null;
  if (!span) return help;
  const tooLong = span.end - span.start > MAX_PASSAGE;
  const select = `${base}${base.includes('?') ? '&' : '?'}select=${span.start}-${span.end}`;
  const link = (kind: string) => `${select}&kind=${kind}#new-mark`;
  return (
    <>
      {help}
      {/* Pressing the bar must not clear the selection, or the bar would vanish before the click lands. */}
      <div
        ref={bar}
        className={styles.bar}
        role="region"
        aria-label="Mark the selected passage"
        data-testid="select-to-mark"
        onMouseDown={e => e.preventDefault()}
        onKeyDown={onBarKey}
      >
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
            {ask && span.end - span.start <= ask.max ? (
              <a className={styles.cite} href={`${ask.href}${ask.href.includes('?') ? '&' : '?'}select=${span.start}-${span.end}`} data-action="ask">
                Ask about this passage
              </a>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}
