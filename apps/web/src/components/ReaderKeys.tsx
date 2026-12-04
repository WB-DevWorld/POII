'use client';

import { useEffect, useRef, useState } from 'react';
import styles from './ReaderKeys.module.css';

// The reading view's keys, from the sketch "Large screen: five panes": J and K move between marks, [ and ] between the
// sources filed in the same folder, and ? lists the keys. Every key only follows a link the page already shows (the
// mark card's "Next mark", the folder pane), so nothing here works differently from the links, and the page works
// the same without JavaScript. Keys are left alone while typing in a field, and with Ctrl, Alt or Cmd held (AltGr,
// which some keyboards need for [ and ], still counts).

export type ReaderKeyLinks = {
  /** J: the next mark, or the first one when none is open. */
  next?: string;
  /** K: the previous mark, or the last one when none is open. */
  previous?: string;
  /** Escape: close the open mark. */
  close?: string;
  /** ]: the next source in the same folder. */
  nextSource?: string;
  /** [: the previous source in the same folder. */
  previousSource?: string;
};

function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || !!target.closest('input, textarea, select, [contenteditable="true"]');
}

export function ReaderKeys({ links }: { links: ReaderKeyLinks }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.metaKey) return;
      if (event.ctrlKey !== event.altKey) return; // Ctrl or Alt alone: a shortcut of the browser's; both: AltGr
      if (typing(event.target) || dialog.current?.open) return;
      const go = (href: string | undefined) => {
        if (!href) return;
        event.preventDefault();
        window.location.assign(href);
      };
      switch (event.key) {
        case 'j':
        case 'J':
          return go(links.next);
        case 'k':
        case 'K':
          return go(links.previous);
        case ']':
          return go(links.nextSource);
        case '[':
          return go(links.previousSource);
        case 'Escape':
          return go(links.close);
        case '?':
          event.preventDefault();
          dialog.current?.showModal();
          return;
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [links]);

  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="reader-keys-title" data-testid="reader-keys">
      <h2 id="reader-keys-title" className={styles.title}>Keys for reading</h2>
      <dl className={styles.shortcutList}>
        <dt><kbd>J</kbd> <kbd>K</kbd></dt>
        <dd>Next and previous mark</dd>
        <dt><kbd>[</kbd> <kbd>]</kbd></dt>
        <dd>Previous and next source in this folder</dd>
        <dt><kbd>Esc</kbd></dt>
        <dd>Close the open mark</dd>
        <dt><kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd></dt>
        <dd>In the text: choose words to mark; with <kbd>Shift</kbd>, select more; then <kbd>Tab</kbd> to say what they are</dd>
        <dt><kbd>?</kbd></dt>
        <dd>Show these keys</dd>
      </dl>
      <form method="dialog">
        <button type="submit" className="secondary">Close</button>
      </form>
    </dialog>
  );
}

/**
 * "Keys: J and K move between marks, [ and ] between sources, ? shows all keys." Drawn only once the keys work (after
 * the page's script has run) and only on a device with a fine pointer, where a keyboard is likely; never on a phone.
 */
export function ReaderKeysHint({ className }: { className?: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    setShown(window.matchMedia('(hover: hover) and (pointer: fine)').matches);
  }, []);
  if (!shown) return null;
  return (
    <p className={className} data-testid="reader-keys-hint">
      Keys: <kbd>J</kbd> and <kbd>K</kbd> move between marks, <kbd>[</kbd> and <kbd>]</kbd> between sources in this folder,{' '}
      <kbd>?</kbd> shows all keys.
    </p>
  );
}
